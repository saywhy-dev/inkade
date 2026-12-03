import { inferClipImageFilename, type ClipperFetchLike } from "@inkade/clipper-core/extractor";
import {
  evaluateScopeAccess,
  InkadeError,
  normalizeClipUrl,
  resolveAllowedSpaceIds,
  type ClipLookupResult,
  type DocumentRecord,
  type IngestClipUrlInput,
} from "@inkade/core";
import {
  DEFAULT_SPACE_IDS,
  type DocumentRepo,
  type RevisionLinkRepo,
  type SpaceRepo,
  type ThreadBindingRepo,
} from "@inkade/db";
import { parseClipHtmlAsync } from "../lib/clip-html-parser.ts";
import {
  assertSafeExternalUrl,
  defaultDnsResolver,
  readBytesWithLimit,
  type DnsResolver,
  type FetchFn,
} from "../lib/ssrf-fetch.ts";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { ServerLogger } from "../logger.ts";
import type { Principal } from "../types.ts";
import type { AttachmentService } from "./attachment-service.ts";
import type { DocumentService } from "./document-service.ts";
import { assertScope, getAllWorkspaceSpaces } from "./scope-guard.ts";

const MAX_REDIRECTS = 5;
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_MIRRORED_IMAGES = 20;
const FETCH_TIMEOUT_MS = 15_000;

export interface ClipperServiceDeps {
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly revisionLinkRepo: RevisionLinkRepo;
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

  constructor(private readonly deps: ClipperServiceDeps) {
    this.resolveDns = deps.resolveDns ?? defaultDnsResolver;
    this.fetchFn =
      deps.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
  }

  private async safeFetch(
    rawUrl: string,
    maxBytes: number,
  ): Promise<{ readonly finalUrl: string; readonly response: Response; readonly bytes: Uint8Array }> {
    let currentUrl = rawUrl;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const validatedUrl = await assertSafeExternalUrl(currentUrl, this.resolveDns);
      const response = await this.fetchFn(validatedUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
          "user-agent": "InkadeClipper/1.0 (+https://inkade.local)",
          accept: "text/html,application/xhtml+xml,image/*;q=0.9,*/*;q=0.8",
        },
      });

      if (
        response.status === 301 ||
        response.status === 302 ||
        response.status === 303 ||
        response.status === 307 ||
        response.status === 308
      ) {
        const location = response.headers.get("location");
        if (!location) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            `Redirect response (${response.status}) missing Location header`,
          );
        }
        currentUrl = new URL(location, validatedUrl).toString();
        continue;
      }

      if (!response.ok) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Failed to fetch URL (${response.status} ${response.statusText})`,
        );
      }

      const bytes = await readBytesWithLimit(response, maxBytes);
      return { finalUrl: validatedUrl.toString(), response, bytes };
    }

    throw new InkadeError("VALIDATION_ERROR", `Too many redirects (>${MAX_REDIRECTS})`);
  }

  private async sanitizeOptionalMetadataUrl(rawUrl: unknown): Promise<string | undefined> {
    if (typeof rawUrl !== "string" || !rawUrl.trim()) return undefined;
    try {
      const validated = await assertSafeExternalUrl(rawUrl.trim(), this.resolveDns);
      return validated.toString();
    } catch {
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
        highlights: [],
        threadBindings: [],
      };
    }

    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
    const candidate =
      allowedSpaces !== "*" && allowedSpaces.size === 0
        ? null
        : await this.deps.documentRepo.findDocumentBySourceUrl(
            principal.workspaceId,
            normalizedUrl,
            {
              kind: "clip",
              spaceIds: allowedSpaces === "*" ? undefined : [...allowedSpaces],
              allowedKinds: principal.scope.allowedKinds,
              tagAllowlist: principal.scope.tagAllowlist,
              includeTrashed: false,
              matchNormalized: true,
            },
          );

    const match =
      candidate &&
      evaluateScopeAccess(
        principal.scope,
        "read",
        { spaceId: candidate.spaceId, kind: candidate.kind, tags: candidate.tags },
        allSpaces,
      ).allowed
        ? candidate
        : null;
    if (!match) {
      return {
        found: false,
        normalizedUrl,
        document: null,
        highlights: [],
        threadBindings: [],
      };
    }

    const [highlights, threadBindings] = await Promise.all([
      this.deps.revisionLinkRepo.listDocumentHighlights(principal.workspaceId, match.id),
      this.deps.threadBindingRepo.listThreadBindings(principal.workspaceId, { documentId: match.id }),
    ]);

    return {
      found: true,
      normalizedUrl,
      document: match,
      highlights,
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
    const targetSpace =
      (input.spaceId ? allSpaces.find((s) => s.id === input.spaceId) : undefined) ??
      allSpaces.find((s) => s.id === DEFAULT_SPACE_IDS.inbox && s.archivedAt === null) ??
      allSpaces.find((s) => s.slug === "inbox" && s.archivedAt === null) ??
      allSpaces.find((s) => s.archivedAt === null);

    if (!targetSpace) {
      throw new InkadeError("NOT_FOUND", "Target space for web clip not found");
    }

    const tags = input.tags ?? [];
    assertScope(
      principal.scope,
      "write",
      { spaceId: targetSpace.id, kind: "clip", tags },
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
      } catch {
        // Keep Tier 1 output if Tier 2 renderer fails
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
          documentId: doc.id,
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
          const imgRes = await this.safeFetch(imgUrl, MAX_IMAGE_BYTES);
          const mimeType =
            imgRes.response.headers.get("content-type")?.split(";")[0]?.trim() ||
            "application/octet-stream";
          if (!mimeType.startsWith("image/")) continue;

          const uploaded = await this.deps.attachmentService.uploadAttachment(principal, {
            documentId: doc.id,
            filename: inferClipImageFilename(imgRes.finalUrl, mimeType, mirroredImages),
            mimeType,
            bytes: imgRes.bytes,
          });
          mirroredReplacements.set(imgUrl, uploaded.downloadUrl);
          mirroredImages++;
        } catch {
          // Keep original URL if image mirroring fails or is blocked by SSRF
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
