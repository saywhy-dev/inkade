import { inferClipImageFilename, type ClipperFetchLike } from "@inkade/clipper-core/extractor";
import {
  evaluateScopeAccess, InkadeError, normalizeClipUrl,
  type ClipLookupResult, type DocumentRecord, type IngestClipUrlInput,
} from "@inkade/core";
import type { DocumentRepo, EntityCommentRepo, SpaceRepo, ThreadBindingRepo } from "@inkade/db";
import { parseClipHtmlAsync } from "../lib/clip-html-parser.ts";
import { resolveTargetSpaceOrThrow } from "../lib/default-space-resolver.ts";
import {
  assertSafeExternalUrl,
  defaultDnsResolver,
  readBytesWithLimit,
  safeFetchExternal,
  type DnsResolver,
  type FetchFn,
} from "../lib/ssrf-fetch.ts";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { ServerLogger } from "../logger.ts";
import type { Principal } from "../types.ts";
import type { AttachmentService } from "./attachment-service.ts";
import type { DocumentService } from "./document-service.ts";
import { assertScope, buildEntityScopePushdown, getAllWorkspaceSpaces } from "./scope-guard.ts";

const MAX_REDIRECTS = 5;
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_MIRRORED_IMAGES = 20;
const FETCH_TIMEOUT_MS = 15_000;

export interface ClipperServiceDeps {
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly entityCommentRepo: EntityCommentRepo;
  readonly threadBindingRepo: ThreadBindingRepo;
  readonly logger?: ServerLogger | undefined;
  readonly documentService: DocumentService;
  readonly attachmentService: AttachmentService;
  readonly resolveDns?: DnsResolver | undefined;
  readonly fetchFn?: FetchFn | undefined;
}

export class ClipperService {
  private readonly resolveDns: DnsResolver;
  private readonly fetchFn: FetchFn;
  private readonly hasCustomFetchFn: boolean;

  constructor(private readonly deps: ClipperServiceDeps) {
    this.resolveDns = deps.resolveDns ?? defaultDnsResolver;
    this.hasCustomFetchFn = deps.fetchFn !== undefined;
    this.fetchFn =
      deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async safeFetch(
    rawUrl: string,
    maxBytes: number,
    options?: {
      readonly referer?: string | undefined;
      readonly accept?: string | undefined;
    },
  ): Promise<{ readonly finalUrl: string; readonly response: Response; readonly bytes: Uint8Array }> {
    const headers: Record<string, string> = {
      "user-agent": "InkadeClipper/1.0 (+https://inkade.local)",
      accept: options?.accept ?? "text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.8",
    };
    if (options?.referer) {
      try {
        const parsedReferer = new URL(options.referer);
        if (parsedReferer.protocol === "http:" || parsedReferer.protocol === "https:") {
          headers.referer = parsedReferer.toString();
        }
      } catch {
        // intentional-fallback: a malformed caller-supplied referer is simply dropped; the fetch
        // still proceeds with the SSRF-checked headers so one bad header cannot block a clip.
      }
    }

    const { finalUrl, response } = await safeFetchExternal(rawUrl, {
      resolveDns: this.resolveDns,
      fetchFn: this.hasCustomFetchFn ? this.fetchFn : undefined,
      hasCustomFetchFn: this.hasCustomFetchFn,
      maxRedirects: MAX_REDIRECTS,
      init: {
        method: "GET",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers,
      },
    });

    if (!response.ok) {
      await response.body?.cancel().catch(() => { /* best-effort response drain on HTTP error */ });
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Failed to fetch URL (${response.status} ${response.statusText})`,
        { httpStatus: response.status },
      );
    }

    const bytes = await readBytesWithLimit(response, maxBytes);
    return { finalUrl, response, bytes };
  }

  private async fetchImageWithRefererFallback(
    imgUrl: string,
    sourcePageUrl: string,
  ): Promise<{ readonly finalUrl: string; readonly response: Response; readonly bytes: Uint8Array }> {
    const candidates: Array<string | undefined> = [];
    if (sourcePageUrl) {
      candidates.push(sourcePageUrl);
    }
    try {
      const imgOriginReferer = `${new URL(imgUrl).origin}/`;
      if (!candidates.includes(imgOriginReferer)) {
        candidates.push(imgOriginReferer);
      }
    } catch {
      // intentional-fallback: the image host is not a parseable URL; the referer candidate list
      // still includes the source page and no-referrer, both validated by safeFetchExternal.
    }
    candidates.push(undefined);

    let lastErr: unknown;
    for (const referer of candidates) {
      try {
        return await this.safeFetch(imgUrl, MAX_IMAGE_BYTES, {
          referer,
          accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
        });
      } catch (err) {
        lastErr = err;
        const status =
          err instanceof InkadeError && typeof err.details?.httpStatus === "number"
            ? err.details.httpStatus
            : null;
        // Only retry alternate Referer candidates on auth/hotlink rejections (401/403).
        if (status !== 403 && status !== 401) {
          throw err;
        }
      }
    }
    throw lastErr;
  }

  private async sanitizeOptionalMetadataUrl(rawUrl: unknown): Promise<string | undefined> {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return undefined;
    try {
      const validated = await assertSafeExternalUrl(rawUrl.trim(), this.resolveDns);
      return validated.toString();
    } catch {
      // intentional-fallback: fail closed on unvalidated/unsafe metadata URLs by omitting the
      // field; the clip itself is unaffected and no external request is made for this URL.
      return undefined;
    }
  }

  async lookupByUrl(principal: Principal, rawUrl: string): Promise<ClipLookupResult> {
    const normalizedUrl = normalizeClipUrl(rawUrl);
    if (!normalizedUrl) {
      return {
        found: false,
        normalizedUrl,
        document: null,
        comments: [],
        threadBindings: [],
      };
    }

    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const docPushdown = buildEntityScopePushdown(principal, allSpaces, "document");
    const candidate = docPushdown.isEmpty
      ? null
      : await this.deps.documentRepo.findDocumentBySourceUrl(principal.workspaceId, normalizedUrl, {
          kind: "clip", spaceIds: docPushdown.filter.spaceIds, allowedEntityTypes: docPushdown.filter.allowedEntityTypes,
          tagAllowlist: docPushdown.filter.tagAllowlist, includeTrashed: false, matchNormalized: true,
        });

    const match =
      candidate &&
      evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: "document", spaceId: candidate.spaceId, tags: candidate.tags, trustTier: candidate.trustTier },
        allSpaces,
      ).allowed
        ? candidate
        : null;
    if (!match) {
      return {
        found: false,
        normalizedUrl,
        document: null,
        comments: [],
        threadBindings: [],
      };
    }

    const [commentsRes, threadBindings] = await Promise.all([
      this.deps.entityCommentRepo.listComments(principal.workspaceId, { targetType: "document", targetId: match.id, limit: 200 }),
      this.deps.threadBindingRepo.listThreadBindings(principal.workspaceId, { targetType: "document", targetId: match.id }),
    ]);

    return {
      found: true,
      normalizedUrl,
      document: match,
      comments: commentsRes.comments,
      threadBindings,
    };
  }

  async ingestUrl(
    principal: Principal,
    input: IngestClipUrlInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly document: DocumentRecord; readonly mirroredImages: number }> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const targetSpace = resolveTargetSpaceOrThrow(allSpaces, {
      preferredSpaceId: input.spaceId,
      allowArchivedPreferred: true,
      preferredPresets: ["inbox"],
      notFoundMessage: "Target space for web clip not found",
    });

    const tags = input.tags ?? [];
    assertScope(
      principal.scope,
      "write",
      { entityType: "document", spaceId: targetSpace.id, tags },
      allSpaces,
    );

    const fetched = await this.safeFetch(input.url, MAX_HTML_BYTES);
    let html = new TextDecoder().decode(fetched.bytes);
    const safeAdapterFetch: ClipperFetchLike = async (targetInput) => {
      const targetUrl =
        typeof targetInput === "string"
          ? targetInput
          : targetInput instanceof URL
            ? targetInput.toString()
            : targetInput.url;
      const subRes = await this.safeFetch(targetUrl, MAX_HTML_BYTES);
      const copy = new Uint8Array(subRes.bytes.byteLength);
      copy.set(subRes.bytes);
      return new Response(copy, {
        status: subRes.response.status,
        statusText: subRes.response.statusText,
        headers: subRes.response.headers,
      });
    };

    let parsed = await parseClipHtmlAsync(html, fetched.finalUrl, { fetchFn: safeAdapterFetch });
    let extractorLabel: string = parsed.extractor;

    // Optional Tier 2 headless SPA fallback via INKADE_CLIPPER_RENDERER
    const tier2Endpoint = process.env.INKADE_CLIPPER_RENDERER?.trim();
    if (tier2Endpoint && parsed.markdown.trim().length < 80) {
      try {
        const t2Res = await this.fetchFn(tier2Endpoint, {
          method: "POST",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: fetched.finalUrl }),
        });
        if (t2Res.ok) {
          const payload = (await t2Res.json()) as { html?: string; finalUrl?: string };
          if (typeof payload.html === "string" && payload.html.trim().length > 0) {
            html = payload.html;
            parsed = await parseClipHtmlAsync(html, payload.finalUrl ?? fetched.finalUrl, {
              fetchFn: safeAdapterFetch,
            });
            extractorLabel = "tier2-renderer";
          }
        }
      } catch (err) {
        this.deps.logger?.warn({ err, url: fetched.finalUrl }, "Tier 2 clipper renderer fallback");
      }
    }

    const rawFavicon = parsed.meta.favicon;
    const rawCoverImage = parsed.meta.image;
    const [safeFaviconUrl, safeExternalCoverUrl] = await Promise.all([
      this.sanitizeOptionalMetadataUrl(rawFavicon),
      this.sanitizeOptionalMetadataUrl(rawCoverImage),
    ]);

    const cleanBaseMeta: Record<string, unknown> = {
      ...parsed.meta,
      extractor: extractorLabel,
      ...(parsed.adapterId ? { siteAdapter: parsed.adapterId } : {}),
      favicon: safeFaviconUrl,
      faviconUrl: safeFaviconUrl,
      image: safeExternalCoverUrl,
      coverImageUrl: safeExternalCoverUrl,
    };

    const finalTitle = input.title?.trim() || parsed.title;
    let doc = await this.deps.documentService.createDocument(
      principal,
      {
        spaceId: targetSpace.id,
        kind: "clip",
        title: finalTitle,
        contentMarkdown: parsed.markdown,
        tags,
        sourceUrl: fetched.finalUrl,
        sourceMeta: cleanBaseMeta,
        pinned: false,
      },
      ctx,
    );

    let snapshotAttachmentId: string | undefined;
    if (input.saveHtmlSnapshot !== false && html.length > 0) {
      try {
        const snap = await this.deps.attachmentService.uploadAttachment(principal, {
          bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
          filename: "snapshot.html",
          mimeType: "text/html; charset=utf-8",
          bytes: new TextEncoder().encode(html),
        });
        snapshotAttachmentId = snap.attachment.id;
      } catch (err) {
        // Non-fatal if snapshot attachment fails
        this.deps.logger?.warn({ err, documentId: doc.id }, "Clip snapshot attachment failed");
      }
    }

    let mirroredImages = 0;
    let updatedMarkdown = parsed.markdown;
    const mirroredReplacements = new Map<string, string>();
    if (input.mirrorImages !== false && updatedMarkdown.includes("![")) {
      const imageMatches = [...updatedMarkdown.matchAll(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)];
      let processed = 0;

      for (const match of imageMatches) {
        if (processed >= MAX_MIRRORED_IMAGES) break;
        const imgUrl = match[2];
        if (!imgUrl || mirroredReplacements.has(imgUrl)) continue;
        processed++;

        try {
          const imgRes = await this.fetchImageWithRefererFallback(
            imgUrl,
            fetched.finalUrl || input.url,
          );
          const mimeType =
            imgRes.response.headers.get("content-type")?.split(";")[0]?.trim() ||
            "application/octet-stream";
          if (!mimeType.startsWith("image/")) continue;

          const uploaded = await this.deps.attachmentService.uploadAttachment(principal, {
            bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
            filename: inferClipImageFilename(imgRes.finalUrl, mimeType, mirroredImages),
            mimeType,
            bytes: imgRes.bytes,
          });
          mirroredReplacements.set(imgUrl, uploaded.downloadUrl);
          mirroredImages++;
        } catch (err) {
          this.deps.logger?.warn({ err, imgUrl, documentId: doc.id }, "Clip image mirror skipped");
        }
      }

      if (mirroredReplacements.size > 0) {
        for (const [origUrl, localUrl] of mirroredReplacements.entries()) {
          updatedMarkdown = updatedMarkdown.split(origUrl).join(localUrl);
        }
      }
    }

    const mirroredCoverUrl =
      safeExternalCoverUrl && mirroredReplacements.get(safeExternalCoverUrl)
        ? mirroredReplacements.get(safeExternalCoverUrl)
        : safeExternalCoverUrl;

    if (
      updatedMarkdown !== parsed.markdown ||
      snapshotAttachmentId ||
      mirroredCoverUrl !== safeExternalCoverUrl
    ) {
      doc = await this.deps.documentService.updateDocument(
        principal,
        doc.id,
        {
          ...(updatedMarkdown !== parsed.markdown
            ? { contentMarkdown: updatedMarkdown, changeSummary: "Mirrored clip images" }
            : {}),
          sourceMeta: {
            ...cleanBaseMeta,
            image: mirroredCoverUrl,
            coverImageUrl: mirroredCoverUrl,
            ...(snapshotAttachmentId ? { snapshotAttachmentId } : {}),
            mirroredImages,
          },
        },
        ctx,
      );
    }

    return { document: doc, mirroredImages };
  }
}
