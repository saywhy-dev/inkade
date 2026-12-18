import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
} from "@inkade/core";
import { detectTauriRuntime } from "@inkade/desktop/bridge";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  cn,
  Tabs,
  TabsList,
  TabsTab,
} from "@inkade/ui";
import { PlusIcon, RotateCcwIcon } from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter, useRouterState } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useMemo } from "react";
import {
  type AppHistoryRouter,
  useAppHistory,
} from "../features/shell/app-history.ts";
import {
  buildWorkspaceTabFromMatches,
  type WorkspaceTabTitleKey,
} from "../features/shell/route-meta.ts";
import {
  matchWorkspaceTab,
  registerTabCloseDialogHost,
  shouldShowWorkspaceTabStrip,
  useWorkspaceTabsStore,
  type WorkspaceTabItem,
  type WorkspaceTabRouteKind,
} from "../features/shell/workspace-tabs-store.ts";
import { extractRouteEntityIds, type WorkspacePathNavigationOptions } from "./shell/route-meta-resolver.ts";
import { registerShellDirtyTabCloseGuard } from "./shell/ShellShortcutsBridge.tsx";
import { useActiveWorkspaceDocuments } from "./shell/workspace-documents.ts";
import { renderWorkspaceTabIcon } from "./shell/workspace-nav-icons.tsx";

export interface WorkspaceTabStripProps {
  readonly enabled: boolean;
  readonly isDesktop: boolean;
  readonly isTauriDesktop?: boolean | undefined;
  readonly pathname: string;
  readonly searchStr: string;
  readonly onNavigatePath: (path: string, options?: WorkspacePathNavigationOptions) => void;
  readonly onOpenCommandPalette: () => void;
}

function resolveTabDisplayTitle(
  tab: WorkspaceTabItem,
  lookedUp: { readonly title: string; readonly kind: DocumentKind } | undefined,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (tab.routeKind === "doc" && lookedUp) return resolveDocumentDisplayTitle(lookedUp, t("tabs.untitled"));
  if (tab.title.trim().length > 0) return tab.title;
  if (tab.routeKind === "doc-new") return t("tabs.newDraft");
  return t("tabs.untitled");
}

function useWorkspaceTabRouteSync(
  enabled: boolean,
  pathname: string,
  searchStr: string,
  docLookup: ReadonlyMap<DocumentId, { readonly title: string; readonly kind: DocumentKind }>,
): void {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const router = useRouter({ warn: false }) as AppHistoryRouter | undefined;
  const appHistory = useAppHistory(router);
  const matches = useRouterState({ select: (s) => s.matches });
  const openTab = useWorkspaceTabsStore((s) => s.openTab);
  const syncRouteToActiveTab = useWorkspaceTabsStore((s) => s.syncRouteToActiveTab);

  useEffect(() => {
    if (!enabled) return;
    const translated = (key: WorkspaceTabTitleKey): string => t(key);
    const tabInput = buildWorkspaceTabFromMatches(matches, pathname, searchStr, translated, docLookup);
    if (!tabInput) return;

    let resolvedTabInput = tabInput;
    if (tabInput.routeKind === "doc" && tabInput.docId && !docLookup.has(tabInput.docId)) {
      const cachedDoc = queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(tabInput.docId));
      if (cachedDoc) {
        resolvedTabInput = {
          ...tabInput,
          title: resolveDocumentDisplayTitle(cachedDoc, t("tabs.untitled")),
          kind: cachedDoc.kind,
        };
      }
    }

    if (tabInput.routeKind === "doc" && tabInput.docId && pathname.startsWith("/docs/")) {
      const { docId: pathDocId } = extractRouteEntityIds({ pathname });
      if (pathDocId && pathDocId !== tabInput.docId) return;
    }

    const store = useWorkspaceTabsStore.getState();
    const existingIndex = matchWorkspaceTab(store.tabs, resolvedTabInput);
    if (existingIndex >= 0) {
      syncRouteToActiveTab(resolvedTabInput, {
        historyTraversal: appHistory.isHistoryTraversal,
      });
      return;
    }

    const currentActiveTab = store.tabs.find((item) => item.id === store.activeTabId);
    if (
      !appHistory.isHistoryTraversal &&
      (resolvedTabInput.routeKind === "doc" || resolvedTabInput.routeKind === "doc-new") &&
      currentActiveTab &&
      ((currentActiveTab.routeKind === "doc" && currentActiveTab.docId && currentActiveTab.docId !== resolvedTabInput.docId) ||
        (currentActiveTab.routeKind === "doc-new" && resolvedTabInput.routeKind === "doc-new" && currentActiveTab.path !== resolvedTabInput.path))
    ) {
      openTab(resolvedTabInput, { inNewTab: true });
      return;
    }

    syncRouteToActiveTab(resolvedTabInput, {
      historyTraversal: appHistory.isHistoryTraversal,
    });
  }, [
    appHistory.isHistoryTraversal,
    docLookup,
    enabled,
    matches,
    openTab,
    pathname,
    queryClient,
    searchStr,
    syncRouteToActiveTab,
    t,
  ]);
}

function TabCloseUnsavedDialog(): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const prompt = useWorkspaceTabsStore((s) => s.pendingClosePrompt);
  const saving = useWorkspaceTabsStore((s) => s.pendingCloseSaving);
  const cancelPrompt = useWorkspaceTabsStore((s) => s.cancelPendingClosePrompt);
  const discardPrompt = useWorkspaceTabsStore((s) => s.discardPendingClosePrompt);
  const saveAndClosePrompt = useWorkspaceTabsStore((s) => s.saveAndClosePendingPrompt);

  if (!prompt) return null;

  return (
    <AlertDialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !saving) cancelPrompt();
      }}
      open
    >
      <AlertDialogPopup data-testid="tab-close-unsaved-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("document.unsavedDialogTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{prompt.confirmMessage}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button disabled={saving} onClick={cancelPrompt} variant="outline">
            {t("document.unsavedActionKeepEditing")}
          </Button>
          <Button disabled={saving} onClick={discardPrompt} variant="destructive-outline">
            {t("document.unsavedActionDiscard")}
          </Button>
          {prompt.hasSaveAndClose ? (
            <Button loading={saving} onClick={() => void saveAndClosePrompt()}>
              {t("document.unsavedActionSaveAndLeave")}
            </Button>
          ) : null}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

export function WorkspaceTabStrip({
  enabled,
  isDesktop,
  isTauriDesktop: isTauriDesktopProp,
  pathname,
  searchStr,
  onNavigatePath,
  onOpenCommandPalette,
}: WorkspaceTabStripProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const docsQuery = useActiveWorkspaceDocuments({ enabled });
  const tabs = useWorkspaceTabsStore((s) => s.tabs);
  const activeTabId = useWorkspaceTabsStore((s) => s.activeTabId);
  const closedTabs = useWorkspaceTabsStore((s) => s.closedTabs);
  const activateTab = useWorkspaceTabsStore((s) => s.activateTab);
  const requestCloseTab = useWorkspaceTabsStore((s) => s.requestCloseTab);
  const reopenLastClosedTab = useWorkspaceTabsStore((s) => s.reopenLastClosedTab);

  useEffect(() => {
    const unregisterHost = registerTabCloseDialogHost();
    const unregisterGuard = registerShellDirtyTabCloseGuard();
    return () => {
      unregisterHost();
      unregisterGuard();
    };
  }, []);

  const docLookup = useMemo(() => {
    const map = new Map<DocumentId, { readonly title: string; readonly kind: DocumentKind }>();
    for (const doc of docsQuery.allDocs) map.set(doc.id, { title: doc.title, kind: doc.kind });
    return map;
  }, [docsQuery.allDocs]);

  useWorkspaceTabRouteSync(enabled, pathname, searchStr, docLookup);

  const isTauriDesktop = isTauriDesktopProp ?? detectTauriRuntime() !== null;
  if (!isDesktop || !shouldShowWorkspaceTabStrip(enabled, tabs.length, isTauriDesktop)) {
    return <TabCloseUnsavedDialog />;
  }

  const currentFullPath = searchStr ? `${pathname}${searchStr}` : pathname;

  return (
    <>
      <Tabs
        className="hidden h-8 shrink-0 flex-row! items-center gap-1 border-b border-border/60 bg-muted/30 px-2 lg:flex print:hidden"
        data-testid="workspace-tab-strip"
        onValueChange={(id) => {
          const target = activateTab(id);
          if (target) onNavigatePath(target.path, { replace: true });
        }}
        value={activeTabId ?? ""}
      >
        <TabsList aria-label={t("tabs.enableLabel")} className="no-scrollbar min-w-0 flex-1 items-center gap-1 overflow-x-auto" scrollable variant="strip">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTabId;
            const displayTitle = resolveTabDisplayTitle(tab, tab.docId ? docLookup.get(tab.docId) : undefined, t);
            return (
              <TabsTab
                className={cn(
                  "group flex h-6 max-w-[200px] min-w-[96px] shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border pl-2 pr-7 text-xs transition-colors",
                  isActive ? "border-border/80 bg-background font-medium text-foreground shadow-2xs" : "border-transparent bg-transparent text-muted-foreground hover:bg-background/60 hover:text-foreground",
                )}
                closeLabel={t("tabs.closeTab")}
                key={tab.id}
                onClose={() => {
                  requestCloseTab(tab.id, {
                    currentPath: currentFullPath,
                    onNavigatePath: (nextPath) => onNavigatePath(nextPath, { replace: true }),
                  });
                }}
                onMouseDown={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    requestCloseTab(tab.id, {
                      currentPath: currentFullPath,
                      onNavigatePath: (nextPath) => onNavigatePath(nextPath, { replace: true }),
                    });
                  }
                }}
                title={displayTitle}
                value={tab.id}
              >
                {renderWorkspaceTabIcon(tab)}
                <span className="truncate">{displayTitle}</span>
              </TabsTab>
            );
          })}
        </TabsList>
        <div className="flex shrink-0 items-center gap-0.5 pl-1">
          {closedTabs.length > 0 ? (
            <Button
              aria-label={t("tabs.reopenClosedTab")}
              onClick={() => { const restored = reopenLastClosedTab(); if (restored) onNavigatePath(restored.path); }}
              size="icon-xs" title={t("tabs.reopenClosedTab")} variant="ghost"
            >
              <RotateCcwIcon className="size-3.5" />
            </Button>
          ) : null}
          <Button aria-label={t("tabs.newTab")} onClick={onOpenCommandPalette} size="icon-xs" title={t("tabs.newTab")} variant="ghost">
            <PlusIcon className="size-3.5" />
          </Button>
        </div>
      </Tabs>
      <TabCloseUnsavedDialog />
    </>
  );
}

export type { WorkspaceTabRouteKind };
