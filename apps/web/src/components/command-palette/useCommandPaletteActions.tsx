import {
  type AdeThreadBinding,
  type DocumentId,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { SpaceIcon } from "@inkade/ui";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { ChatSquareCodeIcon } from "@solar-icons/react/linear/chat-square-code";
import { DownloadIcon } from "@solar-icons/react/linear/download";
import { FileAddIcon } from "@solar-icons/react/linear/file-add";
import { PanelRightCloseIcon } from "@solar-icons/react/linear/panel-right-close";
import { PanelRightIcon } from "@solar-icons/react/linear/panel-right";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { BoltIcon } from "@solar-icons/react/linear/bolt";
import { useMemo } from "react";
import { getTodayDailyDate, shiftDailyDate } from "../../features/shell/dates.ts";
import { useAccentPreset, useSurfaceTheme } from "../../features/shell/preferences-store.ts";
import type { ParsedSuperCommandQuery } from "../../features/shell/super-command-parser.ts";
import { WORKSPACE_NAV_ITEMS } from "../../features/shell/workspace-commands.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { SETTINGS_SECTION_REGISTRY } from "../../pages/settings/registry.ts";
import { getWorkspaceShortcutChord } from "../shell/route-meta-resolver.ts";
import {
  buildAppearanceCommandActions,
  buildCommandNavAction,
  buildContextualCommandActions,
  type CommandNavigateFn,
  type CommandTranslateFn,
} from "./command-action-builders.tsx";
import type { CommandPaletteAction, CommandPaletteGroup } from "./CommandPalette.tsx";

export interface UseCommandPaletteActionsOptions {
  readonly t: CommandTranslateFn;
  readonly navigate: CommandNavigateFn;
  readonly pathname: string;
  readonly effectiveTheme: "light" | "dark";
  readonly onToggleTheme: () => void;
  readonly onNewDocument: () => void;
  readonly onQuickCapture: () => void;
  readonly onOpenAskDrawer: () => void;
  readonly onRequestDailySerendipity: () => void;
  readonly todoQuickAddText: string | null;
  readonly detectedClipUrl: string | null;
  readonly parsedLive: ParsedSuperCommandQuery;
  readonly defaultArticleSpace: Space | null;
  readonly activeSpaces: readonly Space[];
  readonly waitingBindings: readonly AdeThreadBinding[];
  readonly docById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly searchIsFetching: boolean;
  readonly filteredSearchHitsCount: number;
  readonly filteredRecentDocsCount: number;
  readonly onCreateTodo: (text: string) => void;
  readonly onCreateArticle: (title: string) => void;
  readonly onExportZip: () => Promise<void>;
}

export function useCommandPaletteActions(options: UseCommandPaletteActionsOptions) {
  const { t, navigate, pathname, parsedLive, waitingBindings, docById } = options;
  const toggleInspector = useWorkspaceShellStore((s) => s.toggleInspector);
  const toggleRightRail = useWorkspaceShellStore((s) => s.toggleRightRail);
  const { surfaceTheme, setSurfaceTheme } = useSurfaceTheme();
  const { accent, setAccent } = useAccentPreset();
  const todayDate = getTodayDailyDate();
  const yesterdayDate = shiftDailyDate(todayDate, -1);
  const tomorrowDate = shiftDailyDate(todayDate, 1);

  const extraGroups = useMemo<CommandPaletteGroup[]>(() => {
    if (!parsedLive.waitingOnly || waitingBindings.length === 0) return [];
    const q = parsedLive.textQuery.toLowerCase();
    const matched = waitingBindings.filter(
      (b) => !q || b.title.toLowerCase().includes(q) || (b.lastSummary?.toLowerCase().includes(q) ?? false),
    );
    if (matched.length === 0) return [];
    return [{
      value: t("command.waitingThreadsGroup"),
      items: matched.slice(0, 6).map((b) => ({
        id: `waiting:${b.id}`,
        entryType: "action",
        label: b.title,
        action: {
          id: `waiting:${b.id}`,
          label: b.title,
          description: b.lastSummary ?? t("command.waitingThreadStatus"),
          shortcut: t("command.waitingThreadStatus"),
          icon: <ChatSquareCodeIcon className="size-4 text-amber-600 dark:text-warning" />,
          alwaysShow: true,
          onSelect: () => {
            const doc = docById.get(b.documentId);
            if (doc?.kind === "outline" && doc.dailyDate) {
              void navigate({ to: "/daily/$date", params: { date: doc.dailyDate }, search: b.nodeId ? { nodeId: b.nodeId } : {} });
            } else {
              void navigate({ to: "/docs/$docId", params: { docId: b.documentId } });
            }
          },
        },
      })),
    }];
  }, [docById, navigate, parsedLive.textQuery, parsedLive.waitingOnly, t, waitingBindings]);

  const actions = useMemo<CommandPaletteAction[]>(() => {
    const contextualActions = buildContextualCommandActions({ ...options, todayDate });
    const appearanceActions = buildAppearanceCommandActions({
      t,
      effectiveTheme: options.effectiveTheme,
      surfaceTheme,
      accent,
      setSurfaceTheme,
      setAccent,
      onToggleTheme: options.onToggleTheme,
    });

    const navActions = WORKSPACE_NAV_ITEMS.filter((item) => item.inCommandPalette).flatMap((item) => {
      const baseItem = buildCommandNavAction(item, t, navigate);
      if (item.id !== "daily") return [baseItem];
      const dailyItems: CommandPaletteAction[] = [
        baseItem,
        { id: "jump-yesterday", label: t("command.jumpYesterdayLabel"), description: t("command.jumpYesterdayDesc"), icon: <CalendarIcon className="size-4" />, keywords: ["yesterday", "daily", yesterdayDate], onSelect: () => void navigate({ to: "/daily/$date", params: { date: yesterdayDate } }) },
        { id: "jump-tomorrow", label: t("command.jumpTomorrowLabel"), description: t("command.jumpTomorrowDesc"), icon: <CalendarIcon className="size-4" />, keywords: ["tomorrow", "daily", tomorrowDate], onSelect: () => void navigate({ to: "/daily/$date", params: { date: tomorrowDate } }) },
      ];
      if (pathname.startsWith("/daily")) {
        dailyItems.push({ id: "toggle-focus-rail", label: t("command.toggleFocusRailLabel"), description: t("command.toggleFocusRailDesc"), shortcut: getWorkspaceShortcutChord("daily-focus-rail"), icon: <PanelRightCloseIcon className="size-4" />, keywords: ["focus", "rail", "kanban", "daily", "schedule"], onSelect: () => toggleRightRail("focus") });
      }
      dailyItems.push({ id: "open-daily-serendipity", label: t("command.openSerendipityLabel"), description: t("command.openSerendipityDesc"), icon: <CalendarIcon className="size-4 text-muted-foreground" />, keywords: ["serendipity", "review", "random", "notes", "daily"], onSelect: options.onRequestDailySerendipity });
      return dailyItems;
    });

    const utilityActions: CommandPaletteAction[] = [
      { id: "open-ask-drawer", label: t("command.openAskDrawerLabel"), description: t("command.openAskDrawerDesc"), shortcut: getWorkspaceShortcutChord("cmd-shift-j"), icon: <SparklesIcon className="size-4" />, keywords: ["ask", "ai", "rag", "search", "drawer", "question"], onSelect: options.onOpenAskDrawer },
      { id: "quick-capture", label: t("command.quickCaptureLabel"), description: t("command.quickCaptureDesc"), shortcut: getWorkspaceShortcutChord("quick-capture"), icon: <BoltIcon className="size-4" />, keywords: ["capture", "note", "quick"], onSelect: options.onQuickCapture },
      { id: "new-article", label: t("command.newArticleLabel"), description: t("command.newArticleDesc"), icon: <FileAddIcon className="size-4" />, keywords: ["new", "create", "article", "document"], onSelect: options.onNewDocument },
      { id: "toggle-inspector", label: t("command.toggleInspectorLabel"), description: t("command.toggleInspectorDesc"), shortcut: getWorkspaceShortcutChord("cmd-dot"), icon: <PanelRightIcon className="size-4" />, keywords: ["inspector", "backlinks", "revisions"], onSelect: toggleInspector },
      ...appearanceActions,
    ];

    const settingsSectionActions: CommandPaletteAction[] = SETTINGS_SECTION_REGISTRY.map((entry) => ({
      id: `go-settings-${entry.id}`,
      label: t(entry.labelKey),
      description: t(entry.descriptionKey),
      icon: <entry.Icon className="size-4" />,
      keywords: [...entry.keywords],
      onSelect: () => void navigate({ to: "/settings/$section", params: { section: entry.id } }),
    }));

    const exportAndSpaceActions: CommandPaletteAction[] = [
      { id: "export-zip", label: t("command.exportZipLabel"), description: t("command.exportZipDesc"), icon: <DownloadIcon className="size-4" />, keywords: ["export", "zip", "backup", "markdown"], onSelect: () => void options.onExportZip() },
      ...options.activeSpaces.map((space) => ({
        id: `go-space:${space.id}`,
        label: space.name,
        description: t("nav.spaces"),
        icon: <SpaceIcon color={space.color} icon={space.icon} size="sm" />,
        keywords: ["space", space.slug, space.name],
        onSelect: () => void navigate({ to: "/spaces/$spaceId", params: { spaceId: space.id } }),
      })),
    ];

    return [...contextualActions, ...navActions, ...utilityActions, ...settingsSectionActions, ...exportAndSpaceActions];
  }, [accent, navigate, options, pathname, setAccent, setSurfaceTheme, surfaceTheme, t, todayDate, toggleInspector, toggleRightRail, tomorrowDate, yesterdayDate]);

  return { extraGroups, actions };
}
