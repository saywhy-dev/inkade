import {
  dailyViewModeSchema,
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
  readonly kind?: "article" | "outline" | undefined;
  readonly templateId?: TemplateId | undefined;
  readonly starterAction?: "clip" | "import" | undefined;
  readonly draftKey?: string | undefined;
}

let draftNavSeq = 0;

function nextDraftKey(): string {
  draftNavSeq += 1;
  return `draft_${Date.now().toString(36)}_${draftNavSeq.toString(36)}`;
}

export interface AppNavigationAdapter {
  openDocument(
    documentId: DocumentId,
    options?: {
      readonly mode?: "read" | "edit" | undefined;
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
    () => (router?.state.location as { readonly pathname?: string } | undefined)?.pathname ?? "",
    () => "",
  );
  const peekRaw = useSyncExternalStore(
    subscribe,
    () => readPeekRawFromRouterLocation(router?.state.location as never),
    () => undefined,
  );
  return { router, pathname, peekRaw };
}

export function useAppNavigation(): AppNavigationAdapter {
  const router = useRouter({ warn: false }) as AnyRouter | null;
  const insideSidePeek = useIsInsideSidePeek();
  const navigator = useMemo<{ readonly openDocument: (documentId: DocumentId) => void } | null>(() => {
    if (!router) return null;
    return {
      openDocument: (documentId) => {
        const loc = router.state.location as
          | { readonly pathname?: string; readonly searchStr?: string }
          | undefined;
        captureActiveRouteSnapshots(
          loc?.pathname ? buildRouteRestoreKey(loc.pathname, loc.searchStr ?? "") : undefined,
        );
        void router.navigate({ to: "/docs/$docId", params: { docId: documentId } } as never);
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
      opts: Record<string, unknown>,
      navigationMeta?: { readonly captureSnapshot?: boolean | undefined },
    ): void => {
      if (!router) return;
      if (navigationMeta?.captureSnapshot !== false) {
        const loc = router.state.location as
          | { readonly pathname?: string; readonly searchStr?: string }
          | undefined;
        captureActiveRouteSnapshots(
          loc?.pathname ? buildRouteRestoreKey(loc.pathname, loc.searchStr ?? "") : undefined,
        );
      }
      void router.navigate(opts as never);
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
        void router.navigate({
          to: ".",
          search: ((prev: Record<string, unknown> | undefined) => ({
            ...(prev ?? {}),
            peek: formatSidePeekDocParam(documentId),
          })) as never,
          replace: isSiblingSwitch,
        } as never);
      },
      closeSidePeek: () => {
        if (!router) return;
        const location = router.state.location as
          | {
              readonly search?: Readonly<Record<string, unknown>> | undefined;
              readonly searchStr?: string | undefined;
            }
          | undefined;
        if (!readPeekRawFromRouterLocation(location)) {
          useWorkspaceShellStore.getState().clearPeekStack();
          return;
        }
        void router.navigate({
          to: ".",
          search: ((prev: Record<string, unknown> | undefined) =>
            stripSidePeekFromSearch(prev)) as never,
          replace: true,
        } as never);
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
