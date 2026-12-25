import { inferClipImageFilename, type ClipperFetchLike } from "@inkade/clipper-core/extractor";
import {
  buildCaptureSourceMeta,
  evaluateScopeAccess,
  ignoreExpectedError,
  INKADE_ERROR_CODES,
  InkadeError,
  isInkadeError,
  isSafeCaptureOriginUrl,
  normalizeClipUrl,
  type AttachmentId,
  type ClipLookupResult,
  type ContentTrustTier,
  type DocumentRecord,
  type IngestClipUrlInput,
  type SpaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  OBJECT_BLOB_ROLES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { parseClipHtmlAsync } from "../lib/clip-html-parser.ts";
import { resolveTargetSpaceOrThrow } from "../lib/default-space-resolver.ts";
import { deriveDocumentTrustTier } from "../lib/trust.ts";
import {
  assertSafeExternalUrl,
  defaultDnsResolver,
  readBytesWithLimit,
  safeFetchExternal,
  type DnsResolver,
  type FetchFn,
} from "../lib/ssrf-fetch.ts";
import { withSuppressedAudit, type ExecutionContext } from "../application/execution-context.ts";
import type { ServerLogger } from "../logger.ts";
import type { Principal } from "../types.ts";
import type { AttachmentService, UploadAttachmentResult } from "./attachment-service.ts";
import type { DocumentService } from "./document-service.ts";
import {
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  isWorkspaceOwnerPrincipal,
} from "./scope-guard.ts";

const MAX_REDIRECTS = 5;
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_MIRRORED_IMAGES = 20;
const FETCH_TIMEOUT_MS = 15_000;

export interface ClipperServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly logger?: ServerLogger | undefined;
  readonly documentService: DocumentService;
  readonly attachmentService: AttachmentService;
  readonly resolveDns?: DnsResolver | undefined;
  readonly fetchFn?: FetchFn | undefined;
}

/** One remote clip image already fetched into memory by the lock-free prepare phase. */
interface PreparedClipImage {
  readonly origUrl: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

/**
 * Everything `commitClipIngest` needs, produced with zero DB locks and zero disk writes: the page
 * HTML/Tier-2 payload, its sanitized metadata and the mirrored image buffers live only in memory
 * until the short commit transaction uploads them.
 */
interface PreparedClipIngest {
  readonly targetSpaceId: SpaceId;
  readonly tags: string[];
  readonly trustTier: ContentTrustTier;
  readonly title: string;
  readonly markdown: string;
  readonly finalUrl: string;
  readonly sourceMeta: Record<string, unknown>;
  readonly snapshotBytes: Uint8Array | undefined;
  readonly images: readonly PreparedClipImage[];
  readonly coverImageUrl: string | undefined;
}

interface StagedClipImage {
  readonly origUrl: string;
  readonly uploaded: UploadAttachmentResult;
}

/** Blobs uploaded lock-free before the document transaction; exact ids drive rollback cleanup. */
export interface StagedClipAttachments {
  readonly snapshot: UploadAttachmentResult | null;
  readonly images: readonly StagedClipImage[];
  readonly writtenStorageKeys: readonly string[];
  readonly attachmentIds: readonly AttachmentId[];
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

    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const docPushdown = buildEntityScopePushdown(principal, allSpaces, "document");
    const candidate = docPushdown.isEmpty
      ? null
      : await this.deps.kernel.proseTree.findDocumentBySourceUrl(principal.workspaceId, normalizedUrl, {
          kind: DOCUMENT_KINDS.byKey.Clip, spaceIds: docPushdown.filter.spaceIds, allowedEntityTypes: docPushdown.filter.allowedEntityTypes,
          tagAllowlist: docPushdown.filter.tagAllowlist, includeTrashed: false, matchNormalized: true,
        });

    const match =
      candidate &&
      evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: candidate.spaceId, tags: candidate.tags, trustTier: candidate.trustTier },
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
      this.deps.kernel.object.listComments(principal.workspaceId, { targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: match.id, limit: 200 }),
      this.deps.kernel.object.listThreadBindings(principal.workspaceId, { targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: match.id }),
    ]);

    return {
      found: true,
      normalizedUrl,
      document: match,
      comments: commentsRes.comments,
      threadBindings: threadBindings.map((binding) => ({ ...binding, targetTitle: match.title })),
    };
  }

  /**
   * Lock-free half of a clip ingest: resolves the target space, authorizes the write, fetches the
   * page (plus the optional Tier-2 render), sanitizes metadata URLs and pulls up to
   * `MAX_MIRRORED_IMAGES` remote images into memory buffers.
   *
   * Every external HTTP request happens here, so `commitClipIngest` never holds
   * `BEGIN IMMEDIATE` across the network and nothing is written to disk before the transaction.
   */
  async prepareClipIngest(
    principal: Principal,
    input: IngestClipUrlInput,
  ): Promise<PreparedClipIngest> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const targetSpace = resolveTargetSpaceOrThrow(allSpaces, {
      preferredSpaceId: input.spaceId,
      allowArchivedPreferred: true,
      preferredPresets: ["inbox"],
      notFoundMessage: "Target space for web clip not found",
    });

    const tags = input.tags ?? [];
    const clipTrustTier = deriveDocumentTrustTier(
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        kind: "clip",
        sourceUrl: input.url,
        sourceMeta: null,
        properties: null,
        lastEditedByType: principal.actorType,
      },
      { isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal) },
    );
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: targetSpace.id, tags, trustTier: clipTrustTier },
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

    const baseClipMeta: Record<string, unknown> = {
      ...parsed.meta,
      extractor: extractorLabel,
      ...(parsed.adapterId ? { siteAdapter: parsed.adapterId } : {}),
      favicon: safeFaviconUrl,
      faviconUrl: safeFaviconUrl,
      image: safeExternalCoverUrl,
      coverImageUrl: safeExternalCoverUrl,
    };
    const resolvedOriginUrl =
      input.captureOriginUrl ??
      (isSafeCaptureOriginUrl(fetched.finalUrl) ? fetched.finalUrl : undefined);
    const cleanBaseMeta: Record<string, unknown> = input.captureSource
      ? buildCaptureSourceMeta(
          {
            captureSource: input.captureSource,
            ...(resolvedOriginUrl !== undefined ? { captureOriginUrl: resolvedOriginUrl } : {}),
            ...(input.captureClient !== undefined ? { captureClient: input.captureClient } : {}),
          },
          baseClipMeta,
        )
      : baseClipMeta;

    const finalTitle = input.title?.trim() || parsed.title;
    const snapshotBytes =
      input.saveHtmlSnapshot !== false && html.length > 0
        ? new TextEncoder().encode(html)
        : undefined;

    const images: PreparedClipImage[] = [];
    if (input.mirrorImages !== false && parsed.markdown.includes("![")) {
      const imageMatches = [
        ...parsed.markdown.matchAll(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g),
      ];
      const seenUrls = new Set<string>();
      let processed = 0;

      for (const match of imageMatches) {
        if (processed >= MAX_MIRRORED_IMAGES) break;
        const imgUrl = match[2];
        if (!imgUrl || seenUrls.has(imgUrl)) continue;
        seenUrls.add(imgUrl);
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

          images.push({
            origUrl: imgUrl,
            filename: inferClipImageFilename(imgRes.finalUrl, mimeType, images.length),
            mimeType,
            bytes: imgRes.bytes,
          });
        } catch (err) {
          this.deps.logger?.warn({ err, imgUrl }, "Clip image mirror skipped");
        }
      }
    }

    return {
      targetSpaceId: targetSpace.id,
      tags,
      trustTier: clipTrustTier,
      title: finalTitle,
      markdown: parsed.markdown,
      finalUrl: fetched.finalUrl,
      sourceMeta: cleanBaseMeta,
      snapshotBytes,
      images,
      coverImageUrl: safeExternalCoverUrl,
    };
  }

  /**
   * Lock-free upload half of a clip commit: uploads the buffered snapshot and mirrored images as
   * unbound drafts, each through `AttachmentService.uploadAttachment`'s own short transaction.
   * Must never run inside `kernel.withTx` (avoids SQLite write-lock <-> blob-lock AB-BA deadlock).
   */
  async stageClipAttachments(
    principal: Principal,
    prepared: PreparedClipIngest,
    ctx?: ExecutionContext,
  ): Promise<StagedClipAttachments> {
    if (this.deps.kernel.tx.isInTransaction()) {
      throw new InkadeError(
        "INTERNAL_ERROR",
        "Clip attachment uploads must run outside kernel.withTx",
      );
    }
    const attachmentCtx = withSuppressedAudit(ctx);
    const draftScope = {
      spaceId: prepared.targetSpaceId,
      tags: prepared.tags,
      trustTier: prepared.trustTier,
    } as const;
    const writtenStorageKeys: string[] = [];
    const attachmentIds: AttachmentId[] = [];
    let snapshot: UploadAttachmentResult | null = null;
    if (prepared.snapshotBytes !== undefined) {
      try {
        snapshot = await this.deps.attachmentService.uploadAttachment(
          principal,
          {
            filename: "snapshot.html",
            mimeType: "text/html; charset=utf-8",
            bytes: prepared.snapshotBytes,
          },
          attachmentCtx,
          { draftScope },
        );
        writtenStorageKeys.push(snapshot.attachment.storageKey);
        attachmentIds.push(snapshot.attachment.id);
      } catch (err) {
        this.deps.logger?.warn({ err }, "Clip snapshot attachment failed");
      }
    }
    const images: StagedClipImage[] = [];
    for (const image of prepared.images) {
      try {
        const uploaded = await this.deps.attachmentService.uploadAttachment(
          principal,
          {
            filename: image.filename,
            mimeType: image.mimeType,
            bytes: image.bytes,
          },
          attachmentCtx,
          { draftScope },
        );
        writtenStorageKeys.push(uploaded.attachment.storageKey);
        attachmentIds.push(uploaded.attachment.id);
        images.push({ origUrl: image.origUrl, uploaded });
      } catch (err) {
        this.deps.logger?.warn({ err, imgUrl: image.origUrl }, "Clip image mirror skipped");
      }
    }
    return { snapshot, images, writtenStorageKeys, attachmentIds };
  }

  private async cleanupStagedAttachments(
    staged: StagedClipAttachments,
    attachmentIds?: readonly AttachmentId[],
  ): Promise<void> {
    const targetIds = attachmentIds ?? staged.attachmentIds;
    if (targetIds.length === 0) return;
    const idSet = new Set(targetIds);
    const keys = new Set<string>();
    if (staged.snapshot && idSet.has(staged.snapshot.attachment.id)) {
      keys.add(staged.snapshot.attachment.storageKey);
    }
    for (const image of staged.images) {
      if (idSet.has(image.uploaded.attachment.id)) {
        keys.add(image.uploaded.attachment.storageKey);
      }
    }
    if (keys.size === 0) return;
    await this.deps.attachmentService.deleteBlobsByStorageKeys([...keys], {
      attachmentIds: targetIds,
    });
  }

  private async commitClipDocument(
    principal: Principal,
    prepared: PreparedClipIngest,
    staged: StagedClipAttachments,
    ctx?: ExecutionContext,
  ): Promise<{
    readonly document: DocumentRecord;
    readonly mirroredImages: number;
    readonly failedAttachmentIds: readonly AttachmentId[];
  }> {
    const attachmentCtx = withSuppressedAudit(ctx);
    const failedAttachmentIds: AttachmentId[] = [];
    const isReclaimedAttachmentError = (err: unknown, attachmentId: AttachmentId): boolean =>
      isInkadeError(err) &&
      err.code === INKADE_ERROR_CODES.byKey.Conflict &&
      err.details?.attachmentStatus === "reclaimed" &&
      (err.details?.attachmentId === undefined || err.details?.attachmentId === attachmentId);
    let doc = await this.deps.documentService.createDocument(
      principal,
      {
        spaceId: prepared.targetSpaceId,
        kind: DOCUMENT_KINDS.byKey.Clip,
        title: prepared.title,
        contentMarkdown: prepared.markdown,
        tags: prepared.tags,
        sourceUrl: prepared.finalUrl,
        sourceMeta: prepared.sourceMeta,
        pinned: false,
      },
      ctx,
    );

    let snapshotAttachmentId: string | undefined;
    if (staged.snapshot) {
      try {
        await this.deps.attachmentService.bindToEntity(
          principal,
          staged.snapshot.attachment.id,
          { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id, role: OBJECT_BLOB_ROLES.byKey.Inline },
          attachmentCtx,
        );
        snapshotAttachmentId = staged.snapshot.attachment.id;
      } catch (err) {
        if (isReclaimedAttachmentError(err, staged.snapshot.attachment.id)) throw err;
        failedAttachmentIds.push(staged.snapshot.attachment.id);
        this.deps.logger?.warn({ err, documentId: doc.id }, "Clip snapshot attachment failed");
      }
    }

    const mirroredReplacements = new Map<string, string>();
    for (const image of staged.images) {
      try {
        await this.deps.attachmentService.bindToEntity(
          principal,
          image.uploaded.attachment.id,
          { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id, role: OBJECT_BLOB_ROLES.byKey.Inline },
          attachmentCtx,
        );
        mirroredReplacements.set(image.origUrl, image.uploaded.downloadUrl);
      } catch (err) {
        if (isReclaimedAttachmentError(err, image.uploaded.attachment.id)) throw err;
        failedAttachmentIds.push(image.uploaded.attachment.id);
        this.deps.logger?.warn(
          { err, imgUrl: image.origUrl, documentId: doc.id },
          "Clip image mirror skipped",
        );
      }
    }

    const mirroredImages = mirroredReplacements.size;
    let updatedMarkdown = prepared.markdown;
    for (const [origUrl, localUrl] of mirroredReplacements.entries()) {
      updatedMarkdown = updatedMarkdown.split(origUrl).join(localUrl);
    }
    const mirroredCoverUrl =
      prepared.coverImageUrl && mirroredReplacements.get(prepared.coverImageUrl)
        ? mirroredReplacements.get(prepared.coverImageUrl)
        : prepared.coverImageUrl;

    if (
      updatedMarkdown !== prepared.markdown ||
      snapshotAttachmentId !== undefined ||
      mirroredCoverUrl !== prepared.coverImageUrl
    ) {
      doc = await this.deps.documentService.updateDocument(
        principal,
        doc.id,
        {
          ...(updatedMarkdown !== prepared.markdown
            ? { contentMarkdown: updatedMarkdown, changeSummary: "Mirrored clip images" }
            : {}),
          sourceMeta: {
            ...prepared.sourceMeta,
            image: mirroredCoverUrl,
            coverImageUrl: mirroredCoverUrl,
            ...(snapshotAttachmentId ? { snapshotAttachmentId } : {}),
            mirroredImages,
          },
        },
        ctx,
      );
    }
    return { document: doc, mirroredImages, failedAttachmentIds };
  }

  /**
   * Short transactional half of a clip ingest: uploads run lock-free before the transaction,
   * the document + bindings commit in one short transaction, and cleanup is awaited explicitly
   * outside that transaction (never via a detached rollback hook or nested savepoint).
   */
  async commitClipIngest(
    principal: Principal,
    input: IngestClipUrlInput,
    prepared: PreparedClipIngest,
    ctx?: ExecutionContext,
    staged?: StagedClipAttachments,
  ): Promise<{ readonly document: DocumentRecord; readonly mirroredImages: number }> {
    void input;
    if (this.deps.kernel.tx.isInTransaction()) {
      throw new InkadeError(
        "INTERNAL_ERROR",
        "Clip attachment uploads must run outside kernel.withTx",
      );
    }
    const activeStaged = staged ?? (await this.stageClipAttachments(principal, prepared, ctx));
    const cleanupBestEffort = async (
      message: string,
      failedAttachmentIds?: Parameters<ClipperService["cleanupStagedAttachments"]>[1],
    ): Promise<void> => {
      try {
        await this.cleanupStagedAttachments(activeStaged, failedAttachmentIds);
      } catch (cleanupErr) {
        this.deps.logger?.warn({ err: cleanupErr }, message);
        ignoreExpectedError(cleanupErr, "cleanup_best_effort");
      }
    };
    let committed: Awaited<ReturnType<ClipperService["commitClipDocument"]>>;
    try {
      committed = await this.deps.kernel.withTx(() =>
        this.commitClipDocument(principal, prepared, activeStaged, ctx),
      );
    } catch (err) {
      await cleanupBestEffort("Failed to clean up rolled-back clip attachments");
      throw err;
    }
    if (committed.failedAttachmentIds.length > 0) {
      await cleanupBestEffort(
        "Failed to clean up unbound clip attachments",
        committed.failedAttachmentIds,
      );
    }
    return { document: committed.document, mirroredImages: committed.mirroredImages };
  }

  /**
   * Clip ingest entrypoint for MCP `clip_url` and direct service callers: the network-heavy
   * prepare and attachment staging run with no lock held, then one short transaction commits the
   * document and its bindings.
   */
  async ingestUrl(
    principal: Principal,
    input: IngestClipUrlInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly document: DocumentRecord; readonly mirroredImages: number }> {
    const prepared = await this.prepareClipIngest(principal, input);
    return this.commitClipIngest(principal, input, prepared, ctx);
  }
}
