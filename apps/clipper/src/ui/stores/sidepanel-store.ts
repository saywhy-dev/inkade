import type { ExtractedArticle, ExtractedHighlightAnchor } from "@inkade/clipper-core/utils";
import {
  DEFAULT_HOST_KIND,
  type AdeKind,
  type ClipLookupResult,
  type CommentColor,
  type DocumentId,
  type EntityCommentId,
  type EntityCommentRecord,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { TagSuggestionItem } from "@inkade/ui/composites";
import { create } from "zustand";
import type { WebExtTab } from "../../shared/webext.ts";
import type { ClipperUiStatus } from "../shared/clipper-ui-helpers.ts";
import { COMMENT_COLORS } from "@inkade/core/pure";

export type SidePanelSectionTab = "capture" | "related" | "ade";
export type RelatedScope = "title" | "selection" | "clips";
export type SidePanelConnectionStatus = "idle" | "connecting" | "connected" | "error";

export interface RelatedHitItem {
  readonly documentId: DocumentId;
  readonly title: string;
  readonly snippet: string;
  readonly matchSource?: string | undefined;
  readonly slug?: string | undefined;
  readonly sourceUrl?: string | undefined;
}

export type NoteSaveState = "dirty" | "saving" | "saved";

export interface SidePanelStoreState {
  readonly spaces: readonly Space[];
  readonly spaceId: SpaceId | "";
  readonly tagSuggestions: readonly TagSuggestionItem[];
  readonly matchedTemplateName: string;
  readonly connectionStatus: SidePanelConnectionStatus;
  readonly connectionError: string;

  readonly activeTab: WebExtTab | null;
  readonly extracted: ExtractedArticle | null;
  readonly selection: ExtractedHighlightAnchor | null;
  readonly lookup: ClipLookupResult | null;

  readonly clipTitleDraft: string;
  readonly clipTagsDraft: string[];
  readonly savingMeta: boolean;
  readonly selectionHighlightColor: CommentColor;
  readonly selectionHighlightNote: string;

  readonly sectionTab: SidePanelSectionTab;
  readonly flushingOffline: boolean;
  readonly refreshing: boolean;
  readonly clipping: boolean;
  readonly appendToDaily: boolean;
  readonly creatingHighlight: boolean;

  readonly noteDrafts: Readonly<Record<string, string>>;
  readonly noteSaveStates: Readonly<Record<string, NoteSaveState>>;
  readonly driftedHighlightIds: readonly string[];
  readonly busyHlId: EntityCommentId | null;
  readonly pendingDeleteHl: EntityCommentRecord | null;

  readonly relatedQuery: string;
  readonly relatedQueryEdited: boolean;
  readonly relatedScope: RelatedScope;
  readonly relatedHits: readonly RelatedHitItem[];
  readonly relatedLoading: boolean;
  readonly relatedError: string;
  readonly relatedFallbackHint: string;

  readonly adeKind: AdeKind;
  readonly adePrompt: string;
  readonly adeUndoPreviousPrompt: string | null;
  readonly adeIncludeSelection: boolean;
  readonly adeAppendDaily: boolean;
  readonly adeSubmitting: boolean;

  readonly status: ClipperUiStatus | null;

  setField: <K extends keyof SidePanelStoreFields>(key: K, value: SidePanelStoreFields[K]) => void;
  patch: (partial: Partial<SidePanelStoreFields>) => void;
}

type SidePanelStoreFields = Omit<SidePanelStoreState, "setField" | "patch">;

export const useSidePanelStore = create<SidePanelStoreState>((set) => ({
  spaces: [],
  spaceId: "",
  tagSuggestions: [],
  matchedTemplateName: "",
  connectionStatus: "idle",
  connectionError: "",

  activeTab: null,
  extracted: null,
  selection: null,
  lookup: null,

  clipTitleDraft: "",
  clipTagsDraft: [],
  savingMeta: false,
  selectionHighlightColor: COMMENT_COLORS.byKey.Amber,
  selectionHighlightNote: "",

  sectionTab: "capture",
  flushingOffline: false,
  refreshing: false,
  clipping: false,
  appendToDaily: false,
  creatingHighlight: false,

  noteDrafts: {},
  noteSaveStates: {},
  driftedHighlightIds: [],
  busyHlId: null,
  pendingDeleteHl: null,

  relatedQuery: "",
  relatedQueryEdited: false,
  relatedScope: "title",
  relatedHits: [],
  relatedLoading: false,
  relatedError: "",
  relatedFallbackHint: "",

  adeKind: DEFAULT_HOST_KIND,
  adePrompt: "",
  adeUndoPreviousPrompt: null,
  adeIncludeSelection: true,
  adeAppendDaily: false,
  adeSubmitting: false,

  status: null,

  setField: (key, value) => set({ [key]: value } as Partial<SidePanelStoreState>),
  patch: (partial) => set(partial as Partial<SidePanelStoreState>),
}));
