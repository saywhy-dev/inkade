import type { EditableDocumentKind } from "@inkade/core";
import {
  dailyViewModeSchema,
  defineLiteralSet,
  isPlainRecord,
  type DailyViewMode,
  type DocumentId,
  type DocumentKind,
  type EntityCommentId,
  type OutlineNodeId,
  type ProjectId,
  type SavedViewId,
  type SpaceId,
  type TaskId,
  type TemplateId,
} from "@inkade/core";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import {
  createContext,
  createElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { registerEmbedRouteNavigator, unregisterEmbedRouteNavigator } from "./embed-host-bridge.ts";
import {
  formatSidePeekDocParam,
  inboxUrlTabSchema,
  parseSidePeekDocParam,
  preserveWorkspaceOverlaySearch,
  stripSidePeekFromSearch,
  type WorkspaceOverlaySearchParams,
} from "./route-search.ts";
import { resolveSettingsSection } from "../../pages/settings/types.ts";
import {
  buildRouteRestoreKey,
  captureActiveRouteSnapshots,
} from "./useWorkspaceListReturnRestore.ts";
import {
  clearUnsavedNavigationBlocker,
  type NavigationBlockerOptions,
  setUnsavedNavigationBlocker,
  type SidePeekAnchor,
  type UnsavedBlockerOwner,
  useWorkspaceShellStore,
} from "./workspace-shell-store.ts";

export interface LibraryNavigationFilter {
  readonly spaceId?: SpaceId | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly viewId?: SavedViewId | undefined;
}

export interface TasksNavigationOptions {
  readonly taskId?: TaskId | undefined;
  readonly commentId?: EntityCommentId | undefined;
}

export interface NewDocumentNavigationOptions {
  readonly spaceId?: SpaceId | undefined;
  readonly kind?: EditableDocumentKind | undefined;
  readonly templateId?: TemplateId | undefined;
  readonly starterAction?: "clip" | "import" | undefined;
  readonly draftKey?: string | undefined;
}

let draftNavSeq = 0;

function nextDraftKey(): string {
  draftNavSeq += 1;
  return `draft_${Date.now().toString(36)}_${draftNavSeq.toString(36)}`;
}

export const WEB_DOC_VIEW_MODES = /*#__PURE__*/ defineLiteralSet(["edit", "read"]);
export type WebDocViewMode = (typeof WEB_DOC_VIEW_MODES.values)[number];

export interface AppNavigationAdapter {
  openDocument(
    documentId: DocumentId,
    options?: {
      readonly mode?: WebDocViewMode | undefined;
      readonly nodeId?: OutlineNodeId | undefined;
      readonly heading?: string | undefined;
      readonly comment?: EntityCommentId | undefined;
      readonly page?: number | undefined;
      readonly annotation?: string | undefined;
      readonly reviewDiff?: boolean | undefined;
      readonly replace?: boolean | undefined;
    },
  ): void;
  openNewDocument?(options?: NewDocumentNavigationOptions): void;
  openDaily(
    date?: string,
    options?: {
      readonly nodeId?: OutlineNodeId | undefined;
      readonly view?: DailyViewMode | undefined;
    },
  ): void;
  openSpace(spaceId: SpaceId): void;
  openProjects(): void;
  openProject(projectId: ProjectId): void;
  openLibrary(filter?: LibraryNavigationFilter): void;
  openGraph(spaceId?: SpaceId | null): void;
  openTasks(options?: TasksNavigationOptions): void;
  openInbox(options?: { readonly tab?: string | undefined }): void;
  openTrash(): void;
  openSettings(section?: string): void;
  openSidePeek(
    documentId: DocumentId,
    options?: SidePeekAnchor & { readonly drillDown?: boolean | undefined },
  ): void;
  closeSidePeek(): void;
}

const SidePeekScopeContext = createContext<boolean>(false);

/** Marks components rendered inside SidePeekDrawer so doc links drill down onto `peekStack`. */
export function SidePeekScopeProvider({
  children,
}: {
  readonly children: ReactNode;
}): ReactNode {
  return createElement(SidePeekScopeContext.Provider, { value: true }, children);
}

export function useIsInsideSidePeek(): boolean {
  return useContext(SidePeekScopeContext);
}

type PeekRouterLike = AnyRouter & {
  readonly __store?: { readonly subscribe?: (cb: () => void) => () => void } | undefined;
};

export interface RouterLocationSnapshot {
  readonly pathname?: string | undefined;
  readonly search?: Readonly<Record<string, unknown>> | undefined;
  readonly searchStr?: string | undefined;
}

export type RouterSearchUpdater = (
  prev: Record<string, unknown> | undefined,
) => Record<string, unknown>;

export interface DynamicRouterNavigationOptions {
  readonly to: string;
  readonly params?: Readonly<Record<string, string>> | undefined;
  readonly search?: Readonly<Record<string, unknown>> | RouterSearchUpdater | undefined;
  readonly replace?: boolean | undefined;
}

/**
 * Single typed adapter encapsulating TanStack Router's route-union generic mismatch
 * so shell components never scatter `as never` casts.
 */
export function readOptionalRouterLocation(
  router: AnyRouter | null,
): RouterLocationSnapshot | undefined {
  const location = router?.state.location;
  if (!location) return undefined;
  return {
    pathname: location.pathname,
    search: isPlainRecord(location.search) ? location.search : undefined,
    searchStr: location.searchStr,
  };
}

export function navigateRouterDynamic(
  router: AnyRouter,
  options: DynamicRouterNavigationOptions,
): Promise<void> {
  const normalizedOptions =
    typeof options.search === "function"
      ? { ...options, search: options.search }
      : options;
  return Promise.resolve(router.navigate(normalizedOptions as never));
}

function readPeekRawFromRouterLocation(
  location:
    | {
        readonly search?: Readonly<Record<string, unknown>> | undefined;
        readonly searchStr?: string | undefined;
      }
    | undefined,
): string | undefined {
  const fromSearchObj = location?.search?.peek;
  if (typeof fromSearchObj === "string") {
    const trimmed = fromSearchObj.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (location?.searchStr) {
    const fromQuery = new URLSearchParams(location.searchStr).get("peek");
    if (fromQuery) {
      const trimmed = fromQuery.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
  }
  return undefined;
}

/** Subscribes safely to router pathname + `?peek=` even when rendered outside a `<RouterProvider>`. */
export function useOptionalRouterPeekLocation(): {
  readonly router: AnyRouter | null;
  readonly pathname: string;
  readonly peekRaw: string | undefined;
} {
  const router = useRouter({ warn: false }) as PeekRouterLike | null;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!router) return () => {};
      const unsubStore = router.__store?.subscribe?.(listener);
      const unsubResolved = router.subscribe("onResolved", listener);
      const unsubBeforeLoad = router.subscribe("onBeforeLoad", listener);
      return () => {
        unsubStore?.();
        unsubResolved();
        unsubBeforeLoad();
      };
    },
    [router],
  );
  const pathname = useSyncExternalStore(
    subscribe,
    () => readOptionalRouterLocation(router)?.pathname ?? "",
    () => "",
  );
  const peekRaw = useSyncExternalStore(
    subscribe,
    () => readPeekRawFromRouterLocation(readOptionalRouterLocation(router)),
    () => undefined,
  );
  return { router, pathname, peekRaw };
}

/**
 * Returns `true` while TanStack Router is loading a different pathname so outgoing route
 * triggers and portal menus can disable/close instead of detaching mid-interaction.
 */
export function useIsRoutePathTransitioning(): boolean {
  const router = useRouter({ warn: false }) as PeekRouterLike | null;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!router) return () => {};
      const unsubStore = router.__store?.subscribe?.(listener);
      const unsubResolved = router.subscribe("onResolved", listener);
      const unsubBeforeLoad = router.subscribe("onBeforeLoad", listener);
      return () => {
        unsubStore?.();
        unsubResolved();
        unsubBeforeLoad();
      };
    },
    [router],
  );
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!router) return false;
      const state = router.state;
      const resolvedPath = state.resolvedLocation?.pathname;
      const nextPath = state.location?.pathname;
      return Boolean(
        (state.status === "pending" || state.isLoading) &&
          resolvedPath &&
          nextPath &&
          resolvedPath !== nextPath,
      );
    },
    () => false,
  );
}

export function useAppNavigation(): AppNavigationAdapter {
  const router = useRouter({ warn: false }) as AnyRouter | null;
  const insideSidePeek = useIsInsideSidePeek();
  const navigator = useMemo<{ readonly openDocument: (documentId: DocumentId) => void } | null>(() => {
    if (!router) return null;
    return {
      openDocument: (documentId) => {
        const loc = readOptionalRouterLocation(router);
        captureActiveRouteSnapshots(
          loc?.pathname ? buildRouteRestoreKey(loc.pathname, loc.searchStr ?? "") : undefined,
        );
        void navigateRouterDynamic(router, {
          to: "/docs/$docId",
          params: { docId: documentId },
        });
      },
    };
  }, [router]);

  useEffect(() => {
    if (!navigator) return;
    registerEmbedRouteNavigator(navigator);
    return () => unregisterEmbedRouteNavigator(navigator);
  }, [navigator]);

  return useMemo<AppNavigationAdapter>(() => {
    const navigate = (
      opts: DynamicRouterNavigationOptions,
      navigationMeta?: { readonly captureSnapshot?: boolean | undefined },
    ): void => {
      if (!router) return;
      if (navigationMeta?.captureSnapshot !== false) {
        const loc = readOptionalRouterLocation(router);
        captureActiveRouteSnapshots(
          loc?.pathname ? buildRouteRestoreKey(loc.pathname, loc.searchStr ?? "") : undefined,
        );
      }
      void navigateRouterDynamic(router, opts);
    };

    const resolveActiveDailyView = (): DailyViewMode | undefined => {
      const location = router?.state.location as
        | { readonly pathname?: string | undefined; readonly search?: { readonly view?: unknown } | undefined }
        | undefined;
      const pathname = location?.pathname ?? "";
      if (pathname !== "/daily" && !pathname.startsWith("/daily/")) return undefined;
      const parsed = dailyViewModeSchema.safeParse(location?.search?.view);
      return parsed.success ? parsed.data : undefined;
    };

    return {
      openDocument: (documentId, options) => {
        const currentLocation = router?.state.location as
          | {
              readonly pathname?: string | undefined;
              readonly search?: WorkspaceOverlaySearchParams | undefined;
            }
          | undefined;
        const targetPathname = `/docs/${documentId}`;
        const isSameDocReplace = Boolean(
          options?.replace && currentLocation?.pathname === targetPathname,
        );
        const docSearch = {
          ...(options?.nodeId ? { nodeId: options.nodeId } : {}),
          ...(options?.heading ? { heading: options.heading } : {}),
          ...(options?.comment ? { comment: options.comment } : {}),
          ...(options?.page ? { page: options.page } : {}),
          ...(options?.annotation ? { annotation: options.annotation } : {}),
          ...(options?.reviewDiff ? { reviewDiff: true } : {}),
        };
        const resolvedSearch = isSameDocReplace
          ? preserveWorkspaceOverlaySearch(currentLocation?.search, docSearch)
          : docSearch;
        const hasSearchKeys = Object.keys(resolvedSearch).length > 0 || isSameDocReplace;
        navigate(
          {
            to: "/docs/$docId",
            params: { docId: documentId },
            ...(options?.replace ? { replace: true } : {}),
            ...(hasSearchKeys ? { search: resolvedSearch } : {}),
          },
          { captureSnapshot: !isSameDocReplace },
        );
      },
      openNewDocument: (options) => {
        const draftKey = options?.draftKey?.trim() || nextDraftKey();
        navigate({
          to: "/docs/new",
          search: {
            ...(options?.spaceId ? { spaceId: options.spaceId } : {}),
            ...(options?.kind ? { kind: options.kind } : {}),
            ...(options?.templateId ? { templateId: options.templateId } : {}),
            ...(options?.starterAction ? { starterAction: options.starterAction } : {}),
            draftKey,
          },
        });
      },
      openDaily: (date, options) => {
        const preservedView =
          options && "view" in options ? options.view : resolveActiveDailyView();
        const dailySearch = {
          ...(options?.nodeId ? { nodeId: options.nodeId } : {}),
          ...(preservedView ? { view: preservedView } : {}),
        };
        if (date) {
          navigate({
            to: "/daily/$date",
            params: { date },
            search: dailySearch,
          });
          return;
        }
        navigate({
          to: "/daily",
          ...(preservedView ? { search: { view: preservedView } } : {}),
        });
      },
      openSpace: (spaceId) => {
        navigate({ to: "/spaces/$spaceId", params: { spaceId } });
      },
      openProjects: () => {
        navigate({ to: "/projects" });
      },
      openProject: (projectId) => {
        navigate({ to: "/projects/$projectId", params: { projectId } });
      },
      openLibrary: (filter) => {
        navigate({
          to: "/library",
          search: {
            ...(filter?.spaceId ? { spaceId: filter.spaceId } : {}),
            ...(filter?.kind ? { kind: filter.kind } : {}),
            ...(filter?.tag ? { tag: filter.tag } : {}),
            ...(filter?.pinnedOnly ? { pinnedOnly: true } : {}),
            ...(filter?.unreadOnly ? { unreadOnly: true } : {}),
            ...(filter?.viewId ? { viewId: filter.viewId } : {}),
          },
        });
      },
      openTasks: (options) => {
        navigate({
          to: "/tasks",
          ...(options?.taskId || options?.commentId
            ? {
                search: {
                  ...(options.taskId ? { taskId: options.taskId } : {}),
                  ...(options.commentId ? { commentId: options.commentId } : {}),
                },
              }
            : {}),
        });
      },
      openInbox: (options) => {
        const parsed = options?.tab ? inboxUrlTabSchema.safeParse(options.tab) : null;
        const tab = parsed?.success ? parsed.data : undefined;
        navigate({ to: "/inbox", search: tab ? { tab } : {} });
      },
      openTrash: () => {
        navigate({ to: "/trash" });
      },
      openGraph: (spaceId?: SpaceId | null) => {
        navigate({ to: "/graph", search: spaceId ? { spaceId } : {} });
      },
      openSettings: (section) => {
        navigate({
          to: "/settings/$section",
          params: { section: resolveSettingsSection(section) },
        });
      },
      openSidePeek: (documentId, options) => {
        if (!router) return;
        const location = router.state.location as
          | {
              readonly pathname?: string | undefined;
              readonly search?: Readonly<Record<string, unknown>> | undefined;
              readonly searchStr?: string | undefined;
            }
          | undefined;
        const pathname = location?.pathname ?? "/";
        const anchor: SidePeekAnchor | undefined =
          options?.nodeId || options?.heading || options?.comment
            ? {
                ...(options.nodeId ? { nodeId: options.nodeId } : {}),
                ...(options.heading ? { heading: options.heading } : {}),
                ...(options.comment ? { comment: options.comment } : {}),
              }
            : undefined;
        const parsedCurrent = parseSidePeekDocParam(readPeekRawFromRouterLocation(location));
        if (parsedCurrent.status === "valid" && parsedCurrent.docId === documentId) {
          if (anchor) {
            useWorkspaceShellStore.getState().setPeekAnchor(documentId, anchor);
          }
          return;
        }
        const isDrillDown = options?.drillDown ?? insideSidePeek;
        const isSiblingSwitch = !isDrillDown && parsedCurrent.status !== "none";
        useWorkspaceShellStore
          .getState()
          .queuePeekStackSync(isSiblingSwitch ? "replace" : "push", documentId, pathname, anchor);
        void navigateRouterDynamic(router, {
          to: ".",
          search: (prev) => ({
            ...(prev ?? {}),
            peek: formatSidePeekDocParam(documentId),
          }),
          replace: isSiblingSwitch,
        });
      },
      closeSidePeek: () => {
        if (!router) return;
        const location = readOptionalRouterLocation(router);
        if (!readPeekRawFromRouterLocation(location)) {
          useWorkspaceShellStore.getState().clearPeekStack();
          return;
        }
        void navigateRouterDynamic(router, {
          to: ".",
          search: (prev) => stripSidePeekFromSearch(prev),
          replace: true,
        });
      },
    };
  }, [insideSidePeek, router]);
}

/**
 * Registers active route unsaved-change blocker metadata into the AppShell router blocker.
 */
const UnsavedBlockerOwnerContext = createContext<UnsavedBlockerOwner>("main-doc");

export function UnsavedBlockerOwnerProvider({
  owner,
  children,
}: {
  readonly owner: UnsavedBlockerOwner;
  readonly children: ReactNode;
}): ReactNode {
  return createElement(
    UnsavedBlockerOwnerContext.Provider,
    { value: owner },
    children,
  );
}

export function useUnsavedBlockerOwner(): UnsavedBlockerOwner {
  return useContext(UnsavedBlockerOwnerContext);
}

export function useUnsavedChangesBlocker(
  shouldBlock: boolean,
  confirmMessage: string,
  options?: NavigationBlockerOptions,
): void {
  const contextOwner = useContext(UnsavedBlockerOwnerContext);
  const owner = options?.owner ?? contextOwner;

  useLayoutEffect(() => {
    setUnsavedNavigationBlocker({ shouldBlock, confirmMessage, options }, owner);
  }, [confirmMessage, options, owner, shouldBlock]);

  useEffect(() => {
    return () => {
      clearUnsavedNavigationBlocker(owner);
    };
  }, [owner]);
}
