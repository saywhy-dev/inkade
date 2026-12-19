import type { InkadeTranslationSchema } from "@inkade/i18n";
import {
  defineAppHotkeys,
  detectPlatform,
  formatForDisplay,
  resolvePlatformHotkey,
  type AppHotkeyBinding,
  type Hotkey,
  type HotkeyPlatform,
} from "@tanstack/hotkeys";

export type ShortcutLabelKey =
  | `settings.${keyof InkadeTranslationSchema["settings"]}`
  | `nav.${keyof InkadeTranslationSchema["nav"]}`
  | `tabs.${keyof InkadeTranslationSchema["tabs"]}`
  | `graph.${keyof InkadeTranslationSchema["graph"]}`;

export type ShortcutSurfaceGroup =
  | "global"
  | "tabs-split"
  | "daily"
  | "agenda"
  | "inbox"
  | "tasks"
  | "library";

export type ShortcutSettingsCategory =
  | "navigation"
  | "outliner"
  | "editor"
  | "review";

export interface ShortcutHintSpec {
  readonly id: string;
  readonly hotkey: Hotkey | "[ / ]" | "[[";
  readonly labelKey: ShortcutLabelKey;
  readonly settingsLabelKey?: ShortcutLabelKey | undefined;
  readonly surfaceGroup: ShortcutSurfaceGroup;
  readonly settingsCategory?: ShortcutSettingsCategory | undefined;
}

declare module "@tanstack/hotkeys" {
  interface HotkeyMeta {
    readonly labelKey?: ShortcutLabelKey | undefined;
    readonly settingsLabelKey?: ShortcutLabelKey | undefined;
    readonly surfaceGroup?: ShortcutSurfaceGroup | undefined;
    readonly settingsCategory?: ShortcutSettingsCategory | undefined;
  }
}

export const APP_HOTKEYS = defineAppHotkeys({
  // Shell (always-on; allowed across overlays)
  "cmd-k": {
    hotkey: "Mod+K",
    scope: "shell",
    meta: {
      name: "Command palette",
      group: "global",
      labelKey: "nav.shortcutCommandPalette",
      settingsLabelKey: "settings.shortcutCmdK",
      surfaceGroup: "global",
      settingsCategory: "navigation",
    },
  },
  "toggle-sidebar": {
    hotkey: "Mod+\\",
    scope: "shell",
    meta: {
      name: "Toggle sidebar",
      group: "global",
      labelKey: "nav.shortcutToggleSidebar",
      surfaceGroup: "global",
    },
  },
  "open-settings": {
    hotkey: "Mod+,",
    scope: "shell",
    meta: {
      name: "Open settings",
      group: "global",
      labelKey: "nav.shortcutOpenSettings",
      surfaceGroup: "global",
    },
  },
  "editor-save": {
    hotkey: "Mod+S",
    scope: "shell",
    meta: {
      name: "Save document",
      group: "daily",
      labelKey: "settings.shortcutSaveDoc",
      surfaceGroup: "daily",
      settingsCategory: "editor",
    },
  },
  "open-shortcuts": {
    hotkey: "Mod+/",
    scope: "shell",
    meta: {
      name: "Toggle shortcuts drawer (chord)",
      group: "global",
      labelKey: "nav.shortcutOpenShortcutsMod",
      surfaceGroup: "global",
    },
  },
  "cmd-dot": {
    hotkey: "Mod+.",
    scope: "shell",
    meta: {
      name: "Toggle inspector",
      group: "global",
      labelKey: "nav.shortcutToggleInspector",
      settingsLabelKey: "settings.shortcutCmdDot",
      surfaceGroup: "global",
      settingsCategory: "navigation",
    },
  },

  // Tauri desktop tabs (enabled only in Tauri desktop with tabs)
  "tab-close": {
    hotkey: "Mod+W",
    scope: "shell-tabs",
    meta: {
      name: "Close tab",
      group: "tabs-split",
      labelKey: "tabs.shortcutCloseTab",
      surfaceGroup: "tabs-split",
      settingsCategory: "navigation",
    },
  },
  "tab-reopen": {
    hotkey: "Mod+Shift+T",
    scope: "shell-tabs",
    meta: {
      name: "Reopen closed tab",
      group: "tabs-split",
      labelKey: "tabs.shortcutReopenTab",
      surfaceGroup: "tabs-split",
      settingsCategory: "navigation",
    },
  },
  "tab-switch-1": { hotkey: "Mod+1", scope: "shell-tabs", meta: { name: "Tab 1", group: "tabs-split", labelKey: "tabs.shortcutSwitchTab", surfaceGroup: "tabs-split", settingsCategory: "navigation" } },
  "tab-switch-2": { hotkey: "Mod+2", scope: "shell-tabs", meta: { name: "Tab 2", group: "tabs-split", labelKey: "tabs.shortcutSwitchTab", surfaceGroup: "tabs-split", settingsCategory: "navigation" } },
  "tab-switch-3": { hotkey: "Mod+3", scope: "shell-tabs", meta: { name: "Tab 3", group: "tabs-split", labelKey: "tabs.shortcutSwitchTab", surfaceGroup: "tabs-split", settingsCategory: "navigation" } },
  "tab-switch-4": { hotkey: "Mod+4", scope: "shell-tabs", meta: { name: "Tab 4", group: "tabs-split", labelKey: "tabs.shortcutSwitchTab", surfaceGroup: "tabs-split", settingsCategory: "navigation" } },
  "tab-switch-5": { hotkey: "Mod+5", scope: "shell-tabs", meta: { name: "Tab 5", group: "tabs-split", labelKey: "tabs.shortcutSwitchTab", surfaceGroup: "tabs-split", settingsCategory: "navigation" } },
  "tab-switch-6": { hotkey: "Mod+6", scope: "shell-tabs", meta: { name: "Tab 6", group: "tabs-split", labelKey: "tabs.shortcutSwitchTab", surfaceGroup: "tabs-split", settingsCategory: "navigation" } },
  "tab-switch-7": { hotkey: "Mod+7", scope: "shell-tabs", meta: { name: "Tab 7", group: "tabs-split", labelKey: "tabs.shortcutSwitchTab", surfaceGroup: "tabs-split", settingsCategory: "navigation" } },
  "tab-switch-8": { hotkey: "Mod+8", scope: "shell-tabs", meta: { name: "Tab 8", group: "tabs-split", labelKey: "tabs.shortcutSwitchTab", surfaceGroup: "tabs-split", settingsCategory: "navigation" } },
  "tab-switch-9": { hotkey: "Mod+9", scope: "shell-tabs", meta: { name: "Tab 9", group: "tabs-split", labelKey: "tabs.shortcutSwitchTab", surfaceGroup: "tabs-split", settingsCategory: "navigation" } },

  // Workspace (guarded by overlay & editable)
  "quick-capture": {
    hotkey: "C",
    scope: "workspace",
    meta: {
      name: "Quick capture",
      group: "global",
      labelKey: "nav.shortcutQuickCapture",
      surfaceGroup: "global",
    },
  },
  "open-shortcuts-help": {
    hotkey: "?",
    scope: "workspace",
    meta: {
      name: "Open keyboard shortcuts",
      group: "global",
      labelKey: "nav.shortcutOpenShortcuts",
      surfaceGroup: "global",
    },
  },
  "history-back": {
    hotkey: "Mod+[",
    scope: "workspace",
    meta: {
      name: "History back",
      group: "global",
      labelKey: "nav.shortcutHistoryBack",
      settingsLabelKey: "nav.shortcutHistoryBack",
      surfaceGroup: "global",
      settingsCategory: "navigation",
    },
  },
  "history-back-alt": {
    hotkey: "Alt+ArrowLeft",
    scope: "workspace",
    meta: {
      name: "History back (alt)",
      group: "global",
      labelKey: "nav.shortcutHistoryBackAlt",
      surfaceGroup: "global",
      settingsCategory: "navigation",
    },
  },
  "history-forward": {
    hotkey: "Mod+]",
    scope: "workspace",
    meta: {
      name: "History forward",
      group: "global",
      labelKey: "nav.shortcutHistoryForward",
      settingsLabelKey: "nav.shortcutHistoryForward",
      surfaceGroup: "global",
      settingsCategory: "navigation",
    },
  },
  "history-forward-alt": {
    hotkey: "Alt+ArrowRight",
    scope: "workspace",
    meta: {
      name: "History forward (alt)",
      group: "global",
      labelKey: "nav.shortcutHistoryForwardAlt",
      surfaceGroup: "global",
      settingsCategory: "navigation",
    },
  },
  "go-daily": {
    hotkey: ["G", "D"],
    scope: "workspace",
    options: { timeout: 1000 },
    meta: {
      name: "Go to Daily",
      group: "global",
      labelKey: "nav.shortcutGoDaily",
      settingsLabelKey: "settings.shortcutGoDaily",
      surfaceGroup: "global",
      settingsCategory: "navigation",
    },
  },
  "go-inbox": {
    hotkey: ["G", "I"],
    scope: "workspace",
    options: { timeout: 1000 },
    meta: {
      name: "Go to Inbox",
      group: "global",
      labelKey: "nav.shortcutGoInbox",
      settingsLabelKey: "settings.shortcutGoInbox",
      surfaceGroup: "global",
      settingsCategory: "navigation",
    },
  },
  "go-tasks": {
    hotkey: ["G", "K"],
    scope: "workspace",
    options: { timeout: 1000 },
    meta: {
      name: "Go to Tasks",
      group: "global",
      labelKey: "nav.shortcutGoTasks",
      surfaceGroup: "global",
    },
  },
  "go-projects": {
    hotkey: ["G", "P"],
    scope: "workspace",
    options: { timeout: 1000 },
    meta: {
      name: "Go to Projects",
      group: "global",
      labelKey: "nav.shortcutGoProjects",
      surfaceGroup: "global",
    },
  },
  "go-library": {
    hotkey: ["G", "L"],
    scope: "workspace",
    options: { timeout: 1000 },
    meta: {
      name: "Go to Library",
      group: "global",
      labelKey: "nav.shortcutGoLibrary",
      settingsLabelKey: "settings.shortcutGoLibrary",
      surfaceGroup: "global",
      settingsCategory: "navigation",
    },
  },
  "go-graph": {
    hotkey: ["G", "G"],
    scope: "workspace",
    options: { timeout: 1000 },
    meta: {
      name: "Go to Graph",
      group: "global",
      labelKey: "graph.shortcutNav",
      settingsLabelKey: "graph.shortcutNav",
      surfaceGroup: "global",
      settingsCategory: "navigation",
    },
  },
  "workspace-search-focus": {
    hotkey: "/",
    scope: "workspace",
    meta: {
      name: "Focus list search",
      group: "global",
      labelKey: "nav.shortcutWorkspaceSearchFocus",
      surfaceGroup: "global",
    },
  },

  // Daily
  "daily-focus-rail": {
    hotkey: "Mod+Shift+B",
    scope: "view:daily",
    meta: {
      name: "Toggle focus rail",
      group: "daily",
      labelKey: "nav.shortcutDailyFocusRail",
      surfaceGroup: "daily",
    },
  },
  "daily-prev-day": {
    hotkey: "[",
    scope: "view:daily",
    meta: {
      name: "Previous day",
      group: "daily",
      labelKey: "nav.shortcutDailyPrevDay",
      surfaceGroup: "daily",
    },
  },
  "daily-next-day": {
    hotkey: "]",
    scope: "view:daily",
    meta: {
      name: "Next day",
      group: "daily",
      labelKey: "nav.shortcutDailyNextDay",
      surfaceGroup: "daily",
    },
  },

  // Document edit mode (split IDs for main vs SidePeek)
  "editor-toggle": {
    hotkey: "E",
    scope: "view:docs",
    meta: {
      name: "Toggle edit mode",
      group: "daily",
      labelKey: "settings.shortcutToggleEdit",
      surfaceGroup: "daily",
      settingsCategory: "editor",
    },
  },
  "editor-toggle-peek": {
    hotkey: "E",
    scope: "peek",
    meta: {
      name: "Toggle side peek edit mode",
      group: "daily",
      labelKey: "nav.shortcutEditorTogglePeek",
      surfaceGroup: "daily",
      settingsCategory: "editor",
    },
  },

  // Agenda
  "agenda-view-day": { hotkey: "D", scope: "view:agenda", meta: { name: "Day view", group: "agenda", labelKey: "nav.shortcutAgendaViewDay", surfaceGroup: "agenda" } },
  "agenda-view-3day": { hotkey: "3", scope: "view:agenda", meta: { name: "3-day view", group: "agenda", labelKey: "nav.shortcutAgendaViewThreeDay", surfaceGroup: "agenda" } },
  "agenda-view-workweek": { hotkey: "5", scope: "view:agenda", meta: { name: "Work week view", group: "agenda", labelKey: "nav.shortcutAgendaViewWorkWeek", surfaceGroup: "agenda" } },
  "agenda-view-week": { hotkey: "W", scope: "view:agenda", meta: { name: "Week view", group: "agenda", labelKey: "nav.shortcutAgendaViewWeek", surfaceGroup: "agenda" } },
  "agenda-view-month": { hotkey: "M", scope: "view:agenda", meta: { name: "Month view", group: "agenda", labelKey: "nav.shortcutAgendaViewMonth", surfaceGroup: "agenda" } },
  "agenda-view-list": { hotkey: "A", scope: "view:agenda", meta: { name: "List view", group: "agenda", labelKey: "nav.shortcutAgendaViewList", surfaceGroup: "agenda" } },
  "agenda-today": { hotkey: "T", scope: "view:agenda", meta: { name: "Today", group: "agenda", labelKey: "nav.shortcutAgendaToday", surfaceGroup: "agenda" } },
  "agenda-prev": { hotkey: "ArrowLeft", scope: "view:agenda", meta: { name: "Previous period", group: "agenda", labelKey: "nav.shortcutAgendaPrev", surfaceGroup: "agenda" } },
  "agenda-next": { hotkey: "ArrowRight", scope: "view:agenda", meta: { name: "Next period", group: "agenda", labelKey: "nav.shortcutAgendaNext", surfaceGroup: "agenda" } },
  "agenda-create": { hotkey: "C", scope: "view:agenda", meta: { name: "New event", group: "agenda", labelKey: "nav.shortcutAgendaCreate", surfaceGroup: "agenda" } },
  "agenda-undo": { hotkey: "Mod+Z", scope: "view:agenda", meta: { name: "Undo agenda action", group: "agenda", labelKey: "nav.shortcutAgendaUndo", surfaceGroup: "agenda" } },

  // Tasks list
  "tasks-quick-add": { hotkey: "N", scope: "view:tasks", meta: { name: "Quick add task", group: "tasks", labelKey: "nav.shortcutTasksQuickAdd", surfaceGroup: "tasks" } },
  "tasks-toggle-complete": { hotkey: "Space", scope: "view:tasks", meta: { name: "Toggle task complete", group: "tasks", labelKey: "nav.shortcutTasksToggleComplete", surfaceGroup: "tasks" } },
  "tasks-select-toggle": { hotkey: "X", scope: "view:tasks", meta: { name: "Toggle batch selection", group: "tasks", labelKey: "nav.shortcutTasksSelectToggle", surfaceGroup: "tasks" } },
  "tasks-open-details": { hotkey: "Enter", scope: "view:tasks", meta: { name: "Open task details", group: "tasks", labelKey: "nav.shortcutTasksOpenDetails", surfaceGroup: "tasks" } },
  "tasks-when": { hotkey: "S", scope: "view:tasks", meta: { name: "Reschedule task", group: "tasks", labelKey: "nav.shortcutTasksWhen", surfaceGroup: "tasks" } },
  "tasks-dispatch": { hotkey: "D", scope: "view:tasks", meta: { name: "Dispatch task", group: "tasks", labelKey: "nav.shortcutTasksDispatch", surfaceGroup: "tasks" } },
  "tasks-next": { hotkey: "J", scope: "view:tasks", meta: { name: "Next task", group: "tasks", labelKey: "nav.shortcutTasksNext", surfaceGroup: "tasks" } },
  "tasks-prev": { hotkey: "K", scope: "view:tasks", meta: { name: "Previous task", group: "tasks", labelKey: "nav.shortcutTasksPrev", surfaceGroup: "tasks" } },
  "tasks-clear-selection": { hotkey: "Escape", scope: "view:tasks", meta: { name: "Clear selection", group: "tasks", labelKey: "nav.shortcutTasksClearSelection", surfaceGroup: "tasks" } },
  "tasks-priority": { hotkey: "P", scope: "view:tasks", meta: { name: "Set priority", group: "tasks", labelKey: "nav.shortcutTasksPriority", surfaceGroup: "tasks" } },

  // Library
  "library-open": { hotkey: "Enter", scope: "view:library", meta: { name: "Open document", group: "library", labelKey: "nav.shortcutLibraryOpen", surfaceGroup: "library" } },
  "library-select-toggle": { hotkey: "X", scope: "view:library", meta: { name: "Toggle selection", group: "library", labelKey: "nav.shortcutLibrarySelectToggle", surfaceGroup: "library" } },
  "library-display-options": { hotkey: "Shift+V", scope: "view:library", meta: { name: "Display options", group: "library", labelKey: "nav.shortcutLibraryDisplayOptions", surfaceGroup: "library" } },
  "library-next": { hotkey: "J", scope: "view:library", meta: { name: "Next item", group: "library", labelKey: "nav.shortcutLibraryNext", surfaceGroup: "library" } },
  "library-prev": { hotkey: "K", scope: "view:library", meta: { name: "Previous item", group: "library", labelKey: "nav.shortcutLibraryPrev", surfaceGroup: "library" } },
  "library-clear-selection": { hotkey: "Escape", scope: "view:library", meta: { name: "Clear selection", group: "library", labelKey: "nav.shortcutLibraryClearSelection", surfaceGroup: "library" } },

  // Inbox
  "inbox-next": { hotkey: "J", scope: "view:inbox", meta: { name: "Next inbox item", group: "inbox", labelKey: "nav.shortcutInboxNext", surfaceGroup: "inbox" } },
  "inbox-prev": { hotkey: "K", scope: "view:inbox", meta: { name: "Previous inbox item", group: "inbox", labelKey: "nav.shortcutInboxPrev", surfaceGroup: "inbox" } },
  "inbox-move": { hotkey: "M", scope: "view:inbox", meta: { name: "Move to Space", group: "inbox", labelKey: "nav.shortcutInboxMove", surfaceGroup: "inbox" } },
  "inbox-snooze": { hotkey: "H", scope: "view:inbox", meta: { name: "Snooze", group: "inbox", labelKey: "nav.shortcutInboxSnooze", surfaceGroup: "inbox" } },
  "inbox-unread": { hotkey: "U", scope: "view:inbox", meta: { name: "Toggle unread", group: "inbox", labelKey: "nav.shortcutInboxUnread", surfaceGroup: "inbox" } },
  "inbox-convert-article": { hotkey: "A", scope: "view:inbox", meta: { name: "Convert to article", group: "inbox", labelKey: "nav.shortcutInboxConvertArticle", surfaceGroup: "inbox" } },
  "inbox-dispatch": { hotkey: "D", scope: "view:inbox", meta: { name: "Dispatch inbox item", group: "inbox", labelKey: "nav.shortcutInboxDispatch", surfaceGroup: "inbox" } },
  "inbox-dismiss": { hotkey: "E", scope: "view:inbox", meta: { name: "Archive inbox item", group: "inbox", labelKey: "nav.shortcutInboxDismiss", surfaceGroup: "inbox" } },
  "inbox-trash": { hotkey: "Backspace", scope: "view:inbox", meta: { name: "Trash inbox clip", group: "inbox", labelKey: "nav.shortcutInboxTrash", surfaceGroup: "inbox" } },
  "inbox-clear-read": { hotkey: "Shift+Backspace", scope: "view:inbox", meta: { name: "Clear read", group: "inbox", labelKey: "nav.shortcutInboxClearRead", surfaceGroup: "inbox" } },
});

declare module "@tanstack/hotkeys" {
  interface Register {
    appHotkeys: typeof APP_HOTKEYS;
  }
}

export type AppHotkeyId = keyof typeof APP_HOTKEYS;

export const EDITOR_AND_NATIVE_SHORTCUT_HINTS: readonly ShortcutHintSpec[] = [
  { id: "outline-enter", hotkey: "Enter", labelKey: "settings.shortcutOutlineEnter", surfaceGroup: "daily", settingsCategory: "outliner" },
  { id: "outline-toggle-todo", hotkey: "Mod+Enter", labelKey: "nav.shortcutOutlineToggleTodo", surfaceGroup: "daily", settingsCategory: "outliner" },
  { id: "outline-tab", hotkey: "Tab", labelKey: "settings.shortcutOutlineTab", surfaceGroup: "daily", settingsCategory: "outliner" },
  { id: "outline-shift-tab", hotkey: "Shift+Tab", labelKey: "settings.shortcutOutlineShiftTab", surfaceGroup: "daily", settingsCategory: "outliner" },
  { id: "outline-slash", hotkey: "/", labelKey: "settings.shortcutOutlineSlash", surfaceGroup: "daily", settingsCategory: "outliner" },
  { id: "outline-wikilink", hotkey: "[[", labelKey: "settings.shortcutOutlineWikilink", surfaceGroup: "daily", settingsCategory: "outliner" },
  { id: "editor-review-hunks", hotkey: "[ / ]", labelKey: "nav.shortcutReviewHunks", surfaceGroup: "daily", settingsCategory: "review" },
  { id: "review-next", hotkey: "J", labelKey: "settings.shortcutReviewNext", surfaceGroup: "inbox", settingsCategory: "review" },
  { id: "review-prev", hotkey: "K", labelKey: "settings.shortcutReviewPrev", surfaceGroup: "inbox", settingsCategory: "review" },
  { id: "review-accept", hotkey: "Y", labelKey: "settings.shortcutReviewAccept", surfaceGroup: "inbox", settingsCategory: "review" },
  { id: "review-reject", hotkey: "N", labelKey: "settings.shortcutReviewReject", surfaceGroup: "inbox", settingsCategory: "review" },
  { id: "review-rollback", hotkey: "Z", labelKey: "settings.shortcutReviewRollback", surfaceGroup: "inbox", settingsCategory: "review" },
  { id: "split-open", hotkey: "Shift+Enter", labelKey: "tabs.shortcutSplitOpen", surfaceGroup: "tabs-split", settingsCategory: "navigation" },
  { id: "esc-settings", hotkey: "Escape", labelKey: "settings.shortcutEscSettings", surfaceGroup: "global", settingsCategory: "navigation" },
  { id: "inbox-approve", hotkey: "1", labelKey: "nav.shortcutInboxApprove", surfaceGroup: "inbox" },
];

const HINT_BY_ID = new Map(EDITOR_AND_NATIVE_SHORTCUT_HINTS.map((hint) => [hint.id, hint]));

export function isAppHotkeyId(id: string): id is AppHotkeyId {
  return Object.prototype.hasOwnProperty.call(APP_HOTKEYS, id);
}

export function formatShortcutHintDisplay(
  hotkey: ShortcutHintSpec["hotkey"],
  platform: HotkeyPlatform | undefined,
): string {
  if (hotkey === "[ / ]" || hotkey === "[[") return hotkey;
  const effectivePlatform = platform ?? detectPlatform();
  return formatForDisplay(hotkey, {
    platform: effectivePlatform,
    separatorToken: effectivePlatform === "mac" ? "" : "+",
  });
}

export function formatAppHotkeyChord(
  id: string,
  options?: {
    readonly platform?: HotkeyPlatform | undefined;
    readonly customHotkeys?: Readonly<Record<string, AppHotkeyBinding | undefined>> | undefined;
  },
): string {
  const effectivePlatform = options?.platform ?? detectPlatform();
  if (isAppHotkeyId(id)) {
    const override = options?.customHotkeys?.[id];
    const rawBinding = override !== undefined ? override : APP_HOTKEYS[id].hotkey;
    const binding = resolvePlatformHotkey(rawBinding, effectivePlatform);
    if (!binding) return "";
    return formatForDisplay(binding, {
      platform: effectivePlatform,
      separatorToken: effectivePlatform === "mac" ? "" : "+",
    });
  }
  const hint = HINT_BY_ID.get(id);
  if (!hint) return "";
  if (id === "inbox-approve") return "1–N";
  return formatShortcutHintDisplay(hint.hotkey, effectivePlatform);
}
