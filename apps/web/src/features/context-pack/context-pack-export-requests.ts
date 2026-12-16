import type { DocumentId, EntityCommentId, SavedView, Space } from "@inkade/core";
import type { ContextPackExportRequest } from "../shell/workspace-shell-types.ts";
import type { ContextPackTranslateFn } from "./export-format.ts";

/** Mirrors `renderAdhocContextPackInputSchema` caps so a request never gets rejected for size. */
export const CONTEXT_PACK_EXPORT_MAX_REFS = 100;

export interface LibraryContextPackScope {
  readonly t: ContextPackTranslateFn;
  readonly activeSavedView?: SavedView | null | undefined;
  readonly activeSpace?: Space | null | undefined;
  readonly tagFilter?: string | null | undefined;
  readonly selectedDocIds?: readonly DocumentId[] | undefined;
  /** Documents currently rendered by the Library list (filtered + loaded pages, in order). */
  readonly loadedDocIds: readonly DocumentId[];
  readonly hasNextPage: boolean;
}

function truncationNote(
  t: ContextPackTranslateFn,
  requested: number,
): string | undefined {
  if (requested <= CONTEXT_PACK_EXPORT_MAX_REFS) return undefined;
  return t("connect.packExportTooManyDocs", { count: CONTEXT_PACK_EXPORT_MAX_REFS });
}

function resolveLibraryScopeTitle(scope: LibraryContextPackScope): string {
  if (scope.activeSavedView) return scope.activeSavedView.name;
  if (scope.activeSpace) return scope.activeSpace.name;
  if (scope.tagFilter) return `#${scope.tagFilter}`;
  return scope.t("connect.packExportAllScopeLabel");
}

/**
 * Builds an export request that never widens what the user is looking at: an explicit selection
 * wins, then the loaded (already filtered) rows. Only an empty list falls back to a server-side
 * space/tag scope, and pagination/overflow is always disclosed through an honest note.
 */
export function buildLibraryContextPackExportRequest(
  scope: LibraryContextPackScope,
): ContextPackExportRequest {
  const { t } = scope;
  const selected = scope.selectedDocIds ?? [];
  if (selected.length > 0) {
    const documentIds = selected.slice(0, CONTEXT_PACK_EXPORT_MAX_REFS).map(String);
    const note = truncationNote(t, selected.length);
    return {
      source: "library_selection",
      title: t("connect.packExportSelectionLabel", { count: selected.length }),
      input: { documentIds },
      ...(note ? { note } : {}),
    };
  }

  const title = resolveLibraryScopeTitle(scope);
  const loaded = scope.loadedDocIds.slice(0, CONTEXT_PACK_EXPORT_MAX_REFS).map(String);
  if (loaded.length > 0) {
    const truncated = scope.hasNextPage || scope.loadedDocIds.length > loaded.length;
    return {
      source: "library_view",
      title,
      input: { documentIds: loaded },
      ...(truncated
        ? { note: t("connect.packExportLoadedOnlyNote", { count: loaded.length }) }
        : {}),
    };
  }

  const savedFilter = scope.activeSavedView?.filter;
  const spaceId = scope.activeSpace?.id ?? savedFilter?.spaceId;
  const tag = scope.tagFilter ?? savedFilter?.tag;
  return {
    source: "library_view",
    title,
    input: {
      ...(spaceId ? { spaceIds: [spaceId] } : {}),
      ...(tag ? { tags: [tag] } : {}),
    },
  };
}

/** Highlights export: the explicit selection when present, otherwise the whole filtered feed. */
export function buildHighlightsContextPackExportRequest({
  t,
  commentIds,
  selectedCommentIds,
}: {
  readonly t: ContextPackTranslateFn;
  readonly commentIds: readonly EntityCommentId[];
  readonly selectedCommentIds: ReadonlySet<EntityCommentId>;
}): ContextPackExportRequest {
  const selected = commentIds.filter((id) => selectedCommentIds.has(id));
  const scopeIds = selected.length > 0 ? selected : commentIds;
  const capped = scopeIds.slice(0, CONTEXT_PACK_EXPORT_MAX_REFS);
  const note = truncationNote(t, scopeIds.length);
  return {
    source: "highlights",
    title:
      selected.length > 0
        ? t("connect.packExportHighlightsLabel", { count: selected.length })
        : t("connect.packExportHighlightFilterLabel", { count: scopeIds.length }),
    input: {
      entityRefs: capped.map((entityId) => ({ entityType: "entity_comment" as const, entityId })),
    },
    ...(note ? { note } : {}),
  };
}

/** Single-document export from the document header menu. */
export function buildDocumentContextPackExportRequest({
  t,
  documentId,
  documentTitle,
}: {
  readonly t: ContextPackTranslateFn;
  readonly documentId: DocumentId;
  readonly documentTitle: string;
}): ContextPackExportRequest {
  return {
    source: "document",
    title: documentTitle.trim() || t("common.untitled"),
    input: { documentIds: [documentId] },
  };
}

/** Workspace-wide export launched from the command palette or the Connect AI page. */
export function buildWorkspaceContextPackExportRequest({
  t,
  source,
}: {
  readonly t: ContextPackTranslateFn;
  readonly source: "command_palette" | "connect_ai";
}): ContextPackExportRequest {
  return {
    source,
    title: t("connect.packExportAllScopeLabel"),
    input: {},
  };
}
