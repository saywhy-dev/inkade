import { randomBytes } from "node:crypto";
import {
  DOCUMENT_KINDS,
  evaluateScopeAccess,
  InkadeError,
  isSystemInternalDocument,
  resolveDocumentDisplayTitle,
  type AttachmentId,
  type AttachmentRecord,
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
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  degradeArtifactBlocksInMarkdown,
  evaluateEmbeddedInkadeViews,
  extractValidInkadeViewBlocks,
  indexSpaceSchemaFields,
  mergeSpacePropertySchemaFields,
  rewritePublicAttachmentUrls,
  sanitizePublicDocumentProperties,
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
import { assertActivePublicAttachmentBinding } from "./public-attachment-binding.ts";
import { resolvePublicBasePath } from "./public-site/types.ts";

export class ShareService {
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
        { entityType: "document", spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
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
    ) => Promise<{ readonly attachment: AttachmentRecord; readonly blobPath: string }>,
  ): Promise<{ readonly attachment: AttachmentRecord; readonly blobPath: string }> {
    const { shareLink, doc } = await this.loadActivePublicShareDoc(token);
    await assertActivePublicAttachmentBinding(
      this.kernel,
      shareLink.workspaceId,
      doc.id,
      attachmentId,
    );
    return resolveBlob(shareLink.workspaceId, attachmentId);
  }

  async getPublicShare(
    token: string,
    options?: { readonly basePath?: string | null | undefined },
  ): Promise<PublicSharedDocument> {
    const { shareLink, doc } = await this.loadActivePublicShareDoc(token);
    const basePath = resolvePublicBasePath(options?.basePath);
    const buildPublicAttachmentUrl = (attachmentId: string): string =>
      `${basePath}/api/v1/public/shares/${encodeURIComponent(token)}/attachments/${encodeURIComponent(attachmentId)}`;

    const nodes =
      doc.kind === DOCUMENT_KINDS.byKey.Outline
        ? (await this.kernel.proseTree.listOutlineNodes(doc.id)).map((n) => ({
            id: n.id,
            parentNodeId: n.parentNodeId,
            orderKey: n.orderKey,
            contentMarkdown: rewritePublicAttachmentUrls(n.contentMarkdown, buildPublicAttachmentUrl),
            contentText: n.contentText,
            noteMarkdown:
              n.noteMarkdown !== undefined
                ? rewritePublicAttachmentUrls(n.noteMarkdown, buildPublicAttachmentUrl)
                : undefined,
            noteText: n.noteText,
            checked: n.checked,
            collapsed: n.collapsed,
            createdAt: n.createdAt,
            updatedAt: n.updatedAt,
          }))
        : undefined;

    const [embeddedViews, degradedMarkdown] = await Promise.all([
      this.resolvePublicEmbeddedViews(shareLink.workspaceId, doc),
      degradeArtifactBlocksInMarkdown(
        this.kernel.blob,
        shareLink.workspaceId,
        doc.id,
        doc.contentMarkdown,
      ),
    ]);
    const safeContentMarkdown = rewritePublicAttachmentUrls(
      degradedMarkdown,
      buildPublicAttachmentUrl,
    );

    return {
      document: {
        id: doc.id,
        kind: doc.kind,
        title: resolveDocumentDisplayTitle(doc),
        slug: doc.slug,
        dailyDate: doc.dailyDate,
        contentMarkdown: safeContentMarkdown,
        excerpt: doc.excerpt,
        tags: doc.tags,
        sourceUrl: doc.sourceUrl,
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
  ): Promise<Record<string, ViewQueryResponse> | undefined> {
    const validBlocks = extractValidInkadeViewBlocks(doc.contentMarkdown);
    if (validBlocks.length === 0) return undefined;

    const [activeLinks, schemas, allSpaces] = await Promise.all([
      this.kernel.proseTree.listActiveShareLinksByWorkspace(workspaceId),
      this.kernel.object.listPropertySchemas(workspaceId, "document"),
      getAllWorkspaceSpaces(this.kernel, workspaceId),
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

    const publicDocs: DocumentSummary[] = [];
    if (tokenByDocId.size > 0) {
      const matchedDocIds = new Set<DocumentId>();
      for await (const batch of iterateDocumentSummaryBatches(this.kernel.proseTree, workspaceId, {
        spaceIds: [...allowedShareSpaceIds],
        includeTrashed: false,
        includeSystem: false,
      })) {
        for (const candidate of batch) {
          if (
            candidate.trashedAt !== null ||
            isSystemInternalDocument(candidate) ||
            !allowedShareSpaceIds.has(candidate.spaceId) ||
            !tokenByDocId.has(candidate.id)
          ) {
            continue;
          }
          matchedDocIds.add(candidate.id);
          const { triage: _omitTriage, ...candidateWithoutTriage } = candidate;
          publicDocs.push({
            ...candidateWithoutTriage,
            title: resolveDocumentDisplayTitle(candidate),
            properties: sanitizePublicDocumentProperties(candidate.properties),
          });
        }
        if (matchedDocIds.size >= tokenByDocId.size) {
          break;
        }
      }
    }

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
