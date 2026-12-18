import type { InkadeTranslationSchema } from "@inkade/i18n";

export type ShortcutLabelKey =
  | `settings.${keyof InkadeTranslationSchema["settings"]}`
  | `nav.${keyof InkadeTranslationSchema["nav"]}`
  | `tabs.${keyof InkadeTranslationSchema["tabs"]}`
  | `graph.${keyof InkadeTranslationSchema["graph"]}`;

export type ShortcutSurfaceGroup = "global" | "tabs-split" | "daily" | "inbox" | "tasks" | "library";
export type ShortcutSettingsCategory = "navigation" | "outliner" | "editor" | "review";

export interface WorkspaceShortcutSpec {
  readonly id: string;
  readonly surfaceGroup: ShortcutSurfaceGroup;
  readonly settingsCategory?: ShortcutSettingsCategory | undefined;
  readonly labelKey: ShortcutLabelKey;
  readonly settingsLabelKey?: ShortcutLabelKey | undefined;
  readonly keys: readonly string[];
  readonly chord: string;
  readonly tinykeysBinding?: string | undefined;
}

export const WORKSPACE_SHORTCUT_SPECS: readonly WorkspaceShortcutSpec[] = [
  { id: "cmd-k", surfaceGroup: "global", settingsCategory: "navigation", labelKey: "nav.shortcutCommandPalette", settingsLabelKey: "settings.shortcutCmdK", keys: ["⌘", "K"], chord: "⌘K", tinykeysBinding: "$mod+k" },
  { id: "quick-capture", surfaceGroup: "global", labelKey: "nav.shortcutQuickCapture", keys: ["C"], chord: "C", tinykeysBinding: "c" },
  { id: "open-shortcuts", surfaceGroup: "global", labelKey: "nav.shortcutOpenShortcuts", keys: ["?"], chord: "?" },
  { id: "cmd-dot", surfaceGroup: "global", settingsCategory: "navigation", labelKey: "nav.shortcutToggleInspector", settingsLabelKey: "settings.shortcutCmdDot", keys: ["⌘", "."], chord: "⌘.", tinykeysBinding: "$mod+." },
  { id: "toggle-sidebar", surfaceGroup: "global", labelKey: "nav.shortcutToggleSidebar", keys: ["⌘", "\\"], chord: "⌘\\", tinykeysBinding: "$mod+Backslash" },
  { id: "open-settings", surfaceGroup: "global", labelKey: "nav.shortcutOpenSettings", keys: ["⌘", ","], chord: "⌘,", tinykeysBinding: "$mod+Comma" },
  { id: "history-back", surfaceGroup: "global", settingsCategory: "navigation", labelKey: "nav.shortcutHistoryBack", settingsLabelKey: "nav.shortcutHistoryBack", keys: ["⌘", "["], chord: "⌘[", tinykeysBinding: "$mod+[" },
  { id: "history-forward", surfaceGroup: "global", settingsCategory: "navigation", labelKey: "nav.shortcutHistoryForward", settingsLabelKey: "nav.shortcutHistoryForward", keys: ["⌘", "]"], chord: "⌘]", tinykeysBinding: "$mod+]" },
  { id: "go-daily", surfaceGroup: "global", settingsCategory: "navigation", labelKey: "nav.shortcutGoDaily", settingsLabelKey: "settings.shortcutGoDaily", keys: ["G", "D"], chord: "G D", tinykeysBinding: "g d" },
  { id: "go-inbox", surfaceGroup: "global", settingsCategory: "navigation", labelKey: "nav.shortcutGoInbox", settingsLabelKey: "settings.shortcutGoInbox", keys: ["G", "I"], chord: "G I", tinykeysBinding: "g i" },
  { id: "go-tasks", surfaceGroup: "global", labelKey: "nav.shortcutGoTasks", keys: ["G", "K"], chord: "G K", tinykeysBinding: "g k" },
  { id: "go-projects", surfaceGroup: "global", settingsCategory: "navigation", labelKey: "nav.shortcutGoProjects", keys: ["G", "P"], chord: "G P", tinykeysBinding: "g p" },
  { id: "go-library", surfaceGroup: "global", settingsCategory: "navigation", labelKey: "nav.shortcutGoLibrary", settingsLabelKey: "settings.shortcutGoLibrary", keys: ["G", "L"], chord: "G L", tinykeysBinding: "g l" },
  { id: "go-graph", surfaceGroup: "global", settingsCategory: "navigation", labelKey: "graph.shortcutNav", settingsLabelKey: "graph.shortcutNav", keys: ["G", "G"], chord: "G G", tinykeysBinding: "g g" },
  { id: "esc-settings", surfaceGroup: "global", settingsCategory: "navigation", labelKey: "settings.shortcutEscSettings", settingsLabelKey: "settings.shortcutEscSettings", keys: ["Esc"], chord: "Esc" },
  { id: "tab-close", surfaceGroup: "tabs-split", settingsCategory: "navigation", labelKey: "tabs.shortcutCloseTab", keys: ["⌘", "W"], chord: "⌘W" },
  { id: "tab-reopen", surfaceGroup: "tabs-split", settingsCategory: "navigation", labelKey: "tabs.shortcutReopenTab", keys: ["⌘", "⇧", "T"], chord: "⌘⇧T" },
  { id: "tab-switch", surfaceGroup: "tabs-split", settingsCategory: "navigation", labelKey: "tabs.shortcutSwitchTab", keys: ["⌘", "1–9"], chord: "⌘1–9" },
  { id: "split-open", surfaceGroup: "tabs-split", settingsCategory: "navigation", labelKey: "tabs.shortcutSplitOpen", keys: ["⇧", "⏎"], chord: "⇧⏎" },
  { id: "daily-focus-rail", surfaceGroup: "daily", labelKey: "nav.shortcutDailyFocusRail", keys: ["⌘", "⇧", "B"], chord: "⌘⇧B" },
  { id: "daily-review-hunks", surfaceGroup: "daily", labelKey: "nav.shortcutReviewHunks", keys: ["[", "/", "]"], chord: "[ / ]" },
  { id: "outline-enter", surfaceGroup: "daily", settingsCategory: "outliner", labelKey: "settings.shortcutOutlineEnter", keys: ["Enter"], chord: "Enter" },
  { id: "outline-toggle-todo", surfaceGroup: "daily", settingsCategory: "outliner", labelKey: "nav.shortcutOutlineToggleTodo", keys: ["⌘", "↵"], chord: "⌘↵" },
  { id: "outline-tab", surfaceGroup: "daily", settingsCategory: "outliner", labelKey: "settings.shortcutOutlineTab", keys: ["Tab"], chord: "Tab" },
  { id: "outline-shift-tab", surfaceGroup: "daily", settingsCategory: "outliner", labelKey: "settings.shortcutOutlineShiftTab", keys: ["Shift", "Tab"], chord: "⇧Tab" },
  { id: "outline-slash", surfaceGroup: "daily", settingsCategory: "outliner", labelKey: "settings.shortcutOutlineSlash", keys: ["/"], chord: "/" },
  { id: "outline-wikilink", surfaceGroup: "daily", settingsCategory: "outliner", labelKey: "settings.shortcutOutlineWikilink", keys: ["[["], chord: "[[" },
  { id: "editor-toggle", surfaceGroup: "daily", settingsCategory: "editor", labelKey: "settings.shortcutToggleEdit", keys: ["E"], chord: "E" },
  { id: "editor-save", surfaceGroup: "daily", settingsCategory: "editor", labelKey: "settings.shortcutSaveDoc", keys: ["⌘", "S"], chord: "⌘S", tinykeysBinding: "$mod+s" },
  { id: "review-next", surfaceGroup: "inbox", settingsCategory: "review", labelKey: "settings.shortcutReviewNext", keys: ["J"], chord: "J" },
  { id: "review-prev", surfaceGroup: "inbox", settingsCategory: "review", labelKey: "settings.shortcutReviewPrev", keys: ["K"], chord: "K" },
  { id: "review-accept", surfaceGroup: "inbox", settingsCategory: "review", labelKey: "settings.shortcutReviewAccept", keys: ["Y"], chord: "Y" },
  { id: "review-reject", surfaceGroup: "inbox", settingsCategory: "review", labelKey: "settings.shortcutReviewReject", keys: ["N"], chord: "N" },
  { id: "review-rollback", surfaceGroup: "inbox", settingsCategory: "review", labelKey: "settings.shortcutReviewRollback", keys: ["Z"], chord: "Z" },
  { id: "inbox-approve", surfaceGroup: "inbox", labelKey: "nav.shortcutInboxApprove", keys: ["J", "/", "K", "Enter"], chord: "J / K · Enter" },
  { id: "inbox-snooze", surfaceGroup: "inbox", labelKey: "nav.shortcutInboxSnooze", keys: ["H"], chord: "H" },
  { id: "inbox-unread", surfaceGroup: "inbox", labelKey: "nav.shortcutInboxUnread", keys: ["U"], chord: "U" },
  { id: "inbox-convert-article", surfaceGroup: "inbox", labelKey: "nav.shortcutInboxConvertArticle", keys: ["A"], chord: "A" },
  { id: "inbox-dispatch", surfaceGroup: "inbox", labelKey: "nav.shortcutInboxDispatch", keys: ["D"], chord: "D" },
  { id: "inbox-dismiss", surfaceGroup: "inbox", labelKey: "nav.shortcutInboxDismiss", keys: ["E"], chord: "E" },
  { id: "inbox-trash", surfaceGroup: "inbox", labelKey: "nav.shortcutInboxTrash", keys: ["⌫"], chord: "⌫" },
  { id: "inbox-clear-read", surfaceGroup: "inbox", labelKey: "nav.shortcutInboxClearRead", keys: ["⇧", "⌫"], chord: "⇧⌫" },
  { id: "tasks-quick-add", surfaceGroup: "tasks", labelKey: "nav.shortcutTasksQuickAdd", keys: ["N"], chord: "N" },
  { id: "tasks-toggle-complete", surfaceGroup: "tasks", labelKey: "nav.shortcutTasksToggleComplete", keys: ["Space"], chord: "Space" },
  { id: "tasks-open-details", surfaceGroup: "tasks", labelKey: "nav.shortcutTasksOpenDetails", keys: ["⏎"], chord: "⏎" },
  { id: "tasks-when", surfaceGroup: "tasks", labelKey: "nav.shortcutTasksWhen", keys: ["S"], chord: "S" },
  { id: "tasks-dispatch", surfaceGroup: "tasks", labelKey: "nav.shortcutTasksDispatch", keys: ["D"], chord: "D" },
  { id: "library-open", surfaceGroup: "library", labelKey: "nav.shortcutLibraryOpen", keys: ["⏎"], chord: "⏎" },
  { id: "library-select-toggle", surfaceGroup: "library", labelKey: "nav.shortcutLibrarySelectToggle", keys: ["X"], chord: "X" },
  { id: "library-display-options", surfaceGroup: "library", labelKey: "nav.shortcutLibraryDisplayOptions", keys: ["⇧", "V"], chord: "⇧V" },
];

const SHORTCUT_CHORD_BY_ID = new Map(
  WORKSPACE_SHORTCUT_SPECS.map((spec) => [spec.id, spec.chord]),
);

/** Resolves the display chord for a registered shortcut id (empty string if unregistered). */
export function getWorkspaceShortcutChord(id: string): string {
  return SHORTCUT_CHORD_BY_ID.get(id) ?? "";
}
