import {
  resolveDocumentDisplayTitle,
  safeDecodeUriComponent,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeDocuments } from "@inkade/sdk/react";
import { Button, cn, ListTreeIcon, Tabs, TabsList, TabsTab } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { AddIcon } from "@solar-icons/react/linear/add";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { ChatSquareLineIcon } from "@solar-icons/react/linear/chat-square-line";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { FileAddIcon } from "@solar-icons/react/linear/file-add";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { FolderTreeIcon } from "@solar-icons/react/linear/folder-tree";
import { InboxIcon } from "@solar-icons/react/linear/inbox";
import { PaperclipIcon } from "@solar-icons/react/linear/paperclip";
import { PlugCircleIcon } from "@solar-icons/react/linear/plug-circle";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import { SettingsIcon } from "@solar-icons/react/linear/settings";
import { ShareIcon } from "@solar-icons/react/linear/share";
import type React from "react";
import { useEffect, useMemo } from "react";
import {
  buildWorkspaceTabFromMatches,
  type WorkspaceTabTitleKey,
} from "../features/shell/route-meta.ts";
import {
  shouldShowWorkspaceTabStrip,
  useWorkspaceTabsStore,
  type WorkspaceTabItem,
  type WorkspaceTabRouteKind,
} from "../features/shell/workspace-tabs-store.ts";

export interface WorkspaceTabStripProps {
  readonly enabled: boolean;
  readonly isDesktop: boolean;
  readonly pathname: string;
  readonly searchStr: string;
  readonly onNavigatePath: (path: string) => void;
  readonly onOpenCommandPalette: () => void;
}

function renderTabIcon(tab: WorkspaceTabItem): React.ReactElement {
  switch (tab.routeKind) {
    case "daily":
      return <CalendarIcon className="size-3.5 shrink-0 opacity-70" />;
    case "tasks":
      return <CheckSquareIcon className="size-3.5 shrink-0 opacity-70" />;
    case "inbox":
      return <InboxIcon className="size-3.5 shrink-0 opacity-70" />;
    case "ask":
      return <ChatSquareLineIcon className="size-3.5 shrink-0 opacity-70" />;
    case "graph":
      return <ShareIcon className="size-3.5 shrink-0 opacity-70" />;
    case "library":
      return <FolderTreeIcon className="size-3.5 shrink-0 opacity-70" />;
    case "connect-ai":
      return <PlugCircleIcon className="size-3.5 shrink-0 opacity-70" />;
    case "settings":
      return <SettingsIcon className="size-3.5 shrink-0 opacity-70" />;
    case "doc-new":
      return <FileAddIcon className="size-3.5 shrink-0 opacity-75" />;
    case "doc":
      if (tab.kind === "outline") return <ListTreeIcon className="size-3.5 shrink-0 opacity-70" />;
      if (tab.kind === "clip") return <PaperclipIcon className="size-3.5 shrink-0 opacity-70" />;
      return <FileTextIcon className="size-3.5 shrink-0 opacity-70" />;
    default:
      return <FileTextIcon className="size-3.5 shrink-0 opacity-70" />;
  }
}

export function WorkspaceTabStrip({
  enabled,
  isDesktop,
  pathname,
  searchStr,
  onNavigatePath,
  onOpenCommandPalette,
}: WorkspaceTabStripProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const matches = useRouterState({ select: (s) => s.matches });
  const docsQuery = useInkadeDocuments({ limit: 300 }, { enabled });
  const tabs = useWorkspaceTabsStore((s) => s.tabs);
  const activeTabId = useWorkspaceTabsStore((s) => s.activeTabId);
  const closedTabs = useWorkspaceTabsStore((s) => s.closedTabs);
  const openTab = useWorkspaceTabsStore((s) => s.openTab);
  const syncRouteToActiveTab = useWorkspaceTabsStore((s) => s.syncRouteToActiveTab);
  const activateTab = useWorkspaceTabsStore((s) => s.activateTab);
  const closeTab = useWorkspaceTabsStore((s) => s.closeTab);
  const reopenLastClosedTab = useWorkspaceTabsStore((s) => s.reopenLastClosedTab);

  const docLookup = useMemo(() => {
    const map = new Map<DocumentId, { readonly title: string; readonly kind: DocumentKind }>();
    for (const doc of docsQuery.data ?? []) {
      map.set(doc.id, { title: doc.title, kind: doc.kind });
    }
    return map;
  }, [docsQuery.data]);

  useEffect(() => {
    if (!enabled) return;
    const translated = (key: WorkspaceTabTitleKey): string => t(key);
    const tabInput = buildWorkspaceTabFromMatches(matches, pathname, searchStr, translated, docLookup);
    if (!tabInput) return;

    let resolvedTabInput = tabInput;
    if (tabInput.routeKind === "doc" && tabInput.docId && !docLookup.has(tabInput.docId)) {
      const cachedDoc = queryClient.getQueryData<DocumentRecord>(
        inkadeQueryKeys.document(tabInput.docId),
      );
      if (cachedDoc) {
        resolvedTabInput = {
          ...tabInput,
          title: resolveDocumentDisplayTitle(cachedDoc, t("tabs.untitled")),
          kind: cachedDoc.kind,
        };
      }
    }

    // TanStack Router can expose a transient snapshot where location.pathname already
    // points at the next document while matches still carry the previous docId.
    // Syncing that would rewrite a tab with a mismatched (path, docId) pair, so skip
    // until the route snapshot is consistent.
    if (tabInput.routeKind === "doc" && tabInput.docId && pathname.startsWith("/docs/")) {
      const pathDocId = safeDecodeUriComponent(
        pathname.slice("/docs/".length).split("/")[0] ?? "",
      );
      if (pathDocId && pathDocId !== tabInput.docId) return;
    }

    const store = useWorkspaceTabsStore.getState();
    const resolvedBasePath = resolvedTabInput.path.split("?")[0] ?? resolvedTabInput.path;
    const existingTab = store.tabs.find(
      (item) =>
        item.path === resolvedTabInput.path ||
        (resolvedTabInput.routeKind === "doc" &&
          resolvedTabInput.docId &&
          item.docId === resolvedTabInput.docId) ||
        (resolvedTabInput.routeKind !== "doc" &&
          resolvedTabInput.routeKind !== "doc-new" &&
          resolvedTabInput.routeKind !== "other" &&
          (item.path.split("?")[0] ?? item.path) === resolvedBasePath),
    );
    if (existingTab) {
      syncRouteToActiveTab(resolvedTabInput);
      return;
    }

    const currentActiveTab = store.tabs.find((item) => item.id === store.activeTabId);
    if (
      (resolvedTabInput.routeKind === "doc" || resolvedTabInput.routeKind === "doc-new") &&
      currentActiveTab &&
      ((currentActiveTab.routeKind === "doc" &&
        currentActiveTab.docId &&
        currentActiveTab.docId !== resolvedTabInput.docId) ||
        (currentActiveTab.routeKind === "doc-new" &&
          resolvedTabInput.routeKind === "doc-new" &&
          currentActiveTab.path !== resolvedTabInput.path))
    ) {
      openTab(resolvedTabInput, { inNewTab: true });
      return;
    }

    syncRouteToActiveTab(resolvedTabInput);
  }, [docLookup, enabled, matches, openTab, pathname, queryClient, searchStr, syncRouteToActiveTab, t]);

  const showStrip = isDesktop && shouldShowWorkspaceTabStrip(enabled, tabs.length);
  if (!showStrip) {
    return null;
  }

  return (
    <Tabs
      className="hidden h-8 shrink-0 flex-row! items-center gap-1 border-b border-border/60 bg-muted/30 px-2 lg:flex print:hidden"
      data-testid="workspace-tab-strip"
      onValueChange={(id) => {
        const target = activateTab(id);
        if (target) {
          onNavigatePath(target.path);
        }
      }}
      value={activeTabId ?? ""}
    >
      <TabsList
        aria-label={t("tabs.enableLabel")}
        className="no-scrollbar min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        scrollable
        variant="strip"
      >
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const lookedUp = tab.docId ? docLookup.get(tab.docId) : undefined;
          const displayTitle =
            tab.routeKind === "doc" && lookedUp
              ? resolveDocumentDisplayTitle(lookedUp, t("tabs.untitled"))
              : tab.title.trim().length > 0
                ? tab.title
                : tab.routeKind === "doc-new"
                  ? t("tabs.newDraft")
                  : t("tabs.untitled");
          return (
            <TabsTab
              className={cn(
                "group flex h-6 max-w-[200px] min-w-[96px] shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border pl-2 pr-7 text-xs transition-colors",
                isActive
                  ? "border-border/80 bg-background font-medium text-foreground shadow-2xs"
                  : "border-transparent bg-transparent text-muted-foreground hover:bg-background/60 hover:text-foreground",
              )}
              closeLabel={t("tabs.closeTab")}
              key={tab.id}
              onClose={() => {
                const next = closeTab(tab.id);
                if (isActive && next) {
                  onNavigatePath(next.path);
                }
              }}
              onMouseDown={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  const next = closeTab(tab.id);
                  if (isActive && next) {
                    onNavigatePath(next.path);
                  }
                }
              }}
              title={displayTitle}
              value={tab.id}
            >
              {renderTabIcon(tab)}
              <span className="truncate">{displayTitle}</span>
            </TabsTab>
          );
        })}
      </TabsList>

      <div className="flex shrink-0 items-center gap-0.5 pl-1">
        {closedTabs.length > 0 ? (
          <Button
            aria-label={t("tabs.reopenClosedTab")}
            onClick={() => {
              const restored = reopenLastClosedTab();
              if (restored) {
                onNavigatePath(restored.path);
              }
            }}
            size="icon-xs"
            title={t("tabs.reopenClosedTab")}
            variant="ghost"
          >
            <RotateAnticlockwiseIcon className="size-3.5" />
          </Button>
        ) : null}

        <Button
          aria-label={t("tabs.newTab")}
          onClick={onOpenCommandPalette}
          size="icon-xs"
          title={t("tabs.newTab")}
          variant="ghost"
        >
          <AddIcon className="size-3.5" />
        </Button>
      </div>
    </Tabs>
  );
}

export type { WorkspaceTabRouteKind };
