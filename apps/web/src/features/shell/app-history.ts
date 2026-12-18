import { t } from "@inkade/i18n";
import { useSyncExternalStore } from "react";
import { resolveWorkspaceBreadcrumbRule } from "./workspace-commands.ts";
import {
  buildRouteRestoreKey,
  captureActiveRouteSnapshots,
  hasSameOriginInAppHistory,
  navigateBackOrFallback,
  type OptionalHistoryRouter,
} from "./useWorkspaceListReturnRestore.ts";

const MAX_LABEL_CACHE_SIZE = 50;

export type AppHistoryActionType = "PUSH" | "REPLACE" | "BACK" | "FORWARD" | "GO";

export interface AppHistorySnapshot {
  readonly currentIndex: number;
  readonly maxIndex: number;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly backLabel: string | null;
  readonly forwardLabel: string | null;
  readonly settingsReturnTarget: string | null;
  readonly isHistoryTraversal: boolean;
}

export interface HistoryLocationLike {
  readonly href?: string | undefined;
  readonly pathname?: string | undefined;
  readonly searchStr?: string | undefined;
  readonly search?: string | Readonly<Record<string, unknown>> | undefined;
  readonly state?: {
    readonly __TSR_index?: unknown;
    readonly __TSR_key?: unknown;
    readonly key?: unknown;
  } | undefined;
}

export interface AppHistoryRouter extends OptionalHistoryRouter {
  readonly state: {
    readonly location: {
      readonly pathname?: string | undefined;
      readonly searchStr?: string | undefined;
      readonly href?: string | undefined;
      readonly state: {
        readonly __TSR_index?: unknown;
        readonly __TSR_key?: unknown;
        readonly key?: unknown;
      };
    };
  };
  readonly history: {
    readonly location?: HistoryLocationLike | undefined;
    readonly back: () => void;
    readonly forward?: (() => void) | undefined;
    readonly canGoBack?: (() => boolean) | undefined;
    readonly subscribe?:
      | ((
          cb: (opts: {
            readonly location: HistoryLocationLike;
            readonly action: { readonly type: string };
          }) => void,
        ) => () => void)
      | undefined;
  };
  readonly subscribe?:
    | ((
        eventType: "onBeforeNavigate" | "onResolved",
        fn: (event: {
          readonly fromLocation?: HistoryLocationLike | undefined;
          readonly toLocation?: HistoryLocationLike | undefined;
        }) => void,
      ) => () => void)
    | undefined;
}

export interface AppHistoryService {
  getSnapshot: () => AppHistorySnapshot;
  subscribe: (listener: () => void) => () => void;
  setCurrentLabel: (label: string) => void;
  recordSettingsReturnTarget: (target: string | null) => void;
  goBack: () => boolean;
  goForward: () => boolean;
  exitSettings: (
    fallback: () => void,
    navigateToTarget?: (target: string) => void,
  ) => void;
  destroy: () => void;
}

const EMPTY_SNAPSHOT: AppHistorySnapshot = {
  currentIndex: 0,
  maxIndex: 0,
  canGoBack: false,
  canGoForward: false,
  backLabel: null,
  forwardLabel: null,
  settingsReturnTarget: null,
  isHistoryTraversal: false,
};

function isSettingsPathname(pathname: string): boolean {
  return pathname === "/settings" || pathname.startsWith("/settings/");
}

function isReturnableWorkspacePath(pathname: string): boolean {
  if (!pathname || isSettingsPathname(pathname)) return false;
  if (
    pathname === "/login" ||
    pathname.startsWith("/share/") ||
    pathname.startsWith("/s/") ||
    pathname.startsWith("/g/") ||
    pathname.startsWith("/clip/") ||
    pathname.startsWith("/pair") ||
    pathname.startsWith("/mobile-editor/")
  ) {
    return false;
  }
  return true;
}

function readTsrIndex(location: HistoryLocationLike | undefined): number {
  const raw = location?.state?.__TSR_index;
  if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
    return Math.trunc(raw);
  }
  return 0;
}

function readTsrKey(location: HistoryLocationLike | undefined, index: number): string {
  const raw = location?.state?.__TSR_key ?? location?.state?.key;
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  return `__tsr_idx_${index}`;
}

function formatLocationHref(location: HistoryLocationLike | undefined): string {
  if (!location) return "";
  if (typeof location.href === "string" && location.href.length > 0) {
    return location.href;
  }
  const pathname = location.pathname ?? "";
  if (typeof location.searchStr === "string") {
    return `${pathname}${location.searchStr}`;
  }
  if (typeof location.search === "string") {
    return `${pathname}${location.search}`;
  }
  return pathname;
}

function normalizeHistoryAction(type: string | undefined): AppHistoryActionType | null {
  if (
    type === "PUSH" ||
    type === "REPLACE" ||
    type === "BACK" ||
    type === "FORWARD" ||
    type === "GO"
  ) {
    return type;
  }
  return null;
}

function resolveFallbackRouteLabel(pathname: string): string | null {
  if (!pathname) return null;
  const rule = resolveWorkspaceBreadcrumbRule(pathname);
  if (!rule) return null;
  return t(rule.labelKey);
}

function snapshotsEqual(a: AppHistorySnapshot, b: AppHistorySnapshot): boolean {
  return (
    a.currentIndex === b.currentIndex &&
    a.maxIndex === b.maxIndex &&
    a.canGoBack === b.canGoBack &&
    a.canGoForward === b.canGoForward &&
    a.backLabel === b.backLabel &&
    a.forwardLabel === b.forwardLabel &&
    a.settingsReturnTarget === b.settingsReturnTarget &&
    a.isHistoryTraversal === b.isHistoryTraversal
  );
}

export function createAppHistoryService(
  router?: AppHistoryRouter | null,
): AppHistoryService {
  const listeners = new Set<() => void>();
  const labelCache = new Map<string, string>();
  const indexToKey = new Map<number, string>();
  const indexToHref = new Map<number, string>();

  const initialLocation = router?.history.location ?? router?.state.location;
  let currentIndex = readTsrIndex(initialLocation);
  let currentKey = readTsrKey(initialLocation, currentIndex);
  let currentHref = formatLocationHref(initialLocation);
  let maxIndex = currentIndex;
  let settingsReturnTarget: string | null = null;
  let lastAction: AppHistoryActionType | null = null;

  const touchLabel = (key: string, label: string): void => {
    const trimmed = label.trim();
    if (!key || !trimmed) return;
    if (labelCache.has(key)) {
      labelCache.delete(key);
    }
    labelCache.set(key, trimmed);
    while (labelCache.size > MAX_LABEL_CACHE_SIZE) {
      const oldestKey = labelCache.keys().next().value;
      if (oldestKey === undefined) break;
      labelCache.delete(oldestKey);
    }
  };

  if (initialLocation) {
    indexToKey.set(currentIndex, currentKey);
    indexToHref.set(currentIndex, currentHref);
    const initialLabel = resolveFallbackRouteLabel(initialLocation.pathname ?? "");
    if (initialLabel) {
      touchLabel(currentKey, initialLabel);
    }
  }

  const computeCanGoBack = (): boolean => {
    if (currentIndex > 0) return true;
    const raw = (router?.history.location ?? router?.state.location)?.state?.__TSR_index;
    if (typeof raw === "number") return raw > 0;
    return Boolean(router?.history.canGoBack?.());
  };

  const buildSnapshot = (): AppHistorySnapshot => {
    const backKey = currentIndex > 0 ? indexToKey.get(currentIndex - 1) : undefined;
    const forwardKey =
      currentIndex < maxIndex ? indexToKey.get(currentIndex + 1) : undefined;
    return {
      currentIndex,
      maxIndex,
      canGoBack: computeCanGoBack(),
      canGoForward: currentIndex < maxIndex,
      backLabel: backKey ? (labelCache.get(backKey) ?? null) : null,
      forwardLabel: forwardKey ? (labelCache.get(forwardKey) ?? null) : null,
      settingsReturnTarget,
      isHistoryTraversal:
        lastAction === "BACK" || lastAction === "FORWARD" || lastAction === "GO",
    };
  };

  let snapshot = buildSnapshot();

  const emitIfChanged = (): void => {
    const next = buildSnapshot();
    if (snapshotsEqual(snapshot, next)) return;
    snapshot = next;
    for (const listener of listeners) {
      listener();
    }
  };

  const truncateForwardEntriesAfterIndex = (inclusiveLimit: number): void => {
    for (const idx of indexToKey.keys()) {
      if (idx >= inclusiveLimit) {
        indexToKey.delete(idx);
      }
    }
    for (const idx of indexToHref.keys()) {
      if (idx >= inclusiveLimit) {
        indexToHref.delete(idx);
      }
    }
  };

  const syncLocation = (
    location: HistoryLocationLike | undefined,
    explicitAction: AppHistoryActionType | null,
  ): void => {
    if (!location) return;
    const nextIndex = readTsrIndex(location);
    const nextKey = readTsrKey(location, nextIndex);
    const nextHref = formatLocationHref(location);
    const nextPathname = location.pathname ?? "";

    // Ignore no-op popstate notifications fired when a navigation blocker cancels traversal.
    if (
      (explicitAction === "BACK" ||
        explicitAction === "FORWARD" ||
        explicitAction === "GO") &&
      nextIndex === currentIndex &&
      nextKey === currentKey &&
      nextHref === currentHref
    ) {
      emitIfChanged();
      return;
    }

    let resolvedAction = explicitAction;
    if (!resolvedAction) {
      if (nextIndex > currentIndex) {
        resolvedAction = "PUSH";
      } else if (nextIndex < currentIndex) {
        resolvedAction = "BACK";
      } else if (nextKey !== currentKey || nextHref !== currentHref) {
        resolvedAction = "REPLACE";
      }
    }

    if (resolvedAction === "PUSH") {
      truncateForwardEntriesAfterIndex(nextIndex);
      maxIndex = nextIndex;
      lastAction = "PUSH";
    } else if (resolvedAction === "REPLACE") {
      maxIndex = Math.max(maxIndex, nextIndex);
      lastAction = "REPLACE";
    } else if (
      resolvedAction === "BACK" ||
      resolvedAction === "FORWARD" ||
      resolvedAction === "GO"
    ) {
      maxIndex = Math.max(maxIndex, currentIndex, nextIndex);
      lastAction = resolvedAction;
    }

    const prevHref = currentHref;
    const prevPathname = (prevHref.split("?")[0] ?? "").split("#")[0] ?? "";
    if (
      nextPathname &&
      isSettingsPathname(nextPathname) &&
      prevHref &&
      isReturnableWorkspacePath(prevPathname)
    ) {
      settingsReturnTarget = prevHref;
    }

    currentIndex = nextIndex;
    currentKey = nextKey;
    currentHref = nextHref;
    indexToKey.set(nextIndex, nextKey);
    indexToHref.set(nextIndex, nextHref);

    if (!labelCache.has(nextKey)) {
      const fallbackLabel = resolveFallbackRouteLabel(nextPathname);
      if (fallbackLabel) {
        touchLabel(nextKey, fallbackLabel);
      }
    }

    emitIfChanged();
  };

  const unsubs: Array<() => void> = [];

  if (router?.history.subscribe) {
    unsubs.push(
      router.history.subscribe(({ location, action }) => {
        syncLocation(location, normalizeHistoryAction(action.type));
      }),
    );
  }

  if (router?.subscribe) {
    unsubs.push(
      router.subscribe("onBeforeNavigate", ({ fromLocation, toLocation }) => {
        const fromPath = fromLocation?.pathname ?? "";
        const toPath = toLocation?.pathname ?? "";
        if (fromPath && toPath && fromPath !== toPath) {
          const fromSearch =
            typeof fromLocation?.searchStr === "string"
              ? fromLocation.searchStr
              : typeof fromLocation?.search === "string"
                ? fromLocation.search
                : "";
          captureActiveRouteSnapshots(buildRouteRestoreKey(fromPath, fromSearch));
        }
        if (toPath && isSettingsPathname(toPath) && fromLocation && isReturnableWorkspacePath(fromPath)) {
          const returnHref = formatLocationHref(fromLocation);
          if (returnHref) {
            settingsReturnTarget = returnHref;
            emitIfChanged();
          }
        }
      }),
    );

    unsubs.push(
      router.subscribe("onResolved", ({ toLocation }) => {
        const resolved = toLocation ?? router.history.location ?? router.state.location;
        // Preserve already-recorded history traversal flag on resolved emission for the same index/key.
        const resolvedIdx = readTsrIndex(resolved);
        const resolvedKey = readTsrKey(resolved, resolvedIdx);
        const sameEntryAfterHistoryMove =
          resolvedIdx === currentIndex &&
          resolvedKey === currentKey &&
          (lastAction === "BACK" || lastAction === "FORWARD" || lastAction === "GO");
        syncLocation(resolved, sameEntryAfterHistoryMove ? lastAction : null);
      }),
    );
  }

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setCurrentLabel: (label) => {
      const activeLocation = router?.history.location ?? router?.state.location;
      if (activeLocation) {
        const activeIdx = readTsrIndex(activeLocation);
        const activeKey = readTsrKey(activeLocation, activeIdx);
        currentIndex = activeIdx;
        currentKey = activeKey;
        indexToKey.set(activeIdx, activeKey);
      }
      touchLabel(currentKey, label);
      emitIfChanged();
    },
    recordSettingsReturnTarget: (target) => {
      if (!target) return;
      const pathname = (target.split("?")[0] ?? "").split("#")[0] ?? "";
      if (!isReturnableWorkspacePath(pathname)) return;
      settingsReturnTarget = target;
      emitIfChanged();
    },
    goBack: () => {
      const liveSnapshot = buildSnapshot();
      if (!liveSnapshot.canGoBack || !router) return false;
      router.history.back();
      return true;
    },
    goForward: () => {
      const liveSnapshot = buildSnapshot();
      if (!liveSnapshot.canGoForward || !router?.history.forward) return false;
      router.history.forward();
      return true;
    },
    exitSettings: (fallback, navigateToTarget) => {
      const target = settingsReturnTarget;
      settingsReturnTarget = null;
      emitIfChanged();

      const prevIndex = currentIndex > 0 ? currentIndex - 1 : -1;
      const prevHref = prevIndex >= 0 ? indexToHref.get(prevIndex) : undefined;
      const prevPathname = prevHref ? ((prevHref.split("?")[0] ?? "").split("#")[0] ?? "") : "";
      const prevIsSettings = Boolean(prevPathname && isSettingsPathname(prevPathname));

      if (target && (!hasSameOriginInAppHistory(router ?? null) || prevIsSettings)) {
        if (navigateToTarget) {
          navigateToTarget(target);
          return;
        }
      }

      navigateBackOrFallback(router ?? null, () => {
        if (target && navigateToTarget) {
          navigateToTarget(target);
          return;
        }
        fallback();
      });
    },
    destroy: () => {
      for (const unsub of unsubs) {
        unsub();
      }
      unsubs.length = 0;
      listeners.clear();
    },
  };
}

const routerServices = new WeakMap<object, AppHistoryService>();
const noopSubscribe = (): (() => void) => () => {};
const getEmptySnapshot = (): AppHistorySnapshot => EMPTY_SNAPSHOT;

export function getAppHistoryService(
  router: AppHistoryRouter | null | undefined,
): AppHistoryService | null {
  if (!router) return null;
  let service = routerServices.get(router);
  if (!service) {
    service = createAppHistoryService(router);
    routerServices.set(router, service);
  }
  return service;
}

export function useAppHistory(
  router: AppHistoryRouter | null | undefined,
): AppHistorySnapshot {
  const service = getAppHistoryService(router);
  return useSyncExternalStore(
    service ? service.subscribe : noopSubscribe,
    service ? service.getSnapshot : getEmptySnapshot,
    service ? service.getSnapshot : getEmptySnapshot,
  );
}
