import { normalizeClipUrl, type CommentColor, type SpaceId } from "@inkade/core/clipper-lite";
import {
  CLIPPER_UNCONFIGURED_SCOPE_KEY,
  resolveClipperConnectionScopeKey,
} from "../../shared/storage/scope.ts";

export interface SidePanelContextIdentity {
  readonly key: string;
  readonly scopeKey: string;
  readonly tabId: number | null;
  readonly url: string;
  readonly normalizedUrl: string;
}

export interface SidePanelCaptureDraft {
  readonly titleDraft: string;
  readonly titleEdited: boolean;
  readonly tagsDraft: string[];
  readonly tagsEdited: boolean;
  readonly spaceId: SpaceId | "";
  readonly spaceEdited: boolean;
  readonly appendToDaily: boolean;
  readonly appendEdited: boolean;
  readonly selectionHighlightNote: string;
  readonly selectionHighlightColor: CommentColor;
  readonly noteDrafts: Readonly<Record<string, string>>;
  readonly dirtyNoteIds: readonly string[];
  readonly updatedAt: number;
}

export function resolveSidePanelScopeKey(serverUrl: string, token: string): string {
  return resolveClipperConnectionScopeKey(serverUrl, token) ?? CLIPPER_UNCONFIGURED_SCOPE_KEY;
}

export function normalizeSidePanelUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  return normalizeClipUrl(trimmed) || trimmed;
}

export function buildSidePanelContextIdentity(input: {
  readonly scopeKey: string;
  readonly tabId: number | null;
  readonly url: string;
}): SidePanelContextIdentity {
  const normalizedUrl = normalizeSidePanelUrl(input.url);
  const tabSegment = input.tabId === null ? "none" : String(input.tabId);
  return {
    key: `${input.scopeKey}::tab:${tabSegment}::url:${normalizedUrl}`,
    scopeKey: input.scopeKey,
    tabId: input.tabId,
    url: input.url,
    normalizedUrl,
  };
}

export function hasEditedCaptureDraft(draft: SidePanelCaptureDraft | undefined): boolean {
  if (!draft) return false;
  return (
    draft.titleEdited ||
    draft.tagsEdited ||
    draft.spaceEdited ||
    draft.appendEdited ||
    draft.selectionHighlightNote.trim().length > 0 ||
    draft.dirtyNoteIds.length > 0
  );
}

export interface SidePanelDraftStore {
  get(key: string): SidePanelCaptureDraft | undefined;
  set(key: string, draft: SidePanelCaptureDraft): void;
  patch(key: string, partial: Partial<Omit<SidePanelCaptureDraft, "updatedAt">>): void;
  delete(key: string): void;
  clear(): void;
}

export function createSidePanelDraftStore(maxEntries = 30): SidePanelDraftStore {
  const entries = new Map<string, SidePanelCaptureDraft>();

  const prune = () => {
    if (entries.size <= maxEntries) return;
    const ordered = [...entries.entries()].sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    entries.clear();
    for (const [k, v] of ordered.slice(0, maxEntries)) {
      entries.set(k, v);
    }
  };

  return {
    get: (key) => entries.get(key),
    set: (key, draft) => {
      if (!key) return;
      entries.set(key, draft);
      prune();
    },
    patch: (key, partial) => {
      if (!key) return;
      const prev = entries.get(key);
      if (!prev) return;
      entries.set(key, {
        ...prev,
        ...partial,
        updatedAt: Date.now(),
      });
      prune();
    },
    delete: (key) => {
      entries.delete(key);
    },
    clear: () => {
      entries.clear();
    },
  };
}

export function createEmptyCaptureDraft(defaults: {
  readonly spaceId: SpaceId | "";
  readonly appendToDaily: boolean;
  readonly highlightColor: CommentColor;
}): SidePanelCaptureDraft {
  return {
    titleDraft: "",
    titleEdited: false,
    tagsDraft: [],
    tagsEdited: false,
    spaceId: defaults.spaceId,
    spaceEdited: false,
    appendToDaily: defaults.appendToDaily,
    appendEdited: false,
    selectionHighlightNote: "",
    selectionHighlightColor: defaults.highlightColor,
    noteDrafts: {},
    dirtyNoteIds: [],
    updatedAt: Date.now(),
  };
}
