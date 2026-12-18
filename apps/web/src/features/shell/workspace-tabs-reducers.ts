import type { DocumentId, DocumentKind } from "@inkade/core";
import { t } from "@inkade/i18n";

export const MAX_CLOSED_TABS = 20;

export type WorkspaceTabRouteKind =
  | "daily"
  | "tasks"
  | "projects"
  | "inbox"
  | "doc"
  | "doc-new"
  | "library"
  | "graph"
  | "settings"
  | "other";

export interface WorkspaceTabItem {
  readonly id: string;
  readonly path: string;
  readonly title: string;
  readonly routeKind: WorkspaceTabRouteKind;
  readonly docId?: DocumentId | undefined;
  readonly kind?: DocumentKind | undefined;
}

export type WorkspaceTabInput = Omit<WorkspaceTabItem, "id">;
export type SplitPaneMode = "doc" | "daily";

export interface WorkspaceTabsSlice {
  readonly tabs: readonly WorkspaceTabItem[];
  readonly activeTabId: string | null;
  readonly closedTabs: readonly WorkspaceTabItem[];
}

let tabCounter = 0;

function createTabId(): string {
  tabCounter += 1;
  return `tab_${Date.now().toString(36)}_${tabCounter.toString(36)}`;
}

export function stripTransientOverlayParams(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return trimmed;
  const qIndex = trimmed.indexOf("?");
  const hIndex = trimmed.indexOf("#");
  if (qIndex < 0 || (hIndex >= 0 && qIndex > hIndex)) {
    return trimmed;
  }
  const basePath = trimmed.slice(0, qIndex);
  const queryEnd = hIndex >= 0 ? hIndex : trimmed.length;
  const rawQuery = trimmed.slice(qIndex + 1, queryEnd);
  const hash = hIndex >= 0 ? trimmed.slice(hIndex) : "";
  const params = new URLSearchParams(rawQuery);
  if (!params.has("peek")) {
    return trimmed;
  }
  params.delete("peek");
  const nextQuery = params.toString();
  return nextQuery ? `${basePath}?${nextQuery}${hash}` : `${basePath}${hash}`;
}

export function matchWorkspaceTab(
  tabs: readonly WorkspaceTabItem[],
  input: Pick<WorkspaceTabInput, "path" | "routeKind" | "docId">,
): number {
  const normalizedPath = stripTransientOverlayParams(input.path);
  const basePath = normalizedPath.split("?")[0] ?? normalizedPath;
  return tabs.findIndex(
    (tab) =>
      stripTransientOverlayParams(tab.path) === normalizedPath ||
      (input.routeKind === "doc" && input.docId !== undefined && tab.docId === input.docId) ||
      (input.routeKind !== "doc" &&
        input.routeKind !== "doc-new" &&
        input.routeKind !== "other" &&
        (tab.path.split("?")[0] ?? tab.path) === basePath),
  );
}

export function shouldShowWorkspaceTabStrip(
  enableWorkspaceTabs: boolean,
  tabCount: number,
): boolean {
  return enableWorkspaceTabs && tabCount > 1;
}

export function reduceSyncRouteToActiveTab(
  state: WorkspaceTabsSlice,
  input: WorkspaceTabInput,
  options?: { readonly historyTraversal?: boolean | undefined },
): Partial<WorkspaceTabsSlice> | null {
  const normalizedInput: WorkspaceTabInput = {
    ...input,
    path: stripTransientOverlayParams(input.path),
  };
  const existingIndex = matchWorkspaceTab(state.tabs, normalizedInput);
  if (existingIndex >= 0) {
    const existing = state.tabs[existingIndex];
    if (!existing) return null;
    const nextTitle =
      normalizedInput.title.trim().length > 0 ? normalizedInput.title : existing.title;
    const nextTab: WorkspaceTabItem = {
      ...existing,
      path: normalizedInput.path,
      title: nextTitle,
      routeKind: normalizedInput.routeKind,
      docId: normalizedInput.docId ?? existing.docId,
      kind: normalizedInput.kind ?? existing.kind,
    };
    const unchanged =
      state.activeTabId === existing.id &&
      nextTab.path === existing.path &&
      nextTab.title === existing.title &&
      nextTab.routeKind === existing.routeKind &&
      nextTab.docId === existing.docId &&
      nextTab.kind === existing.kind;
    if (unchanged) return null;
    const nextTabs = [...state.tabs];
    nextTabs[existingIndex] = nextTab;
    return { tabs: nextTabs, activeTabId: existing.id };
  }

  if (options?.historyTraversal && state.tabs.length > 0) {
    const activeIndex = state.tabs.findIndex((tab) => tab.id === state.activeTabId);
    if (activeIndex < 0) return null;
    const current = state.tabs[activeIndex];
    if (!current) return null;
    const nextTabs = [...state.tabs];
    nextTabs[activeIndex] = { id: current.id, ...normalizedInput };
    return { tabs: nextTabs };
  }

  if (state.tabs.length === 0 || !state.activeTabId) {
    const firstTab: WorkspaceTabItem = { id: createTabId(), ...normalizedInput };
    return { tabs: [firstTab], activeTabId: firstTab.id };
  }

  const activeIndex = state.tabs.findIndex((tab) => tab.id === state.activeTabId);
  if (activeIndex < 0) {
    const created: WorkspaceTabItem = { id: createTabId(), ...normalizedInput };
    return { tabs: [...state.tabs, created], activeTabId: created.id };
  }

  const current = state.tabs[activeIndex];
  if (!current) return null;
  const nextTabs = [...state.tabs];
  nextTabs[activeIndex] = { id: current.id, ...normalizedInput };
  return { tabs: nextTabs };
}

export function reduceOpenTab(
  state: WorkspaceTabsSlice,
  input: WorkspaceTabInput,
  options?: { readonly inNewTab?: boolean | undefined },
): { readonly tab: WorkspaceTabItem; readonly patch: Partial<WorkspaceTabsSlice> } {
  const normalizedInput: WorkspaceTabInput = {
    ...input,
    path: stripTransientOverlayParams(input.path),
  };
  const matchedIndex = matchWorkspaceTab(state.tabs, normalizedInput);
  const existing = matchedIndex >= 0 ? state.tabs[matchedIndex] : undefined;
  if (existing && !options?.inNewTab) {
    const updated: WorkspaceTabItem = {
      ...existing,
      path: normalizedInput.path,
      title:
        normalizedInput.title.trim().length > 0 ? normalizedInput.title : existing.title,
      routeKind: normalizedInput.routeKind,
      docId: normalizedInput.docId ?? existing.docId,
      kind: normalizedInput.kind ?? existing.kind,
    };
    return {
      tab: updated,
      patch: {
        tabs: state.tabs.map((tab) => (tab.id === existing.id ? updated : tab)),
        activeTabId: existing.id,
      },
    };
  }
  if (existing && options?.inNewTab) {
    return { tab: existing, patch: { activeTabId: existing.id } };
  }
  const created: WorkspaceTabItem = { id: createTabId(), ...normalizedInput };
  return {
    tab: created,
    patch: { tabs: [...state.tabs, created], activeTabId: created.id },
  };
}

export function reduceCloseTab(
  state: WorkspaceTabsSlice,
  tabId?: string,
): { readonly active: WorkspaceTabItem; readonly patch: WorkspaceTabsSlice } | null {
  const targetId = tabId ?? state.activeTabId;
  if (!targetId) return null;
  const idx = state.tabs.findIndex((tab) => tab.id === targetId);
  if (idx < 0) return null;

  const removed = state.tabs[idx];
  if (!removed) return null;
  const remaining = state.tabs.filter((tab) => tab.id !== targetId);
  const nextClosed = [removed, ...state.closedTabs].slice(0, MAX_CLOSED_TABS);

  if (remaining.length === 0) {
    const fallback: WorkspaceTabItem = {
      id: createTabId(),
      path: "/daily",
      title: t("tabs.daily"),
      routeKind: "daily",
    };
    return {
      active: fallback,
      patch: { tabs: [fallback], activeTabId: fallback.id, closedTabs: nextClosed },
    };
  }

  const firstRemaining = remaining[0];
  if (!firstRemaining) return null;
  const wasActive = state.activeTabId === targetId;
  const nextActive = wasActive
    ? (remaining[Math.min(idx, remaining.length - 1)] ?? firstRemaining)
    : (remaining.find((tab) => tab.id === state.activeTabId) ?? firstRemaining);
  return {
    active: nextActive,
    patch: { tabs: remaining, activeTabId: nextActive.id, closedTabs: nextClosed },
  };
}

export function reduceReopenLastClosedTab(
  state: WorkspaceTabsSlice,
): { readonly tab: WorkspaceTabItem; readonly patch: Partial<WorkspaceTabsSlice> } | null {
  if (state.closedTabs.length === 0) return null;
  const [top, ...rest] = state.closedTabs;
  if (!top) return null;

  const cleanPath = stripTransientOverlayParams(top.path);
  const existing = state.tabs.find(
    (tab) => stripTransientOverlayParams(tab.path) === cleanPath,
  );
  if (existing) {
    return { tab: existing, patch: { activeTabId: existing.id, closedTabs: rest } };
  }
  const restored: WorkspaceTabItem = { ...top, path: cleanPath, id: createTabId() };
  return {
    tab: restored,
    patch: { tabs: [...state.tabs, restored], activeTabId: restored.id, closedTabs: rest },
  };
}
