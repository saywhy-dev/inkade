import type {
  AdeThreadBinding,
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  EntityCommentId,
  EntityCommentRecord,
  OutlineNodeId,
  Space,
} from "@inkade/core";
import type { WebDocViewMode } from "../shell/navigation.ts";
import type { NewDocDraftSeed } from "../shell/new-doc-draft.ts";

export interface DocumentDetailViewProps {
  readonly documentId?: DocumentId | undefined;
  readonly isDraftRoute?: boolean | undefined;
  readonly draftSeed?: NewDocDraftSeed | undefined;
  readonly editorSessionKey?: string | undefined;
  readonly onDraftMaterialized?: ((draftKey: string, doc: DocumentRecord) => void) | undefined;
  readonly mode?: WebDocViewMode | undefined;
  readonly initialReviewDiff?: boolean | undefined;
  readonly onConsumeReviewDiff?: (() => void) | undefined;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly focusHeading?: string | undefined;
  readonly focusCommentId?: EntityCommentId | undefined;
  readonly focusPage?: number | undefined;
  readonly focusAnnotationId?: string | undefined;
  readonly readonly?: boolean | undefined;
  readonly hideHeaderActions?: boolean | undefined;
  readonly embeddedInList?: boolean | undefined;
  readonly suppressEmbeddedDailyHeader?: boolean | undefined;
  readonly listPaneHidden?: boolean | undefined;
  readonly overlayOwnerId?: string | undefined;
  readonly onToggleListPane?: (() => void) | undefined;
  readonly onBackToList?: (() => void) | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly workspaceDocs?: readonly DocumentSummary[] | undefined;
  /**
   * Visible-document allowlist for the embedded relations block. Library / SpaceHub split previews
   * pass the currently filtered docs so related notes can never leak a document that the list
   * itself excludes (cross-space or filtered-out). Full-page document views leave it undefined.
   */
  readonly relatedScopeDocumentIds?: ReadonlySet<DocumentId> | undefined;
}

export type SplitMode = "closed" | "doc" | "daily";

export const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];
export const EMPTY_COMMENTS: readonly EntityCommentRecord[] = [];
export const EMPTY_SPACES: readonly Space[] = [];
export const EMPTY_DOCS: readonly DocumentSummary[] = [];
