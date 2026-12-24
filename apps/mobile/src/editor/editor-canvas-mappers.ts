import {
  COMMENT_ANCHOR_KINDS,
  DOCUMENT_KINDS,
  extractExcerpt,
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type DocumentRecord,
  type DocumentSummary,
  type EntityCommentRecord,
  type OutlineNode,
} from "@inkade/core";
import {
  MOBILE_CANVAS_MODES,
  type MobileCanvasCommentSummary,
  type MobileCanvasMode,
  type MobileCanvasOutlineNodeSummary,
  type MobileCanvasThemePayload,
  type MobileCanvasThreadBindingSummary,
  type MobileHostToCanvasMessage,
} from "@inkade/core/pure";
import type { DocumentSyncStatus } from "@inkade/client-runtime";
import type { SyncEnginePhase } from "@inkade/sync-engine";
import { MOBILE_NATIVE_I18N_KEYS } from "../components/native/i18n-keys.ts";
import type { MobileHeaderSyncStatus } from "../components/native/MobileHeader.tsx";

export const READER_CHROME_HIDE_SCROLL_Y = 48 as const;
export const QUICK_VIEW_HIDE_SCROLL_Y = 24 as const;
export const QUICK_VIEW_SHOW_SCROLL_Y = 16 as const;
export const META_STRIP_HIDE_SCROLL_Y = 36 as const;
export const META_STRIP_SHOW_SCROLL_Y = 12 as const;

export type DocumentSyncLabelKey =
  | typeof MOBILE_NATIVE_I18N_KEYS.common.conflicts
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.saving
  | typeof MOBILE_NATIVE_I18N_KEYS.common.offline
  | typeof MOBILE_NATIVE_I18N_KEYS.common.syncing
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.saved;

function mapBindingsToCanvasSummaries(
  bindings: readonly AdeThreadBinding[] | undefined,
): MobileCanvasThreadBindingSummary[] {
  return (bindings ?? []).map((binding) => ({
    id: binding.id,
    title: binding.title,
    adeKind: binding.adeKind,
    status: binding.status,
    deepLink: binding.deepLink,
    lastSummary: binding.lastSummary,
  }));
}

function mapCommentsToCanvasSummaries(
  comments: readonly EntityCommentRecord[] | undefined,
): MobileCanvasCommentSummary[] {
  return (comments ?? [])
    .filter(
      (comment) =>
        comment.deletedAt === null &&
        comment.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote &&
        (comment.anchor?.quote ?? "").trim().length > 0,
    )
    .map((comment) => ({
      id: comment.id,
      anchorKind: comment.anchorKind,
      quote: comment.anchor?.quote ?? "",
      color: comment.color,
      bodyMarkdown: comment.bodyMarkdown,
      status: comment.status,
    }));
}

function mapOutlineNodesToCanvasSummaries(
  nodes: readonly OutlineNode[] | undefined,
): MobileCanvasOutlineNodeSummary[] | undefined {
  if (!nodes) return undefined;
  return nodes.map((node) => ({
    id: node.id,
    documentId: node.documentId,
    parentNodeId: node.parentNodeId,
    orderKey: node.orderKey,
    contentMarkdown: node.contentMarkdown,
    contentText: node.contentText,
    ...(node.noteMarkdown !== undefined ? { noteMarkdown: node.noteMarkdown } : {}),
    checked: node.checked,
    collapsed: node.collapsed,
    authorType: node.authorType,
    sourceBindingId: node.sourceBindingId,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    deletedAt: node.deletedAt,
  }));
}

export function toMobileCanvasInitMessage(input: {
  readonly document: DocumentRecord;
  readonly theme: MobileCanvasThemePayload;
  readonly mode: MobileCanvasMode;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly comments?: readonly EntityCommentRecord[] | undefined;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
}): Extract<MobileHostToCanvasMessage, { readonly kind: "init" }> {
  const mappedOutlineNodes =
    input.document.kind === DOCUMENT_KINDS.byKey.Outline
      ? mapOutlineNodesToCanvasSummaries(input.outlineNodes)
      : undefined;
  return {
    kind: "init",
    documentId: input.document.id,
    title: input.document.title,
    documentKind: input.document.kind,
    markdown: input.document.contentMarkdown,
    version: Math.max(1, input.document.version),
    sourceUrl: input.document.sourceUrl ?? null,
    theme: input.theme,
    mode: input.mode,
    bindings: mapBindingsToCanvasSummaries(input.bindings),
    comments: mapCommentsToCanvasSummaries(input.comments),
    ...(mappedOutlineNodes !== undefined ? { outlineNodes: mappedOutlineNodes } : {}),
  };
}

export function toMobileCanvasDocumentUpdateMessage(input: {
  readonly document: DocumentRecord;
  readonly mode?: MobileCanvasMode | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly comments?: readonly EntityCommentRecord[] | undefined;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
}): Extract<MobileHostToCanvasMessage, { readonly kind: "document_update" }> {
  const mappedOutlineNodes =
    input.document.kind === DOCUMENT_KINDS.byKey.Outline
      ? mapOutlineNodesToCanvasSummaries(input.outlineNodes)
      : undefined;
  return {
    kind: "document_update",
    documentId: input.document.id,
    title: input.document.title,
    documentKind: input.document.kind,
    markdown: input.document.contentMarkdown,
    version: Math.max(1, input.document.version),
    sourceUrl: input.document.sourceUrl ?? null,
    ...(input.mode !== undefined ? { mode: input.mode } : {}),
    bindings: mapBindingsToCanvasSummaries(input.bindings),
    comments: mapCommentsToCanvasSummaries(input.comments),
    ...(mappedOutlineNodes !== undefined ? { outlineNodes: mappedOutlineNodes } : {}),
  };
}

/**
 * Resolves a wikilink target string against local workspace documents by exact ID, slug,
 * or case-insensitive display title (zero dependency on `@inkade/editor`).
 */
export function findMobileWorkspaceDocByTarget<
  T extends Pick<DocumentSummary, "id" | "slug" | "title"> & {
    readonly excerpt?: string | null | undefined;
  },
>(workspaceDocs: readonly T[], targetOrId: string): T | undefined {
  const cleanTarget = targetOrId.split("#", 1)[0]?.split("|", 1)[0]?.trim() ?? "";
  const normalized = cleanTarget.toLowerCase();
  if (!normalized) return undefined;

  return workspaceDocs.find((doc) => {
    const rawTitle = doc.title.trim().toLowerCase();
    const displayTitle = resolveDocumentDisplayTitle(doc, "").trim().toLowerCase();
    return (
      doc.id.toLowerCase() === normalized ||
      doc.slug.toLowerCase() === normalized ||
      (rawTitle.length > 0 && rawTitle === normalized) ||
      (displayTitle.length > 0 && displayTitle === normalized)
    );
  });
}

export function shouldHideReaderChrome(
  direction: "up" | "down",
  scrollY: number,
  mode: MobileCanvasMode,
): boolean {
  if (mode !== MOBILE_CANVAS_MODES.byKey.Read) return false;
  return direction === "down" && scrollY > READER_CHROME_HIDE_SCROLL_Y;
}

export function resolveQuickViewVisibleForScroll(
  currentlyVisible: boolean,
  scrollY: number,
  mode: MobileCanvasMode,
): boolean {
  if (mode !== MOBILE_CANVAS_MODES.byKey.Read) return false;
  if (scrollY > QUICK_VIEW_HIDE_SCROLL_Y) return false;
  if (scrollY <= QUICK_VIEW_SHOW_SCROLL_Y) return true;
  return currentlyVisible;
}

/**
 * Hysteresis band for the Read Mode metadata pill: hide only past `36`, restore only at `<= 12`.
 * Inside `12 < scrollY <= 36` the previous visibility wins, so a scroll resting near a single
 * threshold can never flicker the strip on and off.
 */
export function resolveMetaStripVisibleForScroll(
  currentlyVisible: boolean,
  scrollY: number,
  mode: MobileCanvasMode,
): boolean {
  if (mode !== MOBILE_CANVAS_MODES.byKey.Read) return false;
  if (scrollY > META_STRIP_HIDE_SCROLL_Y) return false;
  if (scrollY <= META_STRIP_SHOW_SCROLL_Y) return true;
  return currentlyVisible;
}

export function resolveDocumentHeaderSyncStatus(input: {
  readonly isDirty: boolean;
  readonly isSaving: boolean;
  readonly isOnline: boolean;
  readonly documentSyncStatus?: DocumentSyncStatus | null | undefined;
  readonly syncPhase?: SyncEnginePhase | null | undefined;
  readonly conflictCount?: number | undefined;
  readonly pendingCount?: number | undefined;
}): {
  readonly status: MobileHeaderSyncStatus;
  readonly labelKey: DocumentSyncLabelKey;
} {
  if (input.documentSyncStatus !== undefined && input.documentSyncStatus !== null) {
    if (input.documentSyncStatus === "conflict" || input.documentSyncStatus === "partial_failed") {
      return { status: "conflicts", labelKey: MOBILE_NATIVE_I18N_KEYS.common.conflicts };
    }
    if (input.isDirty || input.isSaving) {
      return { status: "syncing", labelKey: MOBILE_NATIVE_I18N_KEYS.doc.saving };
    }
    if (input.documentSyncStatus === "local_only") {
      return { status: "offline", labelKey: MOBILE_NATIVE_I18N_KEYS.common.offline };
    }
    if (input.documentSyncStatus === "pending_sync") {
      return { status: "syncing", labelKey: MOBILE_NATIVE_I18N_KEYS.common.syncing };
    }
    if (!input.isOnline || input.syncPhase === "offline") {
      return { status: "offline", labelKey: MOBILE_NATIVE_I18N_KEYS.common.offline };
    }
    return { status: "synced", labelKey: MOBILE_NATIVE_I18N_KEYS.doc.saved };
  }
  if ((input.conflictCount ?? 0) > 0) {
    return { status: "conflicts", labelKey: MOBILE_NATIVE_I18N_KEYS.common.conflicts };
  }
  if (input.isDirty || input.isSaving) {
    return { status: "syncing", labelKey: MOBILE_NATIVE_I18N_KEYS.doc.saving };
  }
  if (!input.isOnline || input.syncPhase === "offline") {
    return { status: "offline", labelKey: MOBILE_NATIVE_I18N_KEYS.common.offline };
  }
  if (
    input.syncPhase === "syncing" ||
    input.syncPhase === "bootstrapping" ||
    (input.pendingCount ?? 0) > 0
  ) {
    return { status: "syncing", labelKey: MOBILE_NATIVE_I18N_KEYS.common.syncing };
  }
  return { status: "synced", labelKey: MOBILE_NATIVE_I18N_KEYS.doc.saved };
}

/**
 * Extracts a concise quick-view summary from document metadata (`properties.summary`,
 * `sourceMeta.summary`, or a meaningful non-duplicate excerpt) for the collapsible Read Mode card.
 */
export function extractDocumentQuickSummary(doc: DocumentRecord): string | null {
  const propSummary =
    doc.properties && typeof doc.properties.summary === "string"
      ? doc.properties.summary.trim()
      : "";
  if (propSummary.length > 0) {
    return propSummary;
  }

  const sourceSummary =
    doc.sourceMeta && typeof doc.sourceMeta.summary === "string"
      ? doc.sourceMeta.summary.trim()
      : "";
  if (sourceSummary.length > 0) {
    return sourceSummary;
  }

  const fallbackExcerpt = (doc.excerpt || extractExcerpt(doc.contentMarkdown)).trim();
  if (fallbackExcerpt.length < 24) {
    return null;
  }
  const normalizedTitle = doc.title.trim().toLowerCase();
  if (normalizedTitle && fallbackExcerpt.toLowerCase() === normalizedTitle) {
    return null;
  }
  return fallbackExcerpt;
}
