import type {
  CommentColor,
  CommentStatusFilter,
  DocumentId,
  DocumentKind,
  DocumentSummary,
  LibraryViewMode,
  SavedViewId,
  SortDirection,
  SpaceId,
} from "@inkade/core";
import type { DocumentSortField } from "../shell/typed-properties.ts";

export const LIBRARY_PAGE_SIZE = 100;

export interface LibraryDisplayOptions {
  readonly showExcerpt: boolean;
  readonly showTags: boolean;
  readonly showAdeBadge: boolean;
  readonly showProperties: boolean;
  readonly showEmptyDailies: boolean;
  readonly showSplitPreview?: boolean | undefined;
  readonly density: "compact" | "comfortable";
}

export interface LibraryHighlightsSummary {
  readonly total: number;
  readonly loadedCount: number;
  readonly hasFilters: boolean;
  readonly onResetFilters: () => void;
  readonly onExportContextPack: () => void;
}

export interface LibraryViewUrlState {
  readonly view?: LibraryViewMode | undefined;
  readonly boardGroup?: string | undefined;
  readonly sort?: DocumentSortField | undefined;
  readonly dir?: SortDirection | undefined;
  readonly kind?: "all" | DocumentKind | undefined;
  readonly q?: string | undefined;
  readonly doc?: DocumentId | undefined;
  readonly tag?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly filter?: string | undefined;
  readonly viewId?: SavedViewId | undefined;
  readonly surface?: "documents" | "highlights" | undefined;
  readonly hlStatus?: CommentStatusFilter | undefined;
  readonly hlColor?: CommentColor | undefined;
}

export interface DocumentListViewProps {
  readonly spaceId?: SpaceId | undefined;
  readonly embeddedInSpaceHub?: boolean | undefined;
  readonly initialSpaceId?: SpaceId | undefined;
  readonly initialTag?: string | undefined;
  readonly initialKind?: DocumentKind | undefined;
  readonly initialPinnedOnly?: boolean | undefined;
  readonly initialUnreadOnly?: boolean | undefined;
  readonly activeViewId?: SavedViewId | undefined;
  readonly readonly?: boolean | undefined;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly onSelectDocument?: ((doc: DocumentSummary) => void) | undefined;
}
