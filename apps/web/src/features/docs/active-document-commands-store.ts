import type { DocumentId, DocumentKind, SpaceId } from "@inkade/core";
import { create } from "zustand";

export type ActiveDocumentCommandSurface = "page" | "peek";

export interface ActiveDocumentCommandCapabilities {
  readonly kind: DocumentKind;
  readonly isReadOnly: boolean;
  readonly editing: boolean;
  readonly supportsDirectMarkdown: boolean;
  readonly shareViewerContext: boolean;
  readonly syncBacklinks: boolean;
  readonly pinned: boolean;
  readonly spaceId: SpaceId;
  readonly title: string;
}

export interface ActiveDocumentCommandCallbacks {
  readonly onToggleViewerContext: () => void;
  readonly onToggleReadingLock: () => void;
  readonly onToggleSyncBacklinks: () => void;
  readonly onFind: () => void;
  readonly onExportContextPack: () => void;
}

export interface ActiveDocumentCommandEntry {
  readonly surface: ActiveDocumentCommandSurface;
  readonly documentId: DocumentId;
  readonly capabilities: ActiveDocumentCommandCapabilities;
  readonly callbacks: ActiveDocumentCommandCallbacks;
}

interface ActiveDocumentCommandsState {
  readonly entries: ReadonlyMap<symbol, ActiveDocumentCommandEntry>;
  readonly register: (token: symbol, entry: ActiveDocumentCommandEntry) => void;
  readonly unregister: (token: symbol) => void;
}

export const useActiveDocumentCommandsStore = create<ActiveDocumentCommandsState>()((set) => ({
  entries: new Map<symbol, ActiveDocumentCommandEntry>(),
  register: (token, entry) =>
    set((state) => {
      const next = new Map(state.entries);
      next.set(token, entry);
      return { entries: next };
    }),
  unregister: (token) =>
    set((state) => {
      if (!state.entries.has(token)) return state;
      const next = new Map(state.entries);
      next.delete(token);
      return { entries: next };
    }),
}));

/**
 * Resolves the active command target deterministically: SidePeek takes priority over the
 * underlying full-page document, and removing the peek token falls back immediately to page.
 */
export function selectActiveDocumentCommandEntry(
  entries: ReadonlyMap<symbol, ActiveDocumentCommandEntry>,
): ActiveDocumentCommandEntry | null {
  let latestPage: ActiveDocumentCommandEntry | null = null;
  let latestPeek: ActiveDocumentCommandEntry | null = null;
  for (const entry of entries.values()) {
    if (entry.surface === "peek") {
      latestPeek = entry;
    } else {
      latestPage = entry;
    }
  }
  return latestPeek ?? latestPage;
}

export function useActiveDocumentCommandEntry(): ActiveDocumentCommandEntry | null {
  return useActiveDocumentCommandsStore((state) => selectActiveDocumentCommandEntry(state.entries));
}
