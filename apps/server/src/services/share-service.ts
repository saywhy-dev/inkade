import { randomBytes } from "node:crypto";
import {
  DOCUMENT_KINDS,
  evaluateScopeAccess,
  fnv1a32,
  InkadeError,
  isSystemInternalDocument,
  parseMarkdownWithFrontmatter,
  resolveDocumentDisplayTitle,
  stripMarkdownToExcerpt,
  stripMarkdownToPlainText,
  type AttachmentId,
  type CreateShareLinkInput,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type PublicSharedDocument,
  type ShareLink,
  type ShareLinkId,
  type ViewQueryDocumentItem,
  type ViewQueryResponse,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import { BoundedLruCache } from "../lib/bounded-cache.ts";
import {
  buildPublicWikilinkKeySet,
  degradeArtifactBlocksInMarkdown,
  evaluateEmbeddedInkadeViews,
  excerptMayLeakPrivateKey,
  extractValidInkadeViewBlocks,
  indexSpaceSchemaFields,
  mergeSpacePropertySchemaFields,
  rewritePublicAttachmentUrls,
  sanitizePublicDocumentProperties,
  sanitizePublicWikilinksInText,
  type PublicWikilinkKeySet,
} from "./public-view-renderer.ts";
import {
  assertPrincipalGovernanceAllowed,
  getAllWorkspaceSpaces,
  iterateDocumentSummaryBatches,
  loadAuthorizedActiveDocument,
  loadAuthorizedDocument,
} from "./scope-guard.ts";
import { collectSpaceSubtreeIds } from "../lib/space-tree-utils.ts";
import {
  publishDocumentEntityChanged,
  type EntityChange,
} from "../realtime/entity-events.ts";
import type { ResolvedBlobHandle } from "./blob/object-store.ts";
import { assertActivePublicAttachmentBinding } from "./public-attachment-binding.ts";
import { resolvePublicBasePath } from "./public-site/types.ts";

const SHARE_SUMMARY_CACHE_MAX_ENTRIES = 128;
const SHARE_SUMMARY_SAMPLE_SIZE = 50;

interface CachedShareWorkspaceSummaries {
  readonly watermark: string;
  readonly docs: readonly DocumentSummary[];
}

interface CachedShareWikilinkKeys {
  readonly watermark: string;
  readonly keySet: PublicWikilinkKeySet;
}

export class ShareService {
  private readonly workspaceSummariesCache = new BoundedLruCache<
    string,
    CachedShareWorkspaceSummaries
  >({ maxEntries: 32 });
  private readonly wikilinkKeyCache = new BoundedLruCache<string, CachedShareWikilinkKeys>({
    maxEntries: SHARE_SUMMARY_CACHE_MAX_ENTRIES,
  });

  constructor(
    private readonly kernel: InkadeDbKernel,
    private readonly sseHub: SseHub,
  ) {}

  /**
   * Publishes one share-link entity-change frame.
   *
   * Inside a `CommandPipeline` (`ctx.postCommit` present) the frame is queued and only fires after
   * the outermost transaction commits, so a rolled-back share-link write emits zero SSE frames.
   * Direct service calls outside the pipeline keep the original synchronous behaviour.
   */
  private publishShareChange(
    principal: Principal,
    doc: DocumentRecord,
    change: EntityChange,
    ctx?: ExecutionContext,
  ): void {
    if (ctx?.suppressSse) return;
    const publish = (): void => {
      publishDocumentEntityChanged(this.sseHub, principal, doc, change);
    };
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueSse(publish);
      return;
    }
    publish();
  }

  async listShareLinks(
    principal: Principal,
    documentId?: DocumentId,
  ): Promise<readonly ShareLink[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);

    if (documentId) {
      await loadAuthorizedActiveDocument(this.kernel, principal, documentId, "read", {
        allSpaces,
      });
      return this.kernel.proseTree.listShareLinks(principal.workspaceId, documentId);
    }

    const links = await this.kernel.proseTree.listShareLinks(principal.workspaceId);
    if (links.length === 0) return [];

    const docCache = new Map<DocumentId, DocumentRecord | null>();
    await Promise.all(
      [...new Set(links.map((l) => l.documentId))].map(async (id) => {
        docCache.set(id, await this.kernel.proseTree.getDocumentById(principal.workspaceId, id));
      }),
    );

    return links.filter((link) => {
      const doc = docCache.get(link.documentId);
      if (!doc || doc.trashedAt !== null) return false;
      return evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
        allSpaces,
      ).allowed;
    });
  }

  async createShareLink(
    principal: Principal,
    input: CreateShareLinkInput,
    ctx?: ExecutionContext,
  ): Promise<ShareLink> {
    assertPrincipalGovernanceAllowed(principal, "share_link.create");
    const { doc } = await loadAuthorizedActiveDocument(
      this.kernel,
      principal,
      input.documentId,
      "write",
    );

    if (input.expiresAt !== undefined && input.expiresAt !== null) {
      const ts = Date.parse(input.expiresAt);
      if (Number.isNaN(ts)) {
        throw new InkadeError("VALIDATION_ERROR", "expiresAt must be a valid ISO timestamp");
      }
    }

    const token = randomBytes(24).toString("base64url");
    const shareLink = await this.kernel.proseTree.createShareLink(principal.workspaceId, {
      documentId: input.documentId,
      token,
      expiresAt: input.expiresAt ?? null,
    });

    this.publishShareChange(
      principal,
      doc,
      {
        entity: "document",
        entitySubtype: "share_link",
        action: "created",
        entityId: shareLink.id,
        relatedDocumentId: doc.id,
      },
      ctx,
    );

    return shareLink;
  }

  async revokeShareLink(
    principal: Principal,
    shareLinkId: ShareLinkId,
    ctx?: ExecutionContext,
  ): Promise<ShareLink> {
    assertPrincipalGovernanceAllowed(principal, "share_link.revoke");
    const existing = await this.kernel.proseTree.getShareLinkById(principal.workspaceId, shareLinkId);
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Share link "${shareLinkId}" not found`);
    }
    const { doc } = await loadAuthorizedDocument(
      this.kernel,
      principal,
      existing.documentId,
      "write",
      { allowTrashed: true },
    );

    const revoked = await this.kernel.proseTree.revokeShareLink(principal.workspaceId, shareLinkId);
    this.publishShareChange(
      principal,
      doc,
      {
        entity: "document",
        entitySubtype: "share_link",
        action: "revoked",
        entityId: revoked.id,
        relatedDocumentId: doc.id,
      },
      ctx,
    );
    return revoked;
  }

  private async loadActivePublicShareDoc(token: string): Promise<{
    readonly shareLink: ShareLink;
    readonly doc: DocumentRecord;
  }> {
    const shareLink = await this.kernel.proseTree.getShareLinkByToken(token);
    if (!shareLink || shareLink.revokedAt !== null) {
      throw new InkadeError("NOT_FOUND", "Share link not found or revoked");
    }
    if (shareLink.expiresAt !== null && Date.parse(shareLink.expiresAt) <= Date.now()) {
      throw new InkadeError("NOT_FOUND", "Share link has expired");
    }

    const doc = await this.kernel.proseTree.getDocumentById(
      shareLink.workspaceId,
      shareLink.documentId,
    );
    if (!doc || doc.trashedAt !== null || isSystemInternalDocument(doc)) {
      throw new InkadeError("NOT_FOUND", "Shared document is no longer available");
    }
    return { shareLink, doc };
  }

  async resolvePublicShareAttachment(
    token: string,
    attachmentId: AttachmentId,
    resolveBlob: (
      workspaceId: WorkspaceId,
      id: AttachmentId,
    ) => Promise<ResolvedBlobHandle>,
  ): Promise<ResolvedBlobHandle> {
    const { shareLink, doc } = await this.loadActivePublicShareDoc(token);
    await assertActivePublicAttachmentBinding(
      this.kernel,
      shareLink.workspaceId,
      doc.id,
      attachmentId,
    );
    return resolveBlob(shareLink.workspaceId, attachmentId);
  }

  private async loadWorkspaceDocumentSummariesBounded(
    workspaceId: DocumentRecord["workspaceId"],
  ): Promise<readonly DocumentSummary[]> {
    const allDocs: DocumentSummary[] = [];
    for await (const batch of iterateDocumentSummaryBatches(this.kernel.proseTree, workspaceId, {
      includeTrashed: true,
      includeSystem: true,
    })) {
      allDocs.push(...batch);
    }
    return allDocs;
  }

  private async computeWorkspaceSummariesWatermark(
    workspaceId: DocumentRecord["workspaceId"],
  ): Promise<string> {
    const [recentDocs, docCount] = await Promise.all([
      this.kernel.proseTree.listDocumentSummaries(workspaceId, {
        includeTrashed: true,
        includeSystem: true,
        limit: SHARE_SUMMARY_SAMPLE_SIZE,
      }),
      this.kernel.proseTree.countDocumentSummaries(workspaceId, {
        includeTrashed: true,
        includeSystem: true,
      }),
    ]);
    let maxUpdatedAt = "";
    let versionSum = 0;
    let digest = 0x811c9dc5;
    for (const doc of recentDocs) {
      if (doc.updatedAt > maxUpdatedAt) maxUpdatedAt = doc.updatedAt;
      versionSum += doc.version;
      digest =
        (digest ^
          fnv1a32(`${doc.id}:${doc.version}:${doc.updatedAt}:${doc.title}:${doc.slug}`)) >>>
        0;
    }
    return `${docCount}:${recentDocs.length}:${maxUpdatedAt}:${versionSum}:${digest.toString(36)}`;
  }

  private async loadWorkspaceDocumentSummariesCached(
    workspaceId: DocumentRecord["workspaceId"],
  ): Promise<{ readonly docs: readonly DocumentSummary[]; readonly watermark: string }> {
    const watermark = await this.computeWorkspaceSummariesWatermark(workspaceId);
    const cached = this.workspaceSummariesCache.get(workspaceId);
    if (cached && cached.watermark === watermark) {
      return { docs: cached.docs, watermark };
    }
    const docs = await this.loadWorkspaceDocumentSummariesBounded(workspaceId);
    this.workspaceSummariesCache.set(workspaceId, { watermark, docs });
    return { docs, watermark };
  }

  private resolveShareWikilinkKeySet(
    workspaceId: DocumentRecord["workspaceId"],
    doc: DocumentRecord,
    allWorkspaceDocs: readonly DocumentSummary[],
    watermark: string,
  ): PublicWikilinkKeySet {
    const cacheKey = `${workspaceId}:${doc.id}`;
    const cached = this.wikilinkKeyCache.get(cacheKey);
    if (cached && cached.watermark === watermark) return cached.keySet;
    const keySet = buildPublicWikilinkKeySet([doc], allWorkspaceDocs);
    this.wikilinkKeyCache.set(cacheKey, { watermark, keySet });
    return keySet;
  }

  async getPublicShare(
    token: string,
    options?: { readonly basePath?: string | null | undefined },
  ): Promise<PublicSharedDocument> {
    const { shareLink, doc } = await this.loadActivePublicShareDoc(token);
    const basePath = resolvePublicBasePath(options?.basePath);
    const buildPublicAttachmentUrl = (attachmentId: string): string =>
      `${basePath}/api/v1/public/shares/${encodeURIComponent(token)}/attachments/${encodeURIComponent(attachmentId)}`;

    const [{ docs: allWorkspaceDocs, watermark }, degradedMarkdown] = await Promise.all([
      this.loadWorkspaceDocumentSummariesCached(shareLink.workspaceId),
      degradeArtifactBlocksInMarkdown(
        this.kernel.blob,
        shareLink.workspaceId,
        doc.id,
        doc.contentMarkdown,
      ),
    ]);
    const embeddedViews = await this.resolvePublicEmbeddedViews(
      shareLink.workspaceId,
      doc,
      allWorkspaceDocs,
    );
    const wikilinkKeySet = this.resolveShareWikilinkKeySet(
      shareLink.workspaceId,
      doc,
      allWorkspaceDocs,
      watermark,
    );
    const sanitizeShareText = (text: string): string =>
      sanitizePublicWikilinksInText(text, wikilinkKeySet, { preservePublicWikilink: false });

    const nodes =
      doc.kind === DOCUMENT_KINDS.byKey.Outline
        ? (await this.kernel.proseTree.listOutlineNodes(doc.id)).map((n) => {
            const safeNodeContentMd = sanitizeShareText(
              rewritePublicAttachmentUrls(n.contentMarkdown, buildPublicAttachmentUrl),
            );
            const safeNodeNoteMd = sanitizeShareText(
              rewritePublicAttachmentUrls(n.noteMarkdown, buildPublicAttachmentUrl),
            );
            return {
              id: n.id,
              parentNodeId: n.parentNodeId,
              orderKey: n.orderKey,
              contentMarkdown: safeNodeContentMd,
              contentText: stripMarkdownToPlainText(safeNodeContentMd),
              noteMarkdown: safeNodeNoteMd,
              noteText: stripMarkdownToPlainText(safeNodeNoteMd),
              checked: n.checked,
              collapsed: n.collapsed,
              createdAt: n.createdAt,
              updatedAt: n.updatedAt,
            };
          })
        : undefined;

    const safeContentMarkdown = sanitizeShareText(
      rewritePublicAttachmentUrls(degradedMarkdown, buildPublicAttachmentUrl),
    );
    let safeExcerpt = doc.excerpt;
    if (excerptMayLeakPrivateKey(doc.excerpt, wikilinkKeySet)) {
      const { bodyMarkdown } = parseMarkdownWithFrontmatter(safeContentMarkdown);
      safeExcerpt = stripMarkdownToExcerpt(bodyMarkdown);
    }

    return {
      document: {
        id: doc.id,
        kind: doc.kind,
        title: resolveDocumentDisplayTitle(doc),
        slug: doc.slug,
        dailyDate: doc.dailyDate,
        contentMarkdown: safeContentMarkdown,
        excerpt: safeExcerpt,
        tags: doc.tags,
        sourceUrl: doc.sourceUrl ?? undefined,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
      },
      ...(nodes ? { nodes } : {}),
      ...(embeddedViews ? { embeddedViews } : {}),
      shareLink: {
        id: shareLink.id,
        expiresAt: shareLink.expiresAt,
        createdAt: shareLink.createdAt,
      },
    };
  }

  private async resolvePublicEmbeddedViews(
    workspaceId: DocumentRecord["workspaceId"],
    doc: DocumentRecord,
    preloadedWorkspaceDocs?: readonly DocumentSummary[],
  ): Promise<Record<string, ViewQueryResponse> | undefined> {
    const validBlocks = extractValidInkadeViewBlocks(doc.contentMarkdown);
    if (validBlocks.length === 0) return undefined;

    const [activeLinks, schemas, allSpaces, allWorkspaceDocs] = await Promise.all([
      this.kernel.proseTree.listActiveShareLinksByWorkspace(workspaceId),
      this.kernel.object.listPropertySchemas(workspaceId, "document"),
      getAllWorkspaceSpaces(this.kernel, workspaceId),
      preloadedWorkspaceDocs
        ? Promise.resolve(preloadedWorkspaceDocs)
        : this.loadWorkspaceDocumentSummariesCached(workspaceId).then((cached) => cached.docs),
    ]);

    const allowedShareSpaceIds = collectSpaceSubtreeIds(doc.spaceId, allSpaces, {
      excludeArchived: true,
    });

    const tokenByDocId = new Map<DocumentId, string>();
    for (const link of activeLinks) {
      if (!tokenByDocId.has(link.documentId)) {
        tokenByDocId.set(link.documentId, link.token);
      }
    }

    const rawPublicCandidates: DocumentSummary[] = [];
    if (tokenByDocId.size > 0) {
      const seenIds = new Set<DocumentId>();
      for (const candidate of allWorkspaceDocs) {
        if (
          candidate.trashedAt !== null ||
          isSystemInternalDocument(candidate) ||
          !allowedShareSpaceIds.has(candidate.spaceId) ||
          !tokenByDocId.has(candidate.id) ||
          seenIds.has(candidate.id)
        ) {
          continue;
        }
        seenIds.add(candidate.id);
        rawPublicCandidates.push(candidate);
      }
    }

    const embedWikilinkKeySet = buildPublicWikilinkKeySet(rawPublicCandidates, allWorkspaceDocs);
    const publicDocs: DocumentSummary[] = await Promise.all(
      rawPublicCandidates.map(async (candidate) => {
        let safeExcerpt = candidate.excerpt;
        if (excerptMayLeakPrivateKey(candidate.excerpt, embedWikilinkKeySet)) {
          const fullDoc = await this.kernel.proseTree.getDocumentById(workspaceId, candidate.id);
          if (fullDoc && fullDoc.trashedAt === null && !isSystemInternalDocument(fullDoc)) {
            const degraded = await degradeArtifactBlocksInMarkdown(
              this.kernel.blob,
              workspaceId,
              fullDoc.id,
              fullDoc.contentMarkdown,
            );
            const { bodyMarkdown } = parseMarkdownWithFrontmatter(degraded);
            const sanitizedMd = sanitizePublicWikilinksInText(bodyMarkdown, embedWikilinkKeySet, {
              preservePublicWikilink: false,
            });
            safeExcerpt = stripMarkdownToExcerpt(sanitizedMd);
          } else {
            safeExcerpt = "";
          }
        }
        return {
          ...candidate,
          triage: null,
          title: resolveDocumentDisplayTitle(candidate),
          excerpt: safeExcerpt,
          properties: sanitizePublicDocumentProperties(candidate.properties),
        };
      }),
    );

    const schemaBySpaceId = indexSpaceSchemaFields(schemas);

    return evaluateEmbeddedInkadeViews({
      blocks: validBlocks,
      docs: publicDocs,
      resolveSchemaFields: (spec) =>
        mergeSpacePropertySchemaFields(
          schemaBySpaceId,
          spec.spaceId
            ? allowedShareSpaceIds.has(spec.spaceId)
              ? [spec.spaceId]
              : []
            : allowedShareSpaceIds,
        ),
      postProcessSnapshot: (evaluated) => {
        const docsWithShareToken: ViewQueryDocumentItem[] = evaluated.documents.map((item) => ({
          ...item,
          publicShareToken: tokenByDocId.get(item.id) ?? null,
        }));
        return {
          ...evaluated,
          documents: docsWithShareToken,
        };
      },
    });
  }
}
