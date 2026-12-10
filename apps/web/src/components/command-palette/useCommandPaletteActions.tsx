import {
  type AdeThreadBinding,
  type DocumentId,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import {
  BoltIcon,
  CalendarIcon,
  DownloadIcon,
  FilePlusIcon,
  PanelRightCloseIcon,
  PanelRightIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import { SpaceIcon } from "@inkade/ui";
import { useMemo } from "react";
import { getTodayDailyDate, shiftDailyDate } from "../../features/shell/dates.ts";
import { useAccentPreset, useIconPackPreference, useSurfaceTheme, useUiSkinId } from "../../features/shell/preferences-store.ts";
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
import type { CommandPaletteAction } from "./CommandPalette.tsx";
import { useDocumentPaletteActions } from "./use-document-palette-actions.ts";
import { useWaitingThreadsGroup } from "./use-waiting-threads-group.tsx";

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

function buildDailyNavActions(
  t: CommandTranslateFn,
  navigate: CommandNavigateFn,
  options: { readonly pathname: string; readonly yesterdayDate: string; readonly tomorrowDate: string; readonly onToggleFocusRail: () => void; readonly onRequestDailySerendipity: () => void },
): CommandPaletteAction[] {
  const { pathname, yesterdayDate, tomorrowDate } = options;
  const items: CommandPaletteAction[] = [
    { id: "jump-yesterday", label: t("command.jumpYesterdayLabel"), description: t("command.jumpYesterdayDesc"), icon: <CalendarIcon className="size-4" />, keywords: ["yesterday", "daily", yesterdayDate], onSelect: () => void navigate({ to: "/daily/$date", params: { date: yesterdayDate } }) },
    { id: "jump-tomorrow", label: t("command.jumpTomorrowLabel"), description: t("command.jumpTomorrowDesc"), icon: <CalendarIcon className="size-4" />, keywords: ["tomorrow", "daily", tomorrowDate], onSelect: () => void navigate({ to: "/daily/$date", params: { date: tomorrowDate } }) },
  ];
  if (pathname.startsWith("/daily")) {
    items.push({ id: "toggle-focus-rail", label: t("command.toggleFocusRailLabel"), description: t("command.toggleFocusRailDesc"), shortcut: getWorkspaceShortcutChord("daily-focus-rail"), icon: <PanelRightCloseIcon className="size-4" />, keywords: ["focus", "rail", "kanban", "daily", "schedule"], onSelect: options.onToggleFocusRail });
  }
  items.push({ id: "open-daily-serendipity", label: t("command.openSerendipityLabel"), description: t("command.openSerendipityDesc"), icon: <CalendarIcon className="size-4 text-muted-foreground" />, keywords: ["serendipity", "review", "random", "notes", "daily"], onSelect: options.onRequestDailySerendipity });
  return items;
}

export function useCommandPaletteActions(options: UseCommandPaletteActionsOptions) {
  const { t, navigate, pathname, parsedLive, waitingBindings, docById } = options;
  const toggleInspector = useWorkspaceShellStore((s) => s.toggleInspector);
  const toggleRightRail = useWorkspaceShellStore((s) => s.toggleRightRail);
  const { surfaceTheme, setSurfaceTheme } = useSurfaceTheme();
  const { accent, setAccent } = useAccentPreset();
  const { uiSkinId, setUiSkinId } = useUiSkinId();
  const { iconPackPreference, setIconPackPreference } = useIconPackPreference();
  const todayDate = getTodayDailyDate();
  const yesterdayDate = shiftDailyDate(todayDate, -1);
  const tomorrowDate = shiftDailyDate(todayDate, 1);

  const extraGroups = useWaitingThreadsGroup({
    t, navigate, waitingOnly: parsedLive.waitingOnly, textQuery: parsedLive.textQuery, waitingBindings, docById,
  });
  const documentActions = useDocumentPaletteActions({
    t, docById, activeSpaces: options.activeSpaces, pathname,
  });

  const actions = useMemo<CommandPaletteAction[]>(() => {
    const contextualActions = buildContextualCommandActions({ ...options, todayDate });
    const appearanceActions = buildAppearanceCommandActions({
      t,
      effectiveTheme: options.effectiveTheme,
      surfaceTheme,
      accent,
      setSurfaceTheme,
      setAccent,
      skinId: uiSkinId,
      iconPackPreference,
      setSkinId: setUiSkinId,
      setIconPackPreference,
      onToggleTheme: options.onToggleTheme,
    });

    const navActions = WORKSPACE_NAV_ITEMS.filter((item) => item.inCommandPalette).flatMap((item) => {
      const baseItem = buildCommandNavAction(item, t, navigate);
      if (item.id !== "daily") return [baseItem];
      return [
        baseItem,
        ...buildDailyNavActions(t, navigate, {
          pathname,
          yesterdayDate,
          tomorrowDate,
          onToggleFocusRail: () => toggleRightRail("focus"),
          onRequestDailySerendipity: options.onRequestDailySerendipity,
        }),
      ];
    });

    const utilityActions: CommandPaletteAction[] = [
      { id: "open-ask-drawer", label: t("command.openAskDrawerLabel"), description: t("command.openAskDrawerDesc"), shortcut: getWorkspaceShortcutChord("cmd-shift-j"), icon: <SparklesIcon className="size-4" />, keywords: ["ask", "ai", "rag", "search", "drawer", "question"], onSelect: options.onOpenAskDrawer },
      { id: "quick-capture", label: t("command.quickCaptureLabel"), description: t("command.quickCaptureDesc"), shortcut: getWorkspaceShortcutChord("quick-capture"), icon: <BoltIcon className="size-4" />, keywords: ["capture", "note", "quick"], onSelect: options.onQuickCapture },
      { id: "new-article", label: t("command.newArticleLabel"), description: t("command.newArticleDesc"), icon: <FilePlusIcon className="size-4" />, keywords: ["new", "create", "article", "document"], onSelect: options.onNewDocument },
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

    return [
      ...documentActions,
      ...contextualActions,
      ...navActions,
      ...utilityActions,
      ...settingsSectionActions,
      ...exportAndSpaceActions,
    ];
  }, [accent, documentActions, iconPackPreference, navigate, options, pathname, setAccent, setIconPackPreference, setSurfaceTheme, setUiSkinId, surfaceTheme, t, todayDate, toggleInspector, toggleRightRail, tomorrowDate, uiSkinId, yesterdayDate]);

  return { extraGroups, actions };
}
