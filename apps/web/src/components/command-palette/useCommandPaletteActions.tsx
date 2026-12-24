import type { EffectiveTheme } from "@inkade/core";
import {
  SUPPORTED_LOCALES,
  type AdeThreadBinding,
  type DocumentId,
  type DocumentSummary,
  type ProjectRecord,
  type Space,
} from "@inkade/core";
import {
  BoltIcon,
  CalendarIcon,
  CalendarMarkIcon,
  DownloadIcon,
  FilePlusIcon,
  FolderKanbanIcon,
  PanelRightCloseIcon,
  PanelRightIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import { type InkadeLocale, useInkadeLocale } from "@inkade/i18n";
import { SpaceIcon } from "@inkade/ui";
import { useAppHotkeys, useDefaultHotkeysOptions } from "@tanstack/react-hotkeys";
import { useCallback, useMemo } from "react";
import { formatAppHotkeyChord, isAppHotkeyId } from "../../features/shell/app-hotkeys.ts";
import { getTodayDailyDate, shiftDailyDate } from "../../features/shell/dates.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useAccentPreset, useIconPackPreference, useSurfaceTheme, useUiSkinId } from "../../features/shell/preferences-store.ts";
import type { ParsedSuperCommandQuery } from "../../features/shell/super-command-parser.ts";
import { WORKSPACE_NAV_ITEMS } from "../../features/shell/workspace-commands.ts";
import {
  openRightRailWithMutualExclusion,
  useWorkspaceShellStore,
} from "../../features/shell/workspace-shell-store.ts";
import { SETTINGS_SECTION_REGISTRY } from "../../pages/settings/registry.ts";
import {
  buildAppearanceCommandActions,
  buildCommandNavAction,
  buildContextualCommandActions,
  buildPersonalPreferenceCommandActions,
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
  readonly effectiveTheme: EffectiveTheme;
  readonly onToggleTheme: () => void;
  readonly onNewDocument: () => void;
  readonly onQuickCapture: () => void;
  readonly onExportContextPack: () => void;
  readonly onRequestDailySerendipity: () => void;
  readonly todoQuickAddText: string | null;
  readonly detectedClipUrl: string | null;
  readonly isCommandMode?: boolean | undefined;
  readonly parsedLive: ParsedSuperCommandQuery;
  readonly defaultArticleSpace: Space | null;
  readonly activeSpaces: readonly Space[];
  readonly activeProjects?: readonly ProjectRecord[] | undefined;
  readonly waitingBindings: readonly AdeThreadBinding[];
  readonly docById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly searchIsFetching: boolean;
  readonly filteredSearchHitsCount: number;
  readonly filteredRecentDocsCount: number;
  readonly onCreateTodo: (text: string) => void;
  readonly onCreateArticle: (title: string) => void;
  readonly onExportZip: () => Promise<void>;
  readonly onOpenPreferences?: (() => void) | undefined;
  readonly onSwitchLanguage?: (() => void) | undefined;
}

function buildDailyNavActions(
  t: CommandTranslateFn,
  navigate: CommandNavigateFn,
  options: { readonly pathname: string; readonly yesterdayDate: string; readonly tomorrowDate: string; readonly onToggleFocusRail: () => void; readonly onRequestDailySerendipity: () => void; readonly resolveShortcut: (id: string) => string },
): CommandPaletteAction[] {
  const { pathname, yesterdayDate, tomorrowDate, resolveShortcut } = options;
  const items: CommandPaletteAction[] = [
    { id: "jump-yesterday", label: t("command.jumpYesterdayLabel"), description: t("command.jumpYesterdayDesc"), icon: <CalendarIcon className="size-4" />, keywords: ["yesterday", "daily", yesterdayDate], onSelect: () => void navigate({ to: "/daily/$date", params: { date: yesterdayDate } }) },
    { id: "jump-tomorrow", label: t("command.jumpTomorrowLabel"), description: t("command.jumpTomorrowDesc"), icon: <CalendarIcon className="size-4" />, keywords: ["tomorrow", "daily", tomorrowDate], onSelect: () => void navigate({ to: "/daily/$date", params: { date: tomorrowDate } }) },
  ];
  if (pathname.startsWith("/daily")) {
    const focusShortcut = resolveShortcut("daily-focus-rail");
    items.push({ id: "toggle-focus-rail", label: t("command.toggleFocusRailLabel"), description: t("command.toggleFocusRailDesc"), ...(focusShortcut ? { shortcut: focusShortcut } : {}), icon: <PanelRightCloseIcon className="size-4" />, keywords: ["focus", "rail", "kanban", "daily", "schedule"], onSelect: options.onToggleFocusRail });
  }
  items.push({ id: "open-daily-serendipity", label: t("command.openSerendipityLabel"), description: t("command.openSerendipityDesc"), icon: <CalendarIcon className="size-4 text-muted-foreground" />, keywords: ["serendipity", "review", "random", "notes", "daily"], onSelect: options.onRequestDailySerendipity });
  return items;
}

interface BuildCommandActionsListParams {
  readonly options: UseCommandPaletteActionsOptions;
  readonly todayDate: string;
  readonly yesterdayDate: string;
  readonly tomorrowDate: string;
  readonly surfaceTheme: ReturnType<typeof useSurfaceTheme>["surfaceTheme"];
  readonly accent: ReturnType<typeof useAccentPreset>["accent"];
  readonly uiSkinId: ReturnType<typeof useUiSkinId>["uiSkinId"];
  readonly iconPackPreference: ReturnType<typeof useIconPackPreference>["iconPackPreference"];
  readonly setSurfaceTheme: ReturnType<typeof useSurfaceTheme>["setSurfaceTheme"];
  readonly setAccent: ReturnType<typeof useAccentPreset>["setAccent"];
  readonly setUiSkinId: ReturnType<typeof useUiSkinId>["setUiSkinId"];
  readonly setIconPackPreference: ReturnType<typeof useIconPackPreference>["setIconPackPreference"];
  readonly documentActions: readonly CommandPaletteAction[];
  readonly toggleInspector: () => void;
  readonly toggleRightRail: (kind: "inspector" | "focus" | "toc") => void;
  readonly onOpenBriefings: () => void;
  readonly onOpenPreferences: () => void;
  readonly onSwitchLanguage: () => void;
  readonly onCustomizeSidebar: () => void;
  readonly resolveShortcut: (id: string) => string;
}

function buildCommandActionsList({
  options,
  todayDate,
  yesterdayDate,
  tomorrowDate,
  surfaceTheme,
  accent,
  uiSkinId,
  iconPackPreference,
  setSurfaceTheme,
  setAccent,
  setUiSkinId,
  setIconPackPreference,
  documentActions,
  toggleInspector,
  toggleRightRail,
  onOpenBriefings,
  onOpenPreferences,
  onSwitchLanguage,
  onCustomizeSidebar,
  resolveShortcut,
}: BuildCommandActionsListParams): CommandPaletteAction[] {
  const { t, navigate, pathname } = options;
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
    const baseItem = buildCommandNavAction(item, t, navigate, resolveShortcut);
    if (item.id !== "daily") return [baseItem];
    return [
      baseItem,
      ...buildDailyNavActions(t, navigate, {
        pathname,
        yesterdayDate,
        tomorrowDate,
        onToggleFocusRail: () => toggleRightRail("focus"),
        onRequestDailySerendipity: options.onRequestDailySerendipity,
        resolveShortcut,
      }),
    ];
  });

  const preferenceActions = buildPersonalPreferenceCommandActions({
    t,
    onOpenPreferences,
    onSwitchLanguage,
    onCustomizeSidebar,
    resolveShortcut,
  });

  const quickCaptureShortcut = resolveShortcut("quick-capture");
  const inspectorShortcut = resolveShortcut("cmd-dot");
  const utilityActions: CommandPaletteAction[] = [
    { id: "export-context-pack", label: t("command.exportContextPackLabel"), description: t("command.exportContextPackDesc"), icon: <SparklesIcon className="size-4" />, keywords: ["context", "pack", "ai", "claude", "chatgpt", "cursor", "export", "markdown"], onSelect: options.onExportContextPack },
    { id: "quick-capture", label: t("command.quickCaptureLabel"), description: t("command.quickCaptureDesc"), ...(quickCaptureShortcut ? { shortcut: quickCaptureShortcut } : {}), icon: <BoltIcon className="size-4" />, keywords: ["capture", "note", "quick"], onSelect: options.onQuickCapture },
    { id: "open-briefings", label: t("briefings.commandActionLabel"), description: t("briefings.commandActionDesc"), icon: <CalendarMarkIcon className="size-4" />, keywords: ["briefing", "schedule", "digest"], onSelect: onOpenBriefings },
    { id: "new-article", label: t("command.newArticleLabel"), description: t("command.newArticleDesc"), icon: <FilePlusIcon className="size-4" />, keywords: ["new", "create", "article", "document"], onSelect: options.onNewDocument },
    { id: "toggle-inspector", label: t("command.toggleInspectorLabel"), description: t("command.toggleInspectorDesc"), ...(inspectorShortcut ? { shortcut: inspectorShortcut } : {}), icon: <PanelRightIcon className="size-4" />, keywords: ["inspector", "backlinks", "revisions"], onSelect: toggleInspector },
    ...preferenceActions,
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
    ...(options.activeProjects ?? [])
      .filter((p) => p.archivedAt === null)
      .map((project) => ({
        id: `go-project:${project.id}`,
        label: project.name,
        description: project.keyPrefix,
        icon: <FolderKanbanIcon className="size-4" />,
        keywords: ["project", project.slug, project.keyPrefix, project.name],
        onSelect: () => void navigate({ to: "/projects/$projectId", params: { projectId: project.id } }),
      })),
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
}

export function useCommandPaletteActions(options: UseCommandPaletteActionsOptions) {
  const { t, navigate, parsedLive, waitingBindings, docById, onOpenPreferences, onSwitchLanguage } = options;
  const toggleInspector = useWorkspaceShellStore((s) => s.toggleInspector);
  const toggleRightRail = useCallback((kind: "inspector" | "focus" | "toc") => {
    const shell = useWorkspaceShellStore.getState();
    if (shell.activeRightRail === kind) {
      shell.setActiveRightRail(null);
      return;
    }
    openRightRailWithMutualExclusion(kind);
  }, []);
  const openSettingsModal = useWorkspaceShellStore((s) => s.openSettingsModal);
  const setBriefingsDialogOpen = useWorkspaceShellStore((s) => s.setBriefingsDialogOpen);
  const { locale, setLocale } = useInkadeLocale();
  const { surfaceTheme, setSurfaceTheme } = useSurfaceTheme();
  const { accent, setAccent } = useAccentPreset();
  const { uiSkinId, setUiSkinId } = useUiSkinId();
  const { iconPackPreference, setIconPackPreference } = useIconPackPreference();
  const appHotkeys = useAppHotkeys();
  const { platform } = useDefaultHotkeysOptions();
  const resolveShortcut = useCallback(
    (id: string) =>
      formatAppHotkeyChord(id, {
        platform,
        customHotkeys: isAppHotkeyId(id) ? { [id]: appHotkeys[id].hotkey } : undefined,
      }),
    [appHotkeys, platform],
  );
  const todayDate = getTodayDailyDate();
  const yesterdayDate = shiftDailyDate(todayDate, -1);
  const tomorrowDate = shiftDailyDate(todayDate, 1);

  const handleOpenPreferences = useCallback(() => {
    if (onOpenPreferences) {
      onOpenPreferences();
      return;
    }
    openSettingsModal("general");
  }, [onOpenPreferences, openSettingsModal]);

  const handleCustomizeSidebar = useCallback(() => {
    openSettingsModal("behavior");
  }, [openSettingsModal]);

  const handleOpenBriefings = useCallback(() => {
    setBriefingsDialogOpen(true);
  }, [setBriefingsDialogOpen]);

  const handleSwitchLanguage = useCallback(() => {
    if (onSwitchLanguage) {
      onSwitchLanguage();
      return;
    }
    const nextLocale: InkadeLocale = locale === SUPPORTED_LOCALES.byKey.ZhCn ? "en-US" : "zh-CN";
    setLocale(nextLocale, (result) => {
      if (!result.ok && !result.stale) {
        inkadeNotifier.error(t("settings.languageLoadFailed"));
      }
    });
  }, [locale, onSwitchLanguage, setLocale, t]);

  const extraGroups = useWaitingThreadsGroup({
    t, navigate, waitingOnly: parsedLive.waitingOnly, textQuery: parsedLive.textQuery, waitingBindings, docById,
  });
  const documentActions = useDocumentPaletteActions({
    t, docById, activeSpaces: options.activeSpaces,
  });

  const actions = useMemo<CommandPaletteAction[]>(
    () =>
      buildCommandActionsList({
        options,
        todayDate,
        yesterdayDate,
        tomorrowDate,
        surfaceTheme,
        accent,
        uiSkinId,
        iconPackPreference,
        setSurfaceTheme,
        setAccent,
        setUiSkinId,
        setIconPackPreference,
        documentActions,
        toggleInspector,
        toggleRightRail,
        onOpenBriefings: handleOpenBriefings,
        onOpenPreferences: handleOpenPreferences,
        onSwitchLanguage: handleSwitchLanguage,
        onCustomizeSidebar: handleCustomizeSidebar,
        resolveShortcut,
      }),
    [accent, documentActions, handleCustomizeSidebar, handleOpenBriefings, handleOpenPreferences, handleSwitchLanguage, iconPackPreference, options, resolveShortcut, setAccent, setIconPackPreference, setSurfaceTheme, setUiSkinId, surfaceTheme, todayDate, toggleInspector, toggleRightRail, tomorrowDate, uiSkinId, yesterdayDate],
  );

  return { extraGroups, actions };
}
