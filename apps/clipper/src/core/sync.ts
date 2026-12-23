import {
  formatMarkdownBlockquote,
  inferClipImageFilename,
  type ExtractedArticle,
} from "@inkade/clipper-core/utils";
import { ignoreExpectedError, sha256Hex, ADE_THREAD_STATUSES, COMMENT_ANCHOR_KINDS, COMMENT_AUTHOR_TYPES, COMMENT_COLORS, COMMENT_STATUSES, CONTENT_TRUST_TIERS, CORE_ENTITY_TYPES, ENTITY_LINK_REANCHOR_STATUSES } from "@inkade/core/pure";
import type {
  AdeKind,
  AdeThreadBinding,
  CommentColor,
  DocumentId,
  DocumentRecord,
  EntityCommentId,
  EntityCommentRecord,
  OutlineNode,
  OutlineNodeId,
  SpaceId,
} from "@inkade/core";
import type { FetchLike, InkadeClient } from "@inkade/sdk";
import { syncClipPage } from "./clip-sync.ts";
import { isSafeProxyFetchTarget } from "./proxy-fetch-guard.ts";
import { readResponseBytesCapped } from "./response-body-cap.ts";
import {
  appendClipToDailySafely,
  lookupClipState,
  resolveTargetSpaceId,
} from "./connection.ts";
import {
  buildDeterministicAttachmentDownloadUrl,
  createClipperAttachmentId,
  createClipperCommentId,
  createClipperDocumentId,
  hasSyncPushSupport,
  pushSingleSyncMutation,
  resolveDocumentFromSyncResult,
} from "./sync-protocol.ts";

export interface SyncHighlightInput {
  readonly url: string;
  readonly title?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly extracted?: ExtractedArticle | undefined;
  readonly existingDocumentId?: DocumentId | undefined;
  readonly mirrorImages?: boolean | undefined;
  readonly saveHtmlSnapshot?: boolean | undefined;
  readonly compressWebp?: boolean | undefined;
  readonly anchor: {
    readonly quote: string;
    readonly prefixContext?: string | undefined;
    readonly suffixContext?: string | undefined;
  };
  readonly color?: CommentColor | undefined;
  readonly bodyMarkdown?: string | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly commentId?: EntityCommentId | undefined;
  readonly mutationId?: string | undefined;
  readonly clientId?: string | undefined;
  readonly clientSeq?: number | undefined;
  readonly useSyncPush?: boolean | undefined;
}

export interface SyncHighlightResult {
  readonly document: DocumentRecord;
  readonly comment: EntityCommentRecord;
  readonly createdClip: boolean;
}

export interface DispatchClipToAdeInput {
  readonly url: string;
  readonly title?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly extracted?: ExtractedArticle | undefined;
  readonly existingDocumentId?: DocumentId | undefined;
  readonly adeKind: AdeKind;
  readonly prompt: string;
  readonly selectionAnchor?:
    | {
        readonly quote: string;
        readonly prefixContext?: string | undefined;
        readonly suffixContext?: string | undefined;
      }
    | undefined;
  readonly appendToDaily?: boolean | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly dailyNodeId?: OutlineNodeId | undefined;
}

export interface DispatchClipToAdeResult {
  readonly document: DocumentRecord;
  readonly binding: AdeThreadBinding;
  readonly comment?: EntityCommentRecord | undefined;
  readonly dailyNode?: OutlineNode | undefined;
}

/**
 * Syncs a W3C-anchored page highlight to Inkade, automatically creating the parent clip
 * document via `/api/v1/clips/lookup` deduplication and deterministic IDs if not clipped yet.
 */
export async function syncHighlightToInkade(
  client: InkadeClient,
  input: SyncHighlightInput,
): Promise<SyncHighlightResult> {
  let targetDoc: DocumentRecord | null = null;
  let createdClip = false;

  if (input.existingDocumentId) {
    targetDoc = await client.documents.get(input.existingDocumentId);
  } else {
    const existing = await lookupClipState(client, input.url);
    targetDoc = existing.document;
  }

  if (!targetDoc) {
    if (input.extracted) {
      const clipped = await syncClipPage(client, {
        extracted: input.extracted,
        spaceId: input.spaceId,
        title: input.title,
        tags: input.tags,
        mode: "client-dom",
        mirrorImages: input.mirrorImages ?? false,
        saveHtmlSnapshot: input.saveHtmlSnapshot ?? false,
        compressWebp: input.compressWebp,
        entityId: input.documentId,
      });
      targetDoc = clipped.document;
    } else {
      const spaceId = await resolveTargetSpaceId(client, input.spaceId);
      const fallbackTitle = input.title?.trim() || input.url;
      const docInput = {
        spaceId,
        kind: "clip" as const,
        title: fallbackTitle,
        contentMarkdown: formatMarkdownBlockquote(input.anchor.quote),
        tags: [...(input.tags ?? [])],
        sourceUrl: input.url,
        sourceMeta: {
          extractor: "extension-highlight",
        },
        pinned: false,
      };
      if (hasSyncPushSupport(client)) {
        const docId = input.documentId ?? createClipperDocumentId();
        const pushed = await pushSingleSyncMutation(client, {
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: docInput,
          },
          metaForRetry: { entityId: docId, documentId: docId },
        });
        targetDoc = await resolveDocumentFromSyncResult(client, pushed.result, docId);
      } else {
        targetDoc = await client.documents.create(docInput);
      }
    }
    createdClip = true;
  }

  const commentInput = {
    targetType: "document" as const,
    targetId: targetDoc.id,
    anchorKind: "text_quote" as const,
    anchor: {
      quote: input.anchor.quote,
      prefixContext: input.anchor.prefixContext ?? "",
      suffixContext: input.anchor.suffixContext ?? "",
    },
    color: input.color ?? ("amber" as const),
    bodyMarkdown: input.bodyMarkdown ?? "",
  };

  if (input.useSyncPush && hasSyncPushSupport(client)) {
    const commentId = input.commentId ?? createClipperCommentId();
    const pushed = await pushSingleSyncMutation(client, {
      mutationId: input.mutationId,
      clientId: input.clientId,
      clientSeq: input.clientSeq,
      op: {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: commentId,
        targetType: CORE_ENTITY_TYPES.byKey.Document,
        targetId: targetDoc.id,
        spaceId: targetDoc.spaceId,
        input: commentInput,
      },
      metaForRetry: { entityId: commentId, documentId: targetDoc.id },
    });
    const entity = pushed.result.entity as EntityCommentRecord | undefined;
    const nowIso = new Date().toISOString();
    const comment: EntityCommentRecord = entity ?? {
      id: commentId,
      workspaceId: targetDoc.workspaceId,
      spaceId: targetDoc.spaceId,
      targetType: CORE_ENTITY_TYPES.byKey.Document,
      targetId: targetDoc.id,
      parentId: null,
      anchorKind: COMMENT_ANCHOR_KINDS.byKey.TextQuote,
      color: commentInput.color,
      anchor: { ...commentInput.anchor, anchorStatus: ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored },
      bodyMarkdown: commentInput.bodyMarkdown,
      status: COMMENT_STATUSES.byKey.Open,
      trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
      authorType: COMMENT_AUTHOR_TYPES.byKey.Human,
      authorId: null,
      authorName: "",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    };
    return {
      document: targetDoc,
      comment,
      createdClip,
    };
  }

  const comment = await client.comments.create(commentInput);

  return {
    document: targetDoc,
    comment,
    createdClip,
  };
}


/** 15 MiB ceiling shared with `prepareClipImages` so one right-click cannot OOM the worker. */
const MAX_SAVED_IMAGE_BYTES = 15 * 1024 * 1024;

interface FetchedSavedImage {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly mimeType: string;
  readonly filename: string;
  readonly attachmentId: ReturnType<typeof createClipperAttachmentId>;
  readonly downloadUrl: string;
}

/**
 * Decodes a `data:image/*;base64,` URL under the byte cap. SVG is refused: it is active content
 * a page could use to plant script into the attachment. Returns `null` for anything else.
 */
export function decodeInlineDataImage(
  raw: string,
  maxBytes: number,
): { readonly bytes: Uint8Array; readonly mimeType: string } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([a-z0-9+/=\s]+)$/i.exec(raw.trim());
  if (!match) return null;
  const mimeType = match[1]!.toLowerCase();
  if (mimeType === "image/svg+xml" || typeof atob !== "function") return null;
  let binary: string;
  try {
    binary = atob(match[2]!.replace(/\s+/g, ""));
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
  if (binary.length === 0 || binary.length > maxBytes) return null;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, mimeType };
}

/**
 * Saves a single right-clicked image directly as an attachment-backed Clip document using
 * deterministic `doc_<ulid>` + `att_<ulid>` IDs and document-first -> attachment-second ordering.
 */
export async function saveImageClipToInkade(
  client: InkadeClient,
  input: {
    readonly imageUrl: string;
    readonly pageUrl: string;
    readonly pageTitle?: string | undefined;
    readonly spaceId?: SpaceId | undefined;
    readonly tags?: readonly string[] | undefined;
    readonly fetchFn?: FetchLike | typeof fetch | undefined;
  },
): Promise<{ readonly document: DocumentRecord; readonly uploaded: boolean }> {
  const spaceId = await resolveTargetSpaceId(client, input.spaceId);
  const domain = (() => {
    try {
      return new URL(input.pageUrl).hostname;
    } catch (err) {
      ignoreExpectedError(err, "parse_invalid");
      return "image";
    }
  })();

  const title = input.pageTitle?.trim()
    ? `${input.pageTitle.trim()} — Image`
    : `Image from ${domain}`;

  const fetchImpl =
    input.fetchFn ?? ((u: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(u, init));

  let fetchedImage: FetchedSavedImage | null = null;

  const buildFetchedImage = (bytes: Uint8Array, mimeType: string): FetchedSavedImage | null => {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_SAVED_IMAGE_BYTES) return null;
    const attachmentId = createClipperAttachmentId();
    return {
      bytes,
      sha256: sha256Hex(bytes),
      mimeType,
      filename: inferClipImageFilename(input.imageUrl, mimeType, 0),
      attachmentId,
      downloadUrl: buildDeterministicAttachmentDownloadUrl(attachmentId),
    };
  };

  try {
    // `info.srcUrl` is fully page-controlled. Inline `data:image/*` payloads are decoded here with
    // the same size cap instead of being fetched; everything else must pass the loopback/private
    // SSRF guard before the service worker issues any request.
    const inlineImage = decodeInlineDataImage(input.imageUrl, MAX_SAVED_IMAGE_BYTES);
    if (inlineImage) {
      fetchedImage = buildFetchedImage(inlineImage.bytes, inlineImage.mimeType);
    } else if (isSafeProxyFetchTarget(input.imageUrl)) {
      const res = await fetchImpl(input.imageUrl, { method: "GET" });
      if (res.ok) {
        const mimeType = res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
        if (mimeType.startsWith("image/")) {
          // Streams with a hard 15 MiB cap: a hostile/endless response is cancelled instead of
          // being buffered whole and then SHA-256'd by the worker.
          const bytes = await readResponseBytesCapped(res.body, MAX_SAVED_IMAGE_BYTES);
          if (bytes) fetchedImage = buildFetchedImage(bytes, mimeType);
        }
      }
    }
  } catch (err) {
    // Keep original image URL when mirror fetch fails; clip content is saved first.
    ignoreExpectedError(err, "network_offline");
  }

  const imageMarkdownUrl = fetchedImage ? fetchedImage.downloadUrl : input.imageUrl;
  const docId = createClipperDocumentId();
  const docInput = {
    spaceId,
    kind: "clip" as const,
    title,
    contentMarkdown: `![Saved image](${imageMarkdownUrl})\n\nSource: [${input.pageUrl}](${input.pageUrl})`,
    tags: [...(input.tags ?? [])],
    sourceUrl: input.pageUrl,
    sourceMeta: {
      domain,
      extractor: "extension-image",
      imageUrl: input.imageUrl,
    },
    pinned: false,
  };

  let doc: DocumentRecord;
  if (hasSyncPushSupport(client)) {
    const pushed = await pushSingleSyncMutation(client, {
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: {
          ...docInput,
          ...(fetchedImage ? { referencedAttachmentIds: [fetchedImage.attachmentId] } : {}),
        },
      },
      metaForRetry: { entityId: docId, documentId: docId },
    });
    doc = await resolveDocumentFromSyncResult(client, pushed.result, docId);
  } else {
    doc = await client.documents.create(docInput);
  }

  if (fetchedImage) {
    try {
      await client.attachments.upload({
        id: fetchedImage.attachmentId,
        sha256: fetchedImage.sha256,
        documentId: doc.id,
        filename: fetchedImage.filename,
        mimeType: fetchedImage.mimeType,
        data: fetchedImage.bytes,
      });
      return { document: doc, uploaded: true };
    } catch {
      /* Half-state uploading 404 semantics keep doc valid; report uploaded=false */
    }
  }

  return { document: doc, uploaded: false };
}

/**
 * Clips only the user's selected passage (Markdown) without saving the rest of the page.
 */
export async function syncSelectionClipToInkade(
  client: InkadeClient,
  input: {
    readonly url: string;
    readonly title: string;
    readonly selectionMarkdown: string;
    readonly spaceId?: SpaceId | undefined;
    readonly tags?: readonly string[] | undefined;
    readonly useSyncPush?: boolean | undefined;
  },
): Promise<DocumentRecord> {
  const spaceId = await resolveTargetSpaceId(client, input.spaceId);
  const body = `${input.selectionMarkdown.trim()}\n\n---\nSource: [${input.url}](${input.url})`;
  const docInput = {
    spaceId,
    kind: "clip" as const,
    title: input.title.trim() || input.url,
    contentMarkdown: body,
    tags: [...(input.tags ?? [])],
    sourceUrl: input.url,
    sourceMeta: {
      extractor: "extension-selection",
    },
    pinned: false,
  };
  if (input.useSyncPush && hasSyncPushSupport(client)) {
    const docId = createClipperDocumentId();
    const pushed = await pushSingleSyncMutation(client, {
      op: {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: docInput,
      },
      metaForRetry: { entityId: docId, documentId: docId },
    });
    return resolveDocumentFromSyncResult(client, pushed.result, docId);
  }
  return client.documents.create(docInput);
}

let pendingThreadCounter = 0;

function createPendingThreadId(): string {
  const unique =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : (++pendingThreadCounter).toString(36);
  return `thr_pending_${Date.now().toString(36)}_${unique}`;
}

/**
 * Creates an Inkade clip (if needed), optional highlight, optional Daily node,
 * and a queued `AdeThreadBinding` so BB / Paseo / Cindy can claim and execute it immediately.
 */
export async function dispatchClipToAde(
  client: InkadeClient,
  input: DispatchClipToAdeInput,
): Promise<DispatchClipToAdeResult> {
  let doc: DocumentRecord | null = null;
  if (input.existingDocumentId) {
    doc = await client.documents.get(input.existingDocumentId);
  } else {
    const lookup = await lookupClipState(client, input.url);
    doc = lookup.document;
  }

  if (!doc) {
    if (input.extracted) {
      const clipped = await syncClipPage(client, {
        extracted: input.extracted,
        spaceId: input.spaceId,
        title: input.title,
        tags: input.tags,
        mode: "client-dom",
        mirrorImages: false,
        saveHtmlSnapshot: false,
        entityId: input.documentId,
      });
      doc = clipped.document;
    } else {
      const spaceId = await resolveTargetSpaceId(client, input.spaceId);
      const quoteBlock = input.selectionAnchor?.quote
        ? `\n\n${formatMarkdownBlockquote(input.selectionAnchor.quote)}`
        : "";
      const docInput = {
        spaceId,
        kind: "clip" as const,
        title: input.title?.trim() || input.url,
        contentMarkdown: `Source: [${input.url}](${input.url})${quoteBlock}`,
        tags: [...(input.tags ?? [])],
        sourceUrl: input.url,
        sourceMeta: { extractor: "extension-ade-dispatch" },
        pinned: false,
      };
      if (hasSyncPushSupport(client)) {
        const docId = input.documentId ?? createClipperDocumentId();
        const pushed = await pushSingleSyncMutation(client, {
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: docInput,
          },
          metaForRetry: { entityId: docId, documentId: docId },
        });
        doc = await resolveDocumentFromSyncResult(client, pushed.result, docId);
      } else {
        doc = await client.documents.create(docInput);
      }
    }
  }

  let comment: EntityCommentRecord | undefined;
  if (input.selectionAnchor?.quote.trim()) {
    comment = await client.comments.create({
      targetType: CORE_ENTITY_TYPES.byKey.Document,
      targetId: doc.id,
      anchorKind: COMMENT_ANCHOR_KINDS.byKey.TextQuote,
      anchor: {
        quote: input.selectionAnchor.quote.trim(),
        prefixContext: input.selectionAnchor.prefixContext ?? "",
        suffixContext: input.selectionAnchor.suffixContext ?? "",
      },
      color: COMMENT_COLORS.byKey.Sky,
      bodyMarkdown: input.prompt.trim(),
    });
  }

  const dailyNode = input.appendToDaily
    ? await appendClipToDailySafely(client, {
        title: doc.title,
        url: input.url,
        customMarkdown: `[[${doc.title}]] — ${input.prompt.trim()}`,
        nodeId: input.dailyNodeId,
      })
    : undefined;

  const anchor =
    input.selectionAnchor?.quote.trim() || dailyNode?.id
      ? {
          ...(input.selectionAnchor?.quote.trim()
            ? { quote: input.selectionAnchor.quote.trim() }
            : {}),
          ...(dailyNode?.id ? { nodeId: dailyNode.id } : {}),
        }
      : undefined;

  const binding = await client.threadBindings.upsert({
    target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
    ...(anchor ? { anchor } : {}),
    adeKind: input.adeKind,
    externalThreadId: createPendingThreadId(),
    title: input.prompt.trim().slice(0, 280) || doc.title,
    status: ADE_THREAD_STATUSES.byKey.Queued,
    lastSummary: input.prompt.trim(),
  });

  return {
    document: doc,
    binding,
    ...(comment ? { comment } : {}),
    ...(dailyNode ? { dailyNode } : {}),
  };
}
