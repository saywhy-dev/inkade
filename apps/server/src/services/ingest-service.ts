import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import { parseFeed } from "feedsmith";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  todayLocalDateString,
  type AudioLanguageHint,
  type AudioTranscribeMode,
  type AudioTranscribeTarget,
  type AudioTranscribeResult,
  type AuditBatchId,
  type CreateIngestWebhookInput,
  type CreateIngestWebhookResponse,
  type CreateRssFeedInput,
  type DocumentId,
  type DocumentRecord,
  type IngestWebhookId,
  type IngestWebhookRecord,
  type OutlineNode,
  type ParsedWebhookIngestPayload,
  type RssFeedId,
  type RssFeedRecord,
  type RssSyncResult,
  type SpaceId,
  type UpdateIngestWebhookInput,
  type UpdateRssFeedInput,
} from "@inkade/core";
import {
  DEFAULT_SPACE_IDS,
  type AiConfigRepo,
  type AttachmentRepo,
  type DocumentRepo,
  type IngestRepo,
  type SpaceRepo,
} from "@inkade/db";
import {
  createExecutionContext,
  type ExecutionContext,
} from "../application/execution-context.ts";
import { sha256Hex } from "../auth/tokens.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import { validateAiEndpointUrl } from "./ai-provider-factory.ts";
import type { AiRewriteService } from "./ai-rewrite-service.ts";
import type { AttachmentService } from "./attachment-service.ts";
import type { AuditService } from "./audit-service.ts";
import { parseClipHtml } from "../lib/clip-html-parser.ts";
import {
  applySafeFetchTransport,
  assertSafeExternalUrl,
  createPinnedFetchForTransport,
  createSafeFetchTransport,
  readBytesWithLimit,
  safeFetchExternal,
  type SafeFetchTestTransport,
  type SafeFetchTransport,
} from "../lib/ssrf-fetch.ts";
import type { DocumentService } from "./document-service.ts";
import type { OutlineService } from "./outline-service.ts";
import { assertAdminPrincipal, assertScope, getAllWorkspaceSpaces } from "./scope-guard.ts";
import {
  publishSpaceEntityChanged,
  publishWorkspaceEntityChanged,
} from "../realtime/entity-events.ts";

const MAX_RSS_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 15_000;
const WEBHOOK_RATE_WINDOW_MS = 60_000;
const WEBHOOK_RATE_LIMIT = 60;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO_RESPONSE_BYTES = 1024 * 1024;
const AUDIO_TRANSCRIPTION_TIMEOUT_MS = 30_000;

export type IngestServiceTransport = SafeFetchTestTransport;

interface ParsedFeedEntry {
  readonly title: string;
  readonly url: string | null;
  readonly markdown: string;
  readonly publishedAt: string | null;
  readonly author: string | null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function extractFeedEntries(rawFeedText: string, feedUrl: string): {
  readonly feedTitle: string;
  readonly items: ParsedFeedEntry[];
} {
  let parsed: ReturnType<typeof parseFeed>;
  try {
    parsed = parseFeed(rawFeedText);
  } catch (err) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Failed to parse feed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const items: ParsedFeedEntry[] = [];
  let feedTitle = feedUrl;

  const feedObj = parsed.feed as Record<string, unknown>;
  if (typeof feedObj.title === "string" && feedObj.title.trim()) {
    feedTitle = feedObj.title.trim();
  } else if (
    feedObj.title &&
    typeof feedObj.title === "object" &&
    "value" in feedObj.title &&
    typeof (feedObj.title as { value?: unknown }).value === "string"
  ) {
    feedTitle = ((feedObj.title as { value: string }).value).trim() || feedTitle;
  }

  const rawEntries = Array.isArray(feedObj.items)
    ? (feedObj.items as Array<Record<string, unknown>>)
    : Array.isArray(feedObj.entries)
      ? (feedObj.entries as Array<Record<string, unknown>>)
      : [];

  for (const item of rawEntries.slice(0, 50)) {
    const titleVal =
      typeof item.title === "string"
        ? item.title.trim()
        : item.title && typeof item.title === "object" && "value" in item.title
          ? asString((item.title as { value?: unknown }).value)
          : "";

    let linkUrl: string | null = null;
    if (typeof item.link === "string" && item.link.trim()) {
      linkUrl = item.link.trim();
    } else if (typeof item.url === "string" && item.url.trim()) {
      linkUrl = item.url.trim();
    } else if (Array.isArray(item.links)) {
      const alt = item.links.find(
        (l) =>
          l &&
          typeof l === "object" &&
          typeof (l as { href?: unknown }).href === "string" &&
          (!(l as { rel?: unknown }).rel || (l as { rel?: unknown }).rel === "alternate"),
      ) as { href?: string } | undefined;
      if (alt?.href) linkUrl = alt.href.trim();
    }

    const htmlCandidate =
      asString((item.content as { encoded?: unknown } | undefined)?.encoded) ||
      asString((item.content as { value?: unknown } | undefined)?.value) ||
      asString(item.content_html) ||
      asString(item.content) ||
      asString(item.description) ||
      asString((item.summary as { value?: unknown } | undefined)?.value) ||
      asString(item.summary) ||
      asString(item.content_text);

    let markdown = htmlCandidate;
    if (htmlCandidate && /<[a-z][\s\S]*>/i.test(htmlCandidate)) {
      const clipped = parseClipHtml(
        `<html><body><article>${htmlCandidate}</article></body></html>`,
        linkUrl ?? feedUrl,
      );
      markdown = clipped.markdown.trim() || htmlCandidate.replace(/<[^>]+>/g, " ").trim();
    }

    const finalTitle = titleVal || linkUrl || "Feed Item";
    const publishedAt =
      asString(item.pubDate) ||
      asString(item.published) ||
      asString(item.updated) ||
      asString(item.date_published) ||
      null;
    const author =
      asString(item.author) ||
      asString((item.author as { name?: unknown } | undefined)?.name) ||
      asString((item.dc as { creator?: unknown } | undefined)?.creator) ||
      null;

    items.push({
      title: finalTitle,
      url: linkUrl,
      markdown: markdown || finalTitle,
      publishedAt,
      author,
    });
  }

  return { feedTitle, items };
}

export class IngestService {
  private readonly transport: SafeFetchTransport;
  private readonly webhookRateBuckets = new Map<string, number[]>();

  constructor(
    private readonly deps: {
      readonly ingestRepo: IngestRepo;
      readonly aiConfigRepo: AiConfigRepo;
      readonly attachmentRepo: AttachmentRepo;
      readonly documentRepo: DocumentRepo;
      readonly spaceRepo: SpaceRepo;
      readonly documentService: DocumentService;
      readonly outlineService: OutlineService;
      readonly attachmentService: AttachmentService;
      readonly aiRewriteService?: AiRewriteService | undefined;
      readonly auditService: AuditService;
      readonly sseHub: SseHub;
      readonly onDocumentChanged?: (workspaceId: Principal["workspaceId"], docId: DocumentId) => void;
    },
    transport?: IngestServiceTransport,
  ) {
    this.transport = createSafeFetchTransport(transport);
  }

  setTestTransport(transport: IngestServiceTransport): void {
    applySafeFetchTransport(this.transport, transport);
  }

  private async resolveDefaultCaptureSpaceId(
    principal: Principal,
    requestedSpaceId?: SpaceId,
  ): Promise<SpaceId> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const active = allSpaces.filter((s) => s.archivedAt === null);
    const space =
      (requestedSpaceId ? active.find((s) => s.id === requestedSpaceId) : undefined) ??
      active.find((s) => s.id === DEFAULT_SPACE_IDS.inbox) ??
      active.find((s) => s.slug === "inbox") ??
      active[0];
    if (!space) {
      throw new InkadeError("NOT_FOUND", "Target capture space not found");
    }
    assertScope(
      principal.scope,
      "write",
      { spaceId: space.id, resourceType: "space" },
      allSpaces,
    );
    return space.id;
  }

  // -------------------------------------------------------------------------
  // Private Webhook Management & Ingestion
  // -------------------------------------------------------------------------

  async listWebhooks(principal: Principal): Promise<readonly IngestWebhookRecord[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    return this.deps.ingestRepo.listIngestWebhooks(principal.workspaceId);
  }

  async createWebhook(
    principal: Principal,
    input: CreateIngestWebhookInput,
  ): Promise<CreateIngestWebhookResponse> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    const targetSpaceId = await this.resolveDefaultCaptureSpaceId(
      principal,
      input.targetSpaceId,
    );

    const rawToken = `ink_whk_${randomBytes(24).toString("base64url")}`;
    const tokenHash = await sha256Hex(rawToken);
    const tokenPrefix = rawToken.slice(0, 14);
    const webhook = await this.deps.ingestRepo.createIngestWebhook(principal.workspaceId, {
      name: input.name,
      targetSpaceId,
      defaultKind: input.defaultKind ?? "clip",
      tags: input.tags ?? [],
      enabled: input.enabled ?? true,
      tokenHash,
      tokenPrefix,
    });

    publishSpaceEntityChanged(this.deps.sseHub, principal, webhook.targetSpaceId, {
      entity: "ingest_webhook",
      action: "created",
      entityId: webhook.id,
    });

    return {
      webhook,
      rawToken,
      ingestPath: `/api/v1/ingest/${rawToken}`,
    };
  }

  async updateWebhook(
    principal: Principal,
    webhookId: IngestWebhookId,
    patch: UpdateIngestWebhookInput,
  ): Promise<IngestWebhookRecord> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    if (patch.targetSpaceId) {
      await this.resolveDefaultCaptureSpaceId(principal, patch.targetSpaceId);
    }
    const updated = await this.deps.ingestRepo.updateIngestWebhook(
      principal.workspaceId,
      webhookId,
      patch,
    );
    publishSpaceEntityChanged(this.deps.sseHub, principal, updated.targetSpaceId, {
      entity: "ingest_webhook",
      action: "updated",
      entityId: updated.id,
    });
    return updated;
  }

  async deleteWebhook(principal: Principal, webhookId: IngestWebhookId): Promise<void> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    await this.deps.ingestRepo.deleteIngestWebhook(principal.workspaceId, webhookId);
    publishWorkspaceEntityChanged(this.deps.sseHub, principal, {
      entity: "ingest_webhook",
      action: "deleted",
      entityId: webhookId,
    });
  }

  private enforceWebhookRateLimit(webhookId: string): void {
    const now = Date.now();
    const bucket = (this.webhookRateBuckets.get(webhookId) ?? []).filter(
      (ts) => now - ts < WEBHOOK_RATE_WINDOW_MS,
    );
    if (bucket.length >= WEBHOOK_RATE_LIMIT) {
      throw new InkadeError("RATE_LIMITED", "Webhook rate limit exceeded; retry in 60 seconds");
    }
    bucket.push(now);
    this.webhookRateBuckets.set(webhookId, bucket);
  }

  async ingestByWebhookToken(
    rawToken: string,
    payload: ParsedWebhookIngestPayload,
  ): Promise<{
    readonly webhookId: IngestWebhookId;
    readonly document: DocumentRecord;
    readonly batchId: AuditBatchId;
  }> {
    const cleanToken = rawToken.trim();
    if (!cleanToken) {
      throw new InkadeError("UNAUTHORIZED", "Missing webhook token");
    }
    const tokenHash = await sha256Hex(cleanToken);
    const webhook = await this.deps.ingestRepo.findIngestWebhookByTokenHash(tokenHash);
    if (!webhook || !webhook.enabled) {
      throw new InkadeError("UNAUTHORIZED", "Invalid or disabled webhook token");
    }

    this.enforceWebhookRateLimit(webhook.id);

    const scopedPrincipal: Principal = {
      kind: "token",
      actorType: "agent",
      actorId: `whk_${webhook.id}` as never,
      workspaceId: webhook.workspaceId,
      tokenId: `tok_${webhook.id}` as never,
      tokenName: `Webhook:${webhook.name}`,
      scope: {
        permission: "write",
        spaceIds: [webhook.targetSpaceId],
        includeDescendants: false,
        denyHardDelete: true,
      },
    };

    const body = (payload.contentMarkdown ?? payload.text ?? "").trim();
    const inferredTitle =
      payload.title?.trim() ||
      body.split(/\r?\n/)[0]?.replace(/^#+\s*/, "").trim().slice(0, 120) ||
      payload.url ||
      `Webhook Capture (${webhook.name})`;
    const kind = payload.kind ?? webhook.defaultKind;
    const tags = [...new Set([...webhook.tags, ...(payload.tags ?? [])])];
    const batchId: AuditBatchId = createId(ID_PREFIXES.auditBatch);

    const webhookCtx = createExecutionContext({ transport: "system", batchId });
    const created = await (async () => {
      const doc = await this.deps.documentService.createDocument(
        scopedPrincipal,
        {
          spaceId: webhook.targetSpaceId,
          kind,
          title: inferredTitle,
          contentMarkdown: kind === "outline" ? "" : body || inferredTitle,
          tags,
          sourceUrl: payload.url,
          sourceMeta: {
            ...(payload.sourceMeta ?? {}),
            ingestChannel: "webhook",
            webhookId: webhook.id,
            webhookName: webhook.name,
          },
          properties: payload.properties,
        },
        webhookCtx,
      );

      if (kind === "outline" && body) {
        const lines = body
          .split(/\r?\n/)
          .map((l) => l.replace(/^\s*[-*]\s+/, "").trim())
          .filter(Boolean);
        for (const line of lines.slice(0, 100)) {
          await this.deps.outlineService.createNode(
            scopedPrincipal,
            {
              documentId: doc.id,
              parentNodeId: null,
              contentMarkdown: line,
              checked: null,
              collapsed: false,
            },
            webhookCtx,
          );
        }
      }
      return doc;
    })();

    await this.deps.ingestRepo.touchIngestWebhookLastUsed(
      webhook.id,
      new Date().toISOString(),
    );
    publishSpaceEntityChanged(
      this.deps.sseHub,
      { workspaceId: webhook.workspaceId, actorType: "agent" },
      webhook.targetSpaceId,
      {
        documentId: created.id,
        entity: "ingest_webhook",
        action: "ingested",
        entityId: webhook.id,
        relatedDocumentId: created.id,
      },
    );

    return {
      webhookId: webhook.id,
      document: created,
      batchId,
    };
  }

  // -------------------------------------------------------------------------
  // RSS / Atom / JSON Feed Management & Conditional Sync
  // -------------------------------------------------------------------------

  private async safeFetchFeed(
    rawUrl: string,
    headers: Record<string, string>,
  ): Promise<{ readonly status: number; readonly text: string; readonly etag: string | null; readonly lastModified: string | null }> {
    const { response: res } = await safeFetchExternal(rawUrl, {
      transport: this.transport,
      maxRedirects: MAX_REDIRECTS,
      init: {
        headers: {
          "user-agent": "Inkade-Feed-Reader/1.0",
          accept: "application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/xml, */*",
          ...headers,
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    });

    if (res.status === 304) {
      return {
        status: 304,
        text: "",
        etag: res.headers.get("etag"),
        lastModified: res.headers.get("last-modified"),
      };
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new InkadeError("VALIDATION_ERROR", `Feed fetch failed with HTTP ${res.status}`);
    }

    const bytes = await readBytesWithLimit(res, MAX_RSS_BYTES);
    return {
      status: res.status,
      text: new TextDecoder().decode(bytes),
      etag: res.headers.get("etag"),
      lastModified: res.headers.get("last-modified"),
    };
  }

  async listFeeds(principal: Principal): Promise<readonly RssFeedRecord[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const feeds = await this.deps.ingestRepo.listRssFeeds(principal.workspaceId);
    return feeds.filter((f) => {
      try {
        assertScope(principal.scope, "read", { spaceId: f.targetSpaceId, resourceType: "space" }, allSpaces);
        return true;
      } catch {
        return false;
      }
    });
  }

  async createFeed(principal: Principal, input: CreateRssFeedInput): Promise<RssFeedRecord> {
    if (!this.transport.allowLocalForTest) {
      await assertSafeExternalUrl(input.url, this.transport.resolveDns);
    }
    const targetSpaceId = await this.resolveDefaultCaptureSpaceId(
      principal,
      input.targetSpaceId,
    );
    const derivedTitle =
      input.title?.trim() || new URL(input.url).hostname.replace(/^www\./i, "");
    const feed = await this.deps.ingestRepo.createRssFeed(principal.workspaceId, {
      url: input.url,
      title: derivedTitle,
      targetSpaceId,
      enabled: input.enabled ?? true,
    });
    publishSpaceEntityChanged(this.deps.sseHub, principal, feed.targetSpaceId, {
      entity: "rss_feed",
      action: "created",
      entityId: feed.id,
    });
    return feed;
  }

  async updateFeed(
    principal: Principal,
    feedId: RssFeedId,
    patch: UpdateRssFeedInput,
  ): Promise<RssFeedRecord> {
    const existing = await this.deps.ingestRepo.getRssFeedById(
      principal.workspaceId,
      feedId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `RSS feed "${feedId}" not found`);
    }
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    assertScope(
      principal.scope,
      "write",
      { spaceId: existing.targetSpaceId, resourceType: "space" },
      allSpaces,
    );
    if (patch.targetSpaceId) {
      await this.resolveDefaultCaptureSpaceId(principal, patch.targetSpaceId);
    }
    const patchUrl = (patch as { readonly url?: unknown }).url;
    if ("url" in patch && patchUrl !== undefined) {
      if (typeof patchUrl !== "string" || !patchUrl.trim()) {
        throw new InkadeError("VALIDATION_ERROR", "Invalid RSS feed URL");
      }
      if (!this.transport.allowLocalForTest) {
        await assertSafeExternalUrl(patchUrl, this.transport.resolveDns);
      } else {
        const parsed = new URL(patchUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          throw new InkadeError(
            "FORBIDDEN",
            `URL protocol "${parsed.protocol}" is blocked by SSRF policy`,
          );
        }
        if (parsed.username || parsed.password) {
          throw new InkadeError("FORBIDDEN", "URLs with embedded credentials are not allowed");
        }
      }
    } else if (!this.transport.allowLocalForTest) {
      await assertSafeExternalUrl(existing.url, this.transport.resolveDns);
    }
    const updated = await this.deps.ingestRepo.updateRssFeed(
      principal.workspaceId,
      feedId,
      patch,
    );
    publishSpaceEntityChanged(this.deps.sseHub, principal, updated.targetSpaceId, {
      entity: "rss_feed",
      action: "updated",
      entityId: updated.id,
    });
    return updated;
  }

  async deleteFeed(principal: Principal, feedId: RssFeedId): Promise<void> {
    const existing = await this.deps.ingestRepo.getRssFeedById(
      principal.workspaceId,
      feedId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `RSS feed "${feedId}" not found`);
    }
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    assertScope(
      principal.scope,
      "write",
      { spaceId: existing.targetSpaceId, resourceType: "space" },
      allSpaces,
    );
    await this.deps.ingestRepo.deleteRssFeed(principal.workspaceId, feedId);
    publishSpaceEntityChanged(this.deps.sseHub, principal, existing.targetSpaceId, {
      entity: "rss_feed",
      action: "deleted",
      entityId: feedId,
    });
  }

  async syncFeed(
    principal: Principal,
    feedId: RssFeedId,
    ctx?: ExecutionContext,
  ): Promise<RssSyncResult> {
    const feed = await this.deps.ingestRepo.getRssFeedById(principal.workspaceId, feedId);
    if (!feed) {
      throw new InkadeError("NOT_FOUND", `RSS feed "${feedId}" not found`);
    }
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    assertScope(
      principal.scope,
      "write",
      { spaceId: feed.targetSpaceId, resourceType: "space" },
      allSpaces,
    );

    const headers: Record<string, string> = {};
    if (feed.etag) headers["if-none-match"] = feed.etag;
    if (feed.lastModified) headers["if-modified-since"] = feed.lastModified;

    const now = new Date().toISOString();
    try {
      const fetched = await this.safeFetchFeed(feed.url, headers);

      if (fetched.status === 304) {
        const updatedFeed = await this.deps.ingestRepo.updateRssFeed(
          principal.workspaceId,
          feed.id,
          {
            lastFetchedAt: now,
            lastError: null,
            ...(fetched.etag ? { etag: fetched.etag } : {}),
            ...(fetched.lastModified ? { lastModified: fetched.lastModified } : {}),
          },
        );
        return {
          feed: updatedFeed,
          fetchedCount: 0,
          createdCount: 0,
          skippedCount: 0,
          notModified: true,
          createdDocumentIds: [],
        };
      }

      const { feedTitle, items } = extractFeedEntries(fetched.text, feed.url);
      const seenUrls = new Set<string>();

      const createdDocumentIds: DocumentId[] = [];
      let skippedCount = 0;

      for (const item of items) {
        const rawUrl = item.url?.trim();
        const urlKey = rawUrl?.toLowerCase();
        if (urlKey) {
          if (seenUrls.has(urlKey)) {
            skippedCount += 1;
            continue;
          }
          seenUrls.add(urlKey);
          const existingDoc = await this.deps.documentRepo.findDocumentBySourceUrl(
            principal.workspaceId,
            rawUrl!,
            { includeTrashed: false, includeSystem: false },
          );
          if (existingDoc) {
            skippedCount += 1;
            continue;
          }
        }

        const created = await this.deps.documentService.createDocument(
          principal,
          {
            spaceId: feed.targetSpaceId,
            kind: "clip",
            title: item.title,
            contentMarkdown: item.markdown,
            tags: ["rss"],
            sourceUrl: item.url ?? undefined,
            sourceMeta: {
              ingestChannel: "rss",
              feedId: feed.id,
              feedTitle,
              publishedAt: item.publishedAt,
              author: item.author,
            },
          },
          ctx,
        );
        createdDocumentIds.push(created.id);
      }

      const updatedFeed = await this.deps.ingestRepo.updateRssFeed(
        principal.workspaceId,
        feed.id,
        {
          title: feedTitle || feed.title,
          etag: fetched.etag ?? feed.etag,
          lastModified: fetched.lastModified ?? feed.lastModified,
          lastFetchedAt: now,
          lastError: null,
        },
      );

      publishSpaceEntityChanged(this.deps.sseHub, principal, updatedFeed.targetSpaceId, {
        entity: "rss_feed",
        action: "synced",
        entityId: updatedFeed.id,
      });

      return {
        feed: updatedFeed,
        fetchedCount: items.length,
        createdCount: createdDocumentIds.length,
        skippedCount,
        notModified: false,
        createdDocumentIds,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.deps.ingestRepo.updateRssFeed(principal.workspaceId, feed.id, {
        lastFetchedAt: now,
        lastError: message,
      });
      throw err;
    }
  }

  async syncAllEnabledFeeds(
    principal: Principal,
    ctx?: ExecutionContext,
  ): Promise<readonly RssSyncResult[]> {
    const feeds = (await this.listFeeds(principal)).filter((f) => f.enabled);
    const results: RssSyncResult[] = [];
    for (const feed of feeds) {
      try {
        results.push(await this.syncFeed(principal, feed.id, ctx));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const latestFeed =
          (await this.deps.ingestRepo.getRssFeedById(principal.workspaceId, feed.id)) ?? {
            ...feed,
            lastFetchedAt: new Date().toISOString(),
            lastError: message,
          };
        results.push({
          feed: latestFeed,
          fetchedCount: 0,
          createdCount: 0,
          skippedCount: 0,
          notModified: false,
          createdDocumentIds: [],
        });
      }
    }
    return results;
  }

  // -------------------------------------------------------------------------
  // Voice Memo Transcription (OpenAI Whisper / whisper.cpp compatible)
  // -------------------------------------------------------------------------

  private extractSuggestedActionItems(transcript: string): readonly string[] {
    const candidates = transcript
      .split(/[\r\n。！？.!?]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 6 && s.length <= 160);
    const cueRegex =
      /(todo|action item|follow[- ]?up|next step|need to|should|待办|行动项|下一步|需要|记得|下周|明天|负责|安排)/i;
    const out: string[] = [];
    const seen = new Set<string>();
    for (const sentence of candidates) {
      if (!cueRegex.test(sentence)) continue;
      const key = sentence.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(sentence);
      if (out.length >= 6) break;
    }
    return out;
  }

  private buildTransparentVoiceMarkdown(options: {
    readonly mode: AudioTranscribeMode;
    readonly userNotesMarkdown: string;
    readonly transcript: string;
    readonly audioLinkMd: string;
    readonly mergedNotesMarkdown?: string | undefined;
    readonly isZh: boolean;
  }): string {
    const toggleTitle = options.isZh ? "原始录音与逐字稿" : "Original Audio & Transcript";
    const foldedTranscript = [
      "<details>",
      `<summary>${toggleTitle}</summary>`,
      "",
      options.audioLinkMd,
      "",
      options.transcript,
      "</details>",
    ].join("\n");

    if (options.mode === "merge_notes") {
      const userSkeleton = options.userNotesMarkdown.trim();
      if (options.mergedNotesMarkdown?.trim()) {
        return `${options.mergedNotesMarkdown.trim()}\n\n${foldedTranscript}`;
      }
      const supplementHeading = options.isZh ? "### 录音补充摘录" : "### Voice Supplement";
      if (userSkeleton) {
        return `${userSkeleton}\n\n${supplementHeading}\n\n${options.transcript}\n\n${foldedTranscript}`;
      }
      return `${options.transcript}\n\n${foldedTranscript}`;
    }

    return `${options.transcript}\n\n${foldedTranscript}`;
  }

  async transcribeAudioAndSave(
    principal: Principal,
    input: {
      readonly filename: string;
      readonly mimeType: string;
      readonly bytes: Uint8Array;
      readonly language?: string | undefined;
      readonly languageHint?: AudioLanguageHint | undefined;
      readonly mode?: AudioTranscribeMode | undefined;
      readonly userNotesMarkdown?: string | undefined;
      readonly title?: string | undefined;
      readonly spaceId?: SpaceId | undefined;
      readonly target?: AudioTranscribeTarget | undefined;
      readonly documentId?: DocumentId | undefined;
      readonly targetDocumentId?: DocumentId | undefined;
      readonly dailyDate?: string | undefined;
      readonly tags?: readonly string[] | undefined;
      readonly transcriptionModel?: string | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<AudioTranscribeResult> {
    if (input.bytes.byteLength === 0) {
      throw new InkadeError("VALIDATION_ERROR", "Audio payload is empty");
    }
    if (input.bytes.byteLength > MAX_AUDIO_BYTES) {
      throw new InkadeError("VALIDATION_ERROR", `Audio exceeds maximum ${MAX_AUDIO_BYTES} bytes`);
    }

    const effectiveDocumentId = input.targetDocumentId ?? input.documentId;
    const effectiveMode: AudioTranscribeMode = input.mode ?? "raw_only";
    const resolvedLanguage =
      input.language?.trim() ||
      (input.languageHint === "zh" ? "zh" : input.languageHint === "en" ? "en" : undefined);

    const settings = await this.deps.aiConfigRepo.getAiSettingsSecret(principal.workspaceId);
    // The gateway address is server-owned config only: a client-supplied endpoint would let
    // any writer reach internal hosts and carry the workspace API key along with it.
    const baseUrl = settings.baseUrl.trim();
    if (!baseUrl) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "No Whisper transcription endpoint configured. Set AI baseUrl in Settings.",
      );
    }
    const rawEndpoint = `${baseUrl.replace(/\/+$/, "").replace(/\/chat\/completions$/, "")}/audio/transcriptions`;

    const safeEndpoint = await validateAiEndpointUrl(rawEndpoint, {
      allowPrivateLoopback: settings.provider === "ollama",
      resolveDns: this.transport.resolveDns,
      allowLocalForTest: this.transport.allowLocalForTest,
    });

    const cleanFilename = basename(input.filename.trim() || "voice-memo.webm");
    const uploadRes = await this.deps.attachmentService.uploadAttachment(principal, {
      documentId: effectiveDocumentId ?? null,
      filename: cleanFilename,
      mimeType: input.mimeType || "audio/webm",
      bytes: input.bytes,
    });

    const asset = await this.deps.attachmentRepo.createDocumentAsset(principal.workspaceId, {
      attachmentId: uploadRes.attachment.id,
      companionDocumentId: effectiveDocumentId ?? null,
      assetKind: "audio",
      pageCount: 0,
    });

    const formData = new FormData();
    const audioCopy = new Uint8Array(input.bytes.byteLength);
    audioCopy.set(input.bytes);
    formData.append(
      "file",
      new Blob([audioCopy], { type: input.mimeType || "audio/webm" }),
      cleanFilename,
    );
    formData.append("model", input.transcriptionModel?.trim() || "whisper-1");
    if (resolvedLanguage) {
      formData.append("language", resolvedLanguage);
    }
    if (input.languageHint === "zh-en") {
      formData.append("prompt", "中英文混合记录，请保留专有名词与英文术语原文。");
    }

    const headers: Record<string, string> = {};
    if (settings.apiKey.trim()) {
      headers["authorization"] = `Bearer ${settings.apiKey.trim()}`;
    }

    const pinnedFetch = createPinnedFetchForTransport(this.transport, {
      allowPrivateLoopback: settings.provider === "ollama",
      rejectRedirects: true,
    });
    const response = await pinnedFetch(safeEndpoint, {
      method: "POST",
      headers,
      body: formData,
      signal: AbortSignal.timeout(AUDIO_TRANSCRIPTION_TIMEOUT_MS),
      redirect: "error",
    });
    if (!response.ok) {
      // Never surface upstream (possibly internal) response bodies to the client.
      await response.body?.cancel().catch(() => {});
      console.warn(
        JSON.stringify({
          event: "ingest.audio.transcription_gateway_error",
          workspaceId: principal.workspaceId,
          status: response.status,
        }),
      );
      throw new InkadeError(
        "INTERNAL_ERROR",
        `Transcription gateway returned HTTP ${response.status}`,
      );
    }

    let json: { text?: unknown; language?: unknown; duration?: unknown } = {};
    try {
      const bodyBytes = await readBytesWithLimit(response, MAX_AUDIO_RESPONSE_BYTES);
      json = JSON.parse(new TextDecoder().decode(bodyBytes)) as typeof json;
    } catch {
      json = {};
    }
    const transcript = typeof json.text === "string" ? json.text.trim() : "";
    if (!transcript) {
      throw new InkadeError("VALIDATION_ERROR", "Transcription response did not include text");
    }

    const userNotes = (input.userNotesMarkdown ?? "").trim();
    const isZh =
      input.languageHint === "zh" ||
      input.languageHint === "zh-en" ||
      /[\u4e00-\u9fff]/.test(`${transcript} ${userNotes}`);
    const suggestedActionItems = this.extractSuggestedActionItems(transcript);

    let mergedNotesMarkdown: string | undefined;
    if (effectiveMode === "merge_notes" && this.deps.aiRewriteService && settings.enabled) {
      try {
        const mergePrompt = [
          "Merge the voice transcript into clean, structured Markdown notes.",
          userNotes
            ? "CRITICAL: Preserve the user's shorthand skeleton, section order, and personal phrasing intact. Only expand and enrich points with concrete details from the transcript without fabricating facts."
            : "Organize the transcript into clear headings and bullet points strictly grounded in what was spoken.",
          "Do NOT include the raw full transcript (it will be appended inside a collapsible block automatically).",
          "Return ONLY the merged Markdown body.",
          "",
          `Voice transcript:\n${transcript}`,
        ].join("\n");
        const prepared = await this.deps.aiRewriteService.prepareRewrite(principal, {
          ...(effectiveDocumentId ? { documentId: effectiveDocumentId } : {}),
          action: "custom",
          docTitle: input.title,
          selectedText: userNotes || transcript,
          prompt: mergePrompt,
          targetLanguage: isZh ? "zh-CN" : "en-US",
        });
        let collected = "";
        for await (const evt of this.deps.aiRewriteService.streamPreparedRewrite(prepared)) {
          if (evt.type === "done") collected = evt.fullText;
        }
        if (collected.trim()) {
          mergedNotesMarkdown = collected.trim();
        }
      } catch {
        // Fallback gracefully to transparent lossless skeleton + transcript merge
      }
    }

    const target: AudioTranscribeTarget =
      input.target ?? (effectiveDocumentId ? "document" : "clip");
    const audioLinkMd = `[${cleanFilename}](${uploadRes.downloadUrl})`;
    const formattedBody = this.buildTransparentVoiceMarkdown({
      mode: effectiveMode,
      userNotesMarkdown: userNotes,
      transcript,
      audioLinkMd,
      mergedNotesMarkdown,
      isZh,
    });
    let savedDoc: DocumentRecord | null = null;
    let createdNode: OutlineNode | null = null;
    let batchId: AuditBatchId | undefined;

    if (target === "daily") {
      const dateStr = input.dailyDate ?? todayLocalDateString();
      const daily = await this.deps.outlineService.getOrCreateDailyOutline(principal, dateStr);
      createdNode = await this.deps.outlineService.createNode(
        principal,
        {
          documentId: daily.document.id,
          parentNodeId: null,
          contentMarkdown: `${mergedNotesMarkdown || transcript} (${audioLinkMd})`,
          checked: null,
          collapsed: false,
        },
        ctx,
      );
      savedDoc = daily.document;
    } else if (target === "document" && effectiveDocumentId) {
      const doc = await this.deps.documentRepo.getDocumentById(
        principal.workspaceId,
        effectiveDocumentId,
      );
      if (!doc || doc.trashedAt !== null) {
        throw new InkadeError("NOT_FOUND", `Document "${effectiveDocumentId}" not found`);
      }
      if (doc.kind === "outline") {
        createdNode = await this.deps.outlineService.createNode(
          principal,
          {
            documentId: doc.id,
            parentNodeId: null,
            contentMarkdown: `${mergedNotesMarkdown || transcript} (${audioLinkMd})`,
            checked: null,
            collapsed: false,
          },
          ctx,
        );
        savedDoc = doc;
      } else {
        batchId = createId(ID_PREFIXES.auditBatch);
        const existingBody = doc.contentMarkdown.trimEnd();
        const nextMd =
          effectiveMode === "merge_notes" && userNotes
            ? formattedBody
            : existingBody
              ? `${existingBody}\n\n${formattedBody}`
              : formattedBody;
        savedDoc = await this.deps.documentService.updateDocument(
          principal,
          doc.id,
          {
            contentMarkdown: nextMd,
            changeSummary:
              effectiveMode === "merge_notes"
                ? "Merged voice recording with shorthand notes"
                : "Appended voice transcription",
          },
          createExecutionContext({
            transport: ctx?.transport ?? "rest",
            batchId,
            executionMode: ctx?.executionMode,
            bridgeContext: ctx?.bridgeContext,
          }),
        );
      }
    } else {
      const targetSpaceId = await this.resolveDefaultCaptureSpaceId(principal, input.spaceId);
      const docTitle =
        input.title?.trim() ||
        transcript.split(/[。！？.!?\r\n]/)[0]?.trim().slice(0, 80) ||
        `Voice Note (${new Date().toISOString().slice(0, 10)})`;
      savedDoc = await this.deps.documentService.createDocument(
        principal,
        {
          spaceId: targetSpaceId,
          kind: effectiveMode === "merge_notes" ? "article" : "clip",
          title: docTitle,
          contentMarkdown: formattedBody,
          tags: [...new Set(["voice", ...(input.tags ?? [])])],
          sourceMeta: {
            ingestChannel: "audio",
            attachmentId: uploadRes.attachment.id,
            assetId: asset.id,
            mode: effectiveMode,
            language: typeof json.language === "string" ? json.language : (resolvedLanguage ?? null),
          },
        },
        ctx,
      );
    }

    if (savedDoc && asset.companionDocumentId !== savedDoc.id) {
      await this.deps.attachmentRepo.updateDocumentAsset(principal.workspaceId, asset.id, {
        companionDocumentId: savedDoc.id,
      });
    }

    return {
      text: transcript,
      language: typeof json.language === "string" ? json.language : (resolvedLanguage ?? null),
      durationSec: typeof json.duration === "number" ? json.duration : null,
      attachmentId: uploadRes.attachment.id,
      assetId: asset.id,
      mode: effectiveMode,
      ...(suggestedActionItems.length > 0 ? { suggestedActionItems } : {}),
      ...(batchId ? { batchId } : {}),
      document: savedDoc,
      node: createdNode,
    };
  }
}
