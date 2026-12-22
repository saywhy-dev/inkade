import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Drawer,
  DrawerDescription,
  DrawerPopup,
  DrawerTitle,
  INKADE_MEDIA_QUERIES,
  OVERLAY_OWNER_ATTR,
} from "@inkade/ui";
import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { ArrowLeftIcon, CloseIcon, Columns2Icon, MaximizeIcon, PanelRightOpenIcon } from "@inkade/ui/icons";
import type React from "react";
import { Suspense, useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { lazyNamed } from "../../router/lazy-named.ts";
import {
  navigateRouterDynamic,
  readOptionalRouterLocation,
  SidePeekScopeProvider,
  UnsavedBlockerOwnerProvider,
  useAppNavigation,
  useOptionalRouterPeekLocation,
} from "./navigation.ts";
import {
  formatSidePeekDocParam,
  parseSidePeekDocParam,
  stripSidePeekFromSearch,
} from "./route-search.ts";
import {
  buildRouteRestoreKey,
  captureActiveRouteSnapshots,
} from "./useWorkspaceListReturnRestore.ts";
import { inkadeNotifier } from "./notifier.ts";
import { ViewLoadErrorCard } from "./ViewLoadErrorCard.tsx";
import { DocumentDetailSkeleton } from "./ViewSkeletons.tsx";
import {
  getUnsavedNavigationBlocker,
  useWorkspaceShellStore,
} from "./workspace-shell-store.ts";

function subscribeMin1440(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(INKADE_MEDIA_QUERIES.min1440);
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", onStoreChange);
    return () => mql.removeEventListener("change", onStoreChange);
  }
  return () => {};
}

function getMin1440Snapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(INKADE_MEDIA_QUERIES.min1440).matches;
}

const SIDE_PEEK_OVERLAY_OWNER_ID = "side-peek-drawer";
const EMPTY_PEEK_STACK: readonly DocumentId[] = [];

const LazyDocumentDetailView = lazyNamed(
  () => import("../docs/DocumentDetailView.tsx"),
  "DocumentDetailView",
);

/**
 * URL-driven stackable right-side document peek drawer (`?peek=doc:<id>`).
 * Maintains a pathname-scoped peek stack, auto-closes on base pathname transitions,
 * unwinds one layer per Escape, and isolates unsaved-draft guards under `peek-doc`.
 */
export function SidePeekDrawer(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const { router, pathname, peekRaw } = useOptionalRouterPeekLocation();
  const syncPeekStackWithUrl = useWorkspaceShellStore((s) => s.syncPeekStackWithUrl);
  const clearPeekStack = useWorkspaceShellStore((s) => s.clearPeekStack);
  const queuePeekStackSync = useWorkspaceShellStore((s) => s.queuePeekStackSync);
  const lastPathnameRef = useRef<string | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  const parsedPeek = parseSidePeekDocParam(peekRaw);
  const isOpen = parsedPeek.status !== "none";

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
        previousFocusRef.current = document.activeElement;
      }
    } else if (!isOpen && wasOpenRef.current) {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      if (target && typeof window !== "undefined") {
        window.requestAnimationFrame(() => {
          if (target.isConnected) target.focus({ preventScroll: true });
        });
      }
    }
    wasOpenRef.current = isOpen;
  }, [isOpen]);
  const isAtLeast1440 = useSyncExternalStore(subscribeMin1440, getMin1440Snapshot, () => false);
  const activeDocId = parsedPeek.status === "valid" ? parsedPeek.docId : null;
  const activeStack = useWorkspaceShellStore((s) =>
    s.peekStackPathname === pathname ? s.peekStack : EMPTY_PEEK_STACK,
  );
  const activeAnchor = useWorkspaceShellStore((s) =>
    activeDocId && s.peekStackPathname === pathname ? s.peekAnchorsByDocId[activeDocId] : undefined,
  );
  const canGoBack = activeDocId !== null && activeStack.length > 1;
  const isTrashRoute = pathname === "/trash";

  useEffect(() => {
    const prevPath = lastPathnameRef.current;
    lastPathnameRef.current = pathname;

    if (prevPath !== null && prevPath !== pathname) {
      clearPeekStack();
      if (parsedPeek.status !== "none" && router) {
        void navigateRouterDynamic(router, {
          to: ".",
          search: (prev) => stripSidePeekFromSearch(prev),
          replace: true,
        });
      }
      return;
    }

    syncPeekStackWithUrl(pathname, activeDocId);
  }, [activeDocId, clearPeekStack, parsedPeek.status, pathname, router, syncPeekStackWithUrl]);

  const handleClosePeek = useCallback((): void => {
    navigation.closeSidePeek();
  }, [navigation]);

  const handlePopPeekLayer = useCallback((): void => {
    if (!router || activeStack.length <= 1) {
      handleClosePeek();
      return;
    }
    const previousDocId = activeStack[activeStack.length - 2];
    if (!previousDocId) {
      handleClosePeek();
      return;
    }
    queuePeekStackSync("pop", previousDocId, pathname);
    void navigateRouterDynamic(router, {
      to: ".",
      search: (prev) => ({
        ...(prev ?? {}),
        peek: formatSidePeekDocParam(previousDocId),
      }),
      replace: true,
    });
  }, [activeStack, handleClosePeek, pathname, queuePeekStackSync, router]);

  const handleExpandToSplit = useCallback((): void => {
    if (!activeDocId || !isAtLeast1440) return;
    const openSplitAfterPeek = (): void => {
      clearPeekStack();
      // SplitPane's ArticleReader is read-only without anchor props, so promotion hands off docId.
      useWorkspaceShellStore.getState().openSplitDocument(activeDocId);
    };
    const peekBlocker = getUnsavedNavigationBlocker("peek-doc");
    if (!router) {
      if (peekBlocker.shouldBlock && peekBlocker.options?.onSaveAndLeave) {
        void Promise.resolve(peekBlocker.options.onSaveAndLeave())
          .then((ok) => {
            if (ok) openSplitAfterPeek();
          })
          .catch((err) => {
            inkadeNotifier.error(t("document.saveFailed"), err);
          });
        return;
      }
      if (!peekBlocker.shouldBlock) openSplitAfterPeek();
      return;
    }
    if (peekBlocker.shouldBlock) {
      useWorkspaceShellStore.getState().setPendingPeekSplitDocId(activeDocId);
      void navigateRouterDynamic(router, {
        to: ".",
        search: (prev) => stripSidePeekFromSearch(prev),
        replace: true,
      });
      return;
    }
    clearPeekStack();
    void navigateRouterDynamic(router, {
      to: ".",
      search: (prev) => stripSidePeekFromSearch(prev),
      replace: true,
    }).then(openSplitAfterPeek, openSplitAfterPeek);
  }, [activeDocId, clearPeekStack, isAtLeast1440, router, t]);

  const handleOpenFullPage = useCallback((): void => {
    if (!activeDocId) return;
    if (!router || getUnsavedNavigationBlocker("peek-doc").shouldBlock) {
      navigation.openDocument(activeDocId, activeAnchor);
      return;
    }
    const currentSearchStr = readOptionalRouterLocation(router)?.searchStr ?? "";
    captureActiveRouteSnapshots(buildRouteRestoreKey(pathname, currentSearchStr));
    clearPeekStack();
    void navigateRouterDynamic(router, {
      to: ".",
      search: (prev) => stripSidePeekFromSearch(prev),
      replace: true,
    }).then(
      () => {
        navigation.openDocument(activeDocId, activeAnchor);
      },
      () => {
        navigation.openDocument(activeDocId, activeAnchor);
      },
    );
  }, [activeAnchor, activeDocId, clearPeekStack, navigation, pathname, router]);

  const handleDrawerOpenChange = (
    nextOpen: boolean,
    eventDetails?: {
      readonly reason?: string | undefined;
      readonly event?: Event | undefined;
      readonly cancel?: () => void;
    },
  ): void => {
    if (nextOpen) return;
    // URL `?peek=` is the single source of truth for open state; cancel Base UI's internal
    // dismissal so unsaved blockers and single-layer Escape unwind stay synchronized with URL.
    eventDetails?.cancel?.();
    if (eventDetails?.reason === "escape-key" && canGoBack) {
      eventDetails.event?.preventDefault?.();
      handlePopPeekLayer();
      return;
    }
    handleClosePeek();
  };

  return (
    <Drawer onOpenChange={handleDrawerOpenChange} open={isOpen} side="right">
      <DrawerPopup
        className="flex w-[min(92vw,720px)] max-w-2xl flex-col overflow-hidden p-0"
        data-testid="side-peek-drawer"
        showCloseButton={false}
        side="right"
        variant="straight"
        {...{ [OVERLAY_OWNER_ATTR]: SIDE_PEEK_OVERLAY_OWNER_ID }}
      >
        <DrawerTitle className="sr-only">{t("document.openInSidePeek")}</DrawerTitle>
        <DrawerDescription className="sr-only">{t("document.openInSidePeek")}</DrawerDescription>

        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background px-3">
          <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
            {canGoBack ? (
              <Button
                aria-label={t("document.sidePeekBack")}
                className="h-7 gap-1 px-1.5 text-xs"
                data-testid="side-peek-back-btn"
                onClick={handlePopPeekLayer}
                size="xs"
                type="button"
                variant="ghost"
              >
                <ArrowLeftIcon className="size-3.5" />
                <span>{t("document.sidePeekBack")}</span>
              </Button>
            ) : (
              <PanelRightOpenIcon className="size-3.5 shrink-0" />
            )}
            <span className="truncate">{t("document.openInSidePeek")}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {activeDocId && isAtLeast1440 ? (
              <Button
                className="h-7 gap-1 px-2 text-xs"
                data-testid="side-peek-expand-split-btn"
                onClick={handleExpandToSplit}
                size="xs"
                type="button"
                variant="ghost"
              >
                <Columns2Icon className="size-3.5" />
                <span>{t("document.sidePeekExpandSplit")}</span>
              </Button>
            ) : null}
            {activeDocId ? (
              <Button
                className="h-7 gap-1 px-2 text-xs"
                data-testid="side-peek-full-page-btn"
                onClick={handleOpenFullPage}
                size="xs"
                type="button"
                variant="ghost"
              >
                <MaximizeIcon className="size-3.5" />
                <span>{t("library.openFullPage")}</span>
              </Button>
            ) : null}
            <Button
              aria-label={t("common.close")}
              data-testid="side-peek-close-btn"
              onClick={handleClosePeek}
              size="icon-sm"
              title={t("common.close")}
              type="button"
              variant="ghost"
            >
              <CloseIcon />
            </Button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden">
          {parsedPeek.status === "malformed" ? (
            <div className="flex h-full items-center justify-center p-6">
              <ViewLoadErrorCard
                description={t("document.sidePeekInvalidDesc")}
                detail={parsedPeek.raw}
                kind="not-found"
                primaryAction={{
                  label: t("document.sidePeekDismiss"),
                  onClick: handleClosePeek,
                  testId: "side-peek-dismiss-btn",
                }}
                testId="side-peek-invalid-card"
                title={t("document.sidePeekInvalidTitle")}
              />
            </div>
          ) : activeDocId ? (
            <HotkeysProvider enabled={isOpen} scope="peek">
              <SidePeekScopeProvider>
                <UnsavedBlockerOwnerProvider owner="peek-doc">
                  <Suspense fallback={<DocumentDetailSkeleton />}>
                    <LazyDocumentDetailView
                      documentId={activeDocId}
                      embeddedInList
                      focusCommentId={activeAnchor?.comment}
                      focusHeading={activeAnchor?.heading}
                      focusNodeId={activeAnchor?.nodeId}
                      hideHeaderActions={false}
                      key={activeDocId}
                      onBackToList={handleClosePeek}
                      overlayOwnerId={SIDE_PEEK_OVERLAY_OWNER_ID}
                      readonly={isTrashRoute}
                    />
                  </Suspense>
                </UnsavedBlockerOwnerProvider>
              </SidePeekScopeProvider>
            </HotkeysProvider>
          ) : null}
        </div>
      </DrawerPopup>
    </Drawer>
  );
}
