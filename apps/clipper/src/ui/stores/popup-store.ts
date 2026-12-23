import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import type { ExtractedArticle, ExtractedHighlightAnchor } from "@inkade/clipper-core/utils";
import type { ClipLookupResult, ClipperTemplate, CommentColor, Space, SpaceId } from "@inkade/core";
import type { TagSuggestionItem } from "@inkade/ui/composites";
import { create } from "zustand";
import type { ClipExtractionMode } from "../../shared/storage/types.ts";
import type { WebExtTab } from "../../shared/webext.ts";
import type { ClipperUiStatus } from "../shared/clipper-ui-helpers.ts";
import { COMMENT_COLORS } from "@inkade/core/pure";

export type PopupConnectionState =
  | { readonly status: "idle" }
  | { readonly status: "connecting" }
  | { readonly status: "connected" }
  | { readonly status: "error"; readonly error: string };

export type PopupExtractionState =
  | { readonly status: "idle" | "extracting" | "restricted" | "failed" }
  | { readonly status: "ready"; readonly article: ExtractedArticle };

export interface PopupStoreState {
  readonly spaces: readonly Space[];
  readonly tagSuggestions: readonly TagSuggestionItem[];
  readonly connection: PopupConnectionState;

  readonly activeTab: WebExtTab | null;
  readonly extraction: PopupExtractionState;
  readonly selection: ExtractedHighlightAnchor | null;
  readonly selectionMarkdown: string;
  readonly existingLookup: ClipLookupResult | null;
  readonly missingHostPermission: boolean;

  readonly activeMode: "clip" | "highlight";
  readonly activeContentTab: "note" | "preview" | "edit";
  readonly showAdvanced: boolean;

  readonly title: string;
  readonly spaceId: SpaceId | "";
  readonly tagsList: string[];
  readonly personalNote: string;
  readonly bodyOverride: string;
  readonly bodyEditedManually: boolean;
  readonly clipMode: ClipExtractionMode;
  readonly mirrorImages: boolean;
  readonly saveSnapshot: boolean;
  readonly appendToDaily: boolean;

  readonly highlightColor: CommentColor;
  readonly highlightNote: string;

  readonly templates: readonly ClipperTemplate[];
  readonly selectedTemplateId: string;
  readonly autoMatchedTemplateId: string;
  readonly aiEnriching: boolean;
  readonly aiSummaryText: string;
  readonly flushingOffline: boolean;
  readonly submittingClip: boolean;
  readonly submittingHighlight: boolean;
  readonly status: ClipperUiStatus | null;

  setField: <K extends keyof PopupStoreFields>(key: K, value: PopupStoreFields[K]) => void;
  patch: (partial: Partial<PopupStoreFields>) => void;
}

type PopupStoreFields = Omit<PopupStoreState, "setField" | "patch">;

export const usePopupStore = create<PopupStoreState>((set) => ({
  spaces: [],
  tagSuggestions: [],
  connection: { status: "idle" },

  activeTab: null,
  extraction: { status: "extracting" },
  selection: null,
  selectionMarkdown: "",
  existingLookup: null,
  missingHostPermission: false,

  activeMode: "clip",
  activeContentTab: "note",
  showAdvanced: false,

  title: "",
  spaceId: "",
  tagsList: [],
  personalNote: "",
  bodyOverride: "",
  bodyEditedManually: false,
  clipMode: "client-dom",
  mirrorImages: true,
  saveSnapshot: true,
  appendToDaily: false,

  highlightColor: COMMENT_COLORS.byKey.Amber,
  highlightNote: "",

  templates: BUILTIN_CLIPPER_TEMPLATES,
  selectedTemplateId: "",
  autoMatchedTemplateId: "",
  aiEnriching: false,
  aiSummaryText: "",
  flushingOffline: false,
  submittingClip: false,
  submittingHighlight: false,
  status: null,

  setField: (key, value) => set({ [key]: value } as Partial<PopupStoreState>),
  patch: (partial) => set(partial as Partial<PopupStoreState>),
}));
