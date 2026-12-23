import { type OutlineNodeId } from "@inkade/core";
import { useEffect, useLayoutEffect, useRef } from "react";
import {
  readStorageJson,
  removeStorageKey,
  writeStorageJson,
} from "../../lib/storage.ts";

export interface OptionalHistoryRouter {
  readonly state: {
    readonly location: {
      readonly pathname?: string | undefined;
      readonly state: { readonly __TSR_index?: unknown };
    };
  };
  readonly history: { readonly back: () => void };
}

export interface WorkspaceListScrollSnapshot {
  readonly kind?: "list" | undefined;
  readonly scrollTop: number;
  readonly scrollLeft?: number | undefined;
  readonly anchorId: string | null;
  readonly itemIndex?: number | undefined;
}

export interface RouteListSnapshot {
  readonly kind: "list";
  readonly scrollTop: number;
  readonly scrollLeft?: number | undefined;
  readonly anchorId: string | null;
  readonly itemIndex?: number | undefined;
}

export interface RouteDocSnapshot {
  readonly kind: "doc";
  readonly scrollTop: number;
  readonly headingSlug?: string | undefined;
  readonly focusRootId?: OutlineNodeId | null | undefined;
}

export interface RouteGraphCameraState {
  readonly x: number;
  readonly y: number;
  readonly ratio: number;
  readonly angle?: number | undefined;
}

export interface RouteGraphSnapshot {
  readonly kind: "graph";
  readonly camera?: RouteGraphCameraState | undefined;
  readonly scopeExpanded: boolean;
  readonly layoutVersion: string;
  readonly selectedNodeId?: string | null | undefined;
}

export type RouteContextSnapshot = RouteListSnapshot | RouteDocSnapshot | RouteGraphSnapshot;

export const ROUTE_SNAPSHOT_STORAGE_KEY = "inkade:route-snapshots";
const MAX_ROUTE_SNAPSHOTS = 48;
const EXPLICIT_ANCHOR_WINDOW_MS = 200;

const memoryFallbackSnapshots = new Map<string, RouteContextSnapshot>();
const activeSnapshotCapturers = new Map<
  number,
  { readonly restoreKey: string; readonly capture: () => RouteContextSnapshot | null }
>();
let nextCapturerId = 1;
let lastExplicitListAnchor: {
  readonly key: string;
  readonly anchorId: string;
  readonly recordedAt: number;
} | null = null;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isValidGraphCamera(value: unknown): value is RouteGraphCameraState {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return (
    isFiniteNumber(candidate["x"]) &&
    isFiniteNumber(candidate["y"]) &&
    isFiniteNumber(candidate["ratio"]) &&
    candidate["ratio"] > 0 &&
    (candidate["angle"] === undefined || isFiniteNumber(candidate["angle"]))
  );
}

function isValidRouteSnapshot(value: unknown): value is RouteContextSnapshot {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (candidate["kind"] === "list") {
    return (
      isFiniteNumber(candidate["scrollTop"]) &&
      candidate["scrollTop"] >= 0 &&
      (candidate["scrollLeft"] === undefined ||
        (isFiniteNumber(candidate["scrollLeft"]) && candidate["scrollLeft"] >= 0)) &&
      (candidate["anchorId"] === null || typeof candidate["anchorId"] === "string") &&
      (candidate["itemIndex"] === undefined ||
        (isFiniteNumber(candidate["itemIndex"]) && candidate["itemIndex"] >= 0))
    );
  }
  const snapshotKind = candidate["kind"];
  if (snapshotKind === "doc") {
    return (
      isFiniteNumber(candidate["scrollTop"]) &&
      candidate["scrollTop"] >= 0 &&
      (candidate["headingSlug"] === undefined || typeof candidate["headingSlug"] === "string") &&
      (candidate["focusRootId"] === undefined ||
        candidate["focusRootId"] === null ||
        typeof candidate["focusRootId"] === "string")
    );
  }
  if (snapshotKind === "graph") {
    return (
      (candidate["camera"] === undefined || isValidGraphCamera(candidate["camera"])) &&
      typeof candidate["scopeExpanded"] === "boolean" &&
      typeof candidate["layoutVersion"] === "string" &&
      (candidate["selectedNodeId"] === undefined ||
        candidate["selectedNodeId"] === null ||
        typeof candidate["selectedNodeId"] === "string")
    );
  }
  return false;
}

function getSafeSessionStorage(): Storage | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return window.sessionStorage;
  } catch {
    // intentional-fallback: restricted environments (e.g. opaque origins) throw on sessionStorage access
    return undefined;
  }
}

function readSessionSnapshotMap(): Map<string, RouteContextSnapshot> | null {
  const storage = getSafeSessionStorage();
  if (!storage) return null;
  const parsed = readStorageJson(storage, ROUTE_SNAPSHOT_STORAGE_KEY);
  if (!parsed) return new Map();
  if (!Array.isArray(parsed)) return new Map();
  const map = new Map<string, RouteContextSnapshot>();
  for (const entry of parsed) {
    if (
      Array.isArray(entry) &&
      entry.length === 2 &&
      typeof entry[0] === "string" &&
      isValidRouteSnapshot(entry[1])
    ) {
      map.set(entry[0], entry[1]);
    }
  }
  return map;
}

function trimLruMap(map: Map<string, RouteContextSnapshot>): void {
  while (map.size > MAX_ROUTE_SNAPSHOTS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function touchLruEntry(
  map: Map<string, RouteContextSnapshot>,
  key: string,
  snapshot: RouteContextSnapshot,
): void {
  if (map.has(key)) map.delete(key);
  map.set(key, snapshot);
  trimLruMap(map);
}

function writeSessionSnapshotMap(map: Map<string, RouteContextSnapshot>): boolean {
  const storage = getSafeSessionStorage();
  if (!storage) return false;
  if (map.size === 0) {
    removeStorageKey(storage, ROUTE_SNAPSHOT_STORAGE_KEY);
    return true;
  }
  return writeStorageJson(storage, ROUTE_SNAPSHOT_STORAGE_KEY, Array.from(map.entries()));
}

function normalizeSnapshotForWrite(
  key: string,
  snapshot: RouteContextSnapshot,
  isExplicitAnchor: boolean,
): RouteContextSnapshot {
  if (snapshot.kind !== "list") return snapshot;
  if (snapshot.anchorId) {
    if (isExplicitAnchor) {
      lastExplicitListAnchor = {
        key,
        anchorId: snapshot.anchorId,
        recordedAt: Date.now(),
      };
    }
    return snapshot;
  }
  if (
    lastExplicitListAnchor &&
    lastExplicitListAnchor.key === key &&
    Date.now() - lastExplicitListAnchor.recordedAt <= EXPLICIT_ANCHOR_WINDOW_MS
  ) {
    return {
      ...snapshot,
      anchorId: lastExplicitListAnchor.anchorId,
    };
  }
  return snapshot;
}

/** True when a same-origin in-app navigation history entry exists to pop safely. */
export function hasSameOriginInAppHistory(router: OptionalHistoryRouter | null): boolean {
  if (typeof window === "undefined") return false;
  if (router) {
    const index = router.state.location.state.__TSR_index;
    return typeof index === "number" && index > 0;
  }
  const historyState = window.history.state as { readonly __TSR_index?: unknown } | null;
  if (typeof historyState?.__TSR_index === "number") {
    return historyState.__TSR_index > 0;
  }
  if (window.history.length <= 1 || !document.referrer) return false;
  try {
    return new URL(document.referrer).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** Pops back in router history when reachable from an in-app screen, otherwise calls `fallback`. */
export function navigateBackOrFallback(
  router: OptionalHistoryRouter | null,
  fallback: () => void,
): void {
  if (hasSameOriginInAppHistory(router)) {
    if (router) router.history.back();
    else window.history.back();
    return;
  }
  fallback();
}

export function recordRouteContextSnapshot(
  key: string,
  snapshot: RouteContextSnapshot,
  options?: { readonly explicitAnchor?: boolean | undefined },
): void {
  if (!key) return;
  const normalized = normalizeSnapshotForWrite(
    key,
    snapshot,
    Boolean(options?.explicitAnchor),
  );
  const sessionMap = readSessionSnapshotMap();
  if (sessionMap) {
    touchLruEntry(sessionMap, key, normalized);
    if (writeSessionSnapshotMap(sessionMap)) {
      memoryFallbackSnapshots.delete(key);
      return;
    }
  }
  touchLruEntry(memoryFallbackSnapshots, key, normalized);
}

export function peekRouteContextSnapshot(key: string): RouteContextSnapshot | null {
  if (!key) return null;
  const mem = memoryFallbackSnapshots.get(key);
  if (mem) return mem;
  const sessionMap = readSessionSnapshotMap();
  return sessionMap?.get(key) ?? null;
}

export function consumeRouteContextSnapshot(key: string): RouteContextSnapshot | null {
  if (!key) return null;
  const mem = memoryFallbackSnapshots.get(key);
  if (mem) {
    memoryFallbackSnapshots.delete(key);
  }
  const sessionMap = readSessionSnapshotMap();
  const sessionVal = sessionMap?.get(key) ?? null;
  if (sessionMap && sessionVal) {
    sessionMap.delete(key);
    writeSessionSnapshotMap(sessionMap);
  }
  return mem ?? sessionVal;
}

export function clearRouteContextSnapshots(): void {
  memoryFallbackSnapshots.clear();
  lastExplicitListAnchor = null;
  removeStorageKey(getSafeSessionStorage(), ROUTE_SNAPSHOT_STORAGE_KEY);
}

export function recordWorkspaceListSnapshot(
  key: string,
  snapshot: WorkspaceListScrollSnapshot,
): void {
  recordRouteContextSnapshot(
    key,
    {
      kind: "list",
      scrollTop: Math.max(0, snapshot.scrollTop),
      ...(snapshot.scrollLeft !== undefined ? { scrollLeft: Math.max(0, snapshot.scrollLeft) } : {}),
      anchorId: snapshot.anchorId,
      ...(snapshot.itemIndex !== undefined ? { itemIndex: Math.max(0, snapshot.itemIndex) } : {}),
    },
    { explicitAnchor: Boolean(snapshot.anchorId) },
  );
}

export function clearWorkspaceListSnapshots(): void {
  clearRouteContextSnapshots();
}

function stripOverlaySearchFromQuery(search: string): string {
  if (!search) return "";
  const raw = search.startsWith("?") ? search.slice(1) : search;
  if (!raw) return "";
  const params = new URLSearchParams(raw);
  params.delete("peek");
  const serialized = params.toString();
  return serialized ? `?${serialized}` : "";
}

export function buildRouteRestoreKey(pathname: string, search = ""): string {
  if (!pathname) return "";
  return `${pathname}${stripOverlaySearchFromQuery(search)}`;
}

export function buildCurrentRouteRestoreKey(): string {
  if (typeof window === "undefined") return "";
  return buildRouteRestoreKey(window.location.pathname, window.location.search);
}

/**
 * Registers a passive snapshot capturer for the currently mounted view so leaving via the
 * navigation gateway or router history automatically persists list, document, or graph state.
 */
export function useRegisterRouteSnapshotCapturer(
  restoreKey: string,
  capture: () => RouteContextSnapshot | null,
): void {
  const captureRef = useRef(capture);
  useLayoutEffect(() => {
    captureRef.current = capture;
  }, [capture]);

  useEffect(() => {
    if (!restoreKey) return;
    const id = nextCapturerId++;
    activeSnapshotCapturers.set(id, {
      restoreKey,
      capture: () => captureRef.current(),
    });
    return () => {
      activeSnapshotCapturers.delete(id);
    };
  }, [restoreKey]);
}

/** Invokes active snapshot capturers before leaving the current route. */
export function captureActiveRouteSnapshots(targetKey?: string): void {
  const activeKey = targetKey ?? buildCurrentRouteRestoreKey();
  if (!activeKey) return;
  for (const entry of activeSnapshotCapturers.values()) {
    if (entry.restoreKey !== activeKey) continue;
    try {
      const snapshot = entry.capture();
      if (snapshot) {
        recordRouteContextSnapshot(entry.restoreKey, snapshot);
      }
    } catch (error) {
      if (typeof console !== "undefined") {
        console.warn("[RouteContextSnapshotStore] snapshot capturer failed", error);
      }
    }
  }
}

function resolveFocusableRestoreTarget(
  targetEl: HTMLElement | null | undefined,
): HTMLElement | null {
  if (!targetEl) return null;
  if (targetEl.tabIndex >= 0 || targetEl.hasAttribute("tabindex")) {
    return targetEl;
  }
  return (
    targetEl.querySelector<HTMLElement>("button[data-library-row-doc], button, [tabindex]") ??
    targetEl
  );
}

/**
 * Restores list scroll offset and trigger-row focus after returning from a full-page detail route
 * (or re-mounting a view whose snapshot was recorded before navigating away).
 */
export function useWorkspaceListReturnRestore({
  restoreKey,
  isReady,
  getScrollContainer,
  getItemElement,
  onScrollToItem,
  onScrollToIndex,
}: {
  readonly restoreKey: string;
  readonly isReady: boolean;
  readonly getScrollContainer?: (() => HTMLElement | null) | undefined;
  readonly getItemElement?: ((anchorId: string) => HTMLElement | null) | undefined;
  readonly onScrollToItem?: ((anchorId: string) => void) | undefined;
  readonly onScrollToIndex?: ((index: number) => void) | undefined;
}): void {
  const restoredKeyRef = useRef<string | null>(null);
  const getScrollRef = useRef(getScrollContainer);
  const getItemRef = useRef(getItemElement);
  const scrollToItemRef = useRef(onScrollToItem);
  const scrollToIndexRef = useRef(onScrollToIndex);
  useLayoutEffect(() => {
    getScrollRef.current = getScrollContainer;
    getItemRef.current = getItemElement;
    scrollToItemRef.current = onScrollToItem;
    scrollToIndexRef.current = onScrollToIndex;
  }, [getScrollContainer, getItemElement, onScrollToItem, onScrollToIndex]);

  useEffect(() => {
    if (!isReady || !restoreKey) return;
    if (restoredKeyRef.current === restoreKey) return;
    const saved = peekRouteContextSnapshot(restoreKey);
    if (!saved || saved.kind !== "list") return;

    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      if (cancelled) return;
      const consumed = consumeRouteContextSnapshot(restoreKey);
      if (!consumed || consumed.kind !== "list") return;
      restoredKeyRef.current = restoreKey;

      const container = getScrollRef.current?.();
      if (container) {
        if (consumed.scrollTop > 0) {
          container.scrollTop = consumed.scrollTop;
        }
        if (typeof consumed.scrollLeft === "number" && consumed.scrollLeft > 0) {
          container.scrollLeft = consumed.scrollLeft;
        }
      }
      if (
        typeof consumed.itemIndex === "number" &&
        consumed.itemIndex >= 0 &&
        (!container || consumed.scrollTop === 0)
      ) {
        scrollToIndexRef.current?.(consumed.itemIndex);
      }
      if (consumed.anchorId) {
        if (
          (!container || consumed.scrollTop === 0) &&
          consumed.itemIndex === undefined
        ) {
          scrollToItemRef.current?.(consumed.anchorId);
        }
        const focusTarget = resolveFocusableRestoreTarget(getItemRef.current?.(consumed.anchorId));
        focusTarget?.focus({ preventScroll: Boolean(container && consumed.scrollTop > 0) });
      }
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [isReady, restoreKey]);
}
