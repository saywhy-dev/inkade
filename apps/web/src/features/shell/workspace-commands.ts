import type { InkadeTranslationSchema } from "@inkade/i18n";
import type { PersistedPaneId } from "./preferences-store.ts";

export interface PaneWidthSpec {
  readonly defaultWidth: number;
  readonly minWidth: number;
  readonly maxWidth: number;
}

/**
 * Single source of truth for resizable pane geometry across AuthGate skeletons,
 * AppShell, WorkspaceLayout, and feature MasterListPane wrappers.
 */
export const PANE_WIDTH_BOUNDS: Readonly<Record<PersistedPaneId, PaneWidthSpec>> = {
  sidebar: { defaultWidth: 244, minWidth: 224, maxWidth: 320 },
  inspector: { defaultWidth: 336, minWidth: 300, maxWidth: 460 },
  libraryList: { defaultWidth: 320, minWidth: 260, maxWidth: 420 },
  inboxList: { defaultWidth: 340, minWidth: 280, maxWidth: 440 },
  threadsList: { defaultWidth: 340, minWidth: 280, maxWidth: 440 },
};

export type WorkspaceNavIconKey =
  | "daily"
  | "tasks"
  | "inbox"
  | "library"
  | "threads"
  | "ask"
  | "graph"
  | "connect"
  | "trash"
  | "settings"
  | "space"
  | "document";

export type WorkspaceNavLabelKey =
  | `nav.${keyof InkadeTranslationSchema["nav"]}`
  | `graph.${keyof InkadeTranslationSchema["graph"]}`
  | "common.settings";

export type WorkspaceNavId =
  | "daily"
  | "tasks"
  | "inbox"
  | "library"
  | "threads"
  | "ask"
  | "graph"
  | "connect"
  | "trash"
  | "settings";

export interface WorkspaceNavItemSpec {
  readonly id: WorkspaceNavId;
  readonly routePath: string;
  readonly matchPrefixes: readonly string[];
  readonly labelKey: WorkspaceNavLabelKey;
  readonly compactLabelKey?: WorkspaceNavLabelKey | undefined;
  readonly iconKey: WorkspaceNavIconKey;
  readonly chord?: string | undefined;
  readonly tinykeysBinding?: string | undefined;
  readonly inPrimarySidebar: boolean;
  readonly inMobileSwitcher: boolean;
  readonly inCommandPalette: boolean;
}

export const WORKSPACE_NAV_ITEMS: readonly WorkspaceNavItemSpec[] = [
  {
    id: "daily",
    routePath: "/daily",
    matchPrefixes: ["/daily"],
    labelKey: "nav.dailyToday",
    compactLabelKey: "nav.tabToday",
    iconKey: "daily",
    chord: "G D",
    tinykeysBinding: "g d",
    inPrimarySidebar: true,
    inMobileSwitcher: true,
    inCommandPalette: true,
  },
  {
    id: "tasks",
    routePath: "/tasks",
    matchPrefixes: ["/tasks"],
    labelKey: "nav.tasks",
    iconKey: "tasks",
    chord: "G K",
    tinykeysBinding: "g k",
    inPrimarySidebar: true,
    inMobileSwitcher: true,
    inCommandPalette: true,
  },
  {
    id: "inbox",
    routePath: "/inbox",
    matchPrefixes: ["/inbox"],
    labelKey: "nav.inbox",
    compactLabelKey: "nav.tabInbox",
    iconKey: "inbox",
    chord: "G I",
    tinykeysBinding: "g i",
    inPrimarySidebar: true,
    inMobileSwitcher: true,
    inCommandPalette: true,
  },
  {
    id: "library",
    routePath: "/library",
    matchPrefixes: ["/library", "/spaces/"],
    labelKey: "nav.library",
    compactLabelKey: "nav.tabLibrary",
    iconKey: "library",
    chord: "G L",
    tinykeysBinding: "g l",
    inPrimarySidebar: true,
    inMobileSwitcher: true,
    inCommandPalette: true,
  },
  {
    id: "threads",
    routePath: "/threads",
    matchPrefixes: ["/threads"],
    labelKey: "nav.threads",
    compactLabelKey: "nav.tabThreads",
    iconKey: "threads",
    chord: "G T",
    tinykeysBinding: "g t",
    inPrimarySidebar: true,
    inMobileSwitcher: true,
    inCommandPalette: true,
  },
  {
    id: "ask",
    routePath: "/ask",
    matchPrefixes: ["/ask"],
    labelKey: "nav.askInkade",
    iconKey: "ask",
    chord: "G A",
    tinykeysBinding: "g a",
    inPrimarySidebar: true,
    inMobileSwitcher: true,
    inCommandPalette: true,
  },
  {
    id: "graph",
    routePath: "/graph",
    matchPrefixes: ["/graph"],
    labelKey: "graph.navTitle",
    iconKey: "graph",
    chord: "G G",
    tinykeysBinding: "g g",
    inPrimarySidebar: true,
    inMobileSwitcher: true,
    inCommandPalette: true,
  },
  {
    id: "connect",
    routePath: "/connect",
    matchPrefixes: ["/connect"],
    labelKey: "nav.connectAi",
    iconKey: "connect",
    chord: "G C",
    tinykeysBinding: "g c",
    inPrimarySidebar: true,
    inMobileSwitcher: true,
    inCommandPalette: true,
  },
  {
    id: "trash",
    routePath: "/trash",
    matchPrefixes: ["/trash"],
    labelKey: "nav.trash",
    iconKey: "trash",
    inPrimarySidebar: false,
    inMobileSwitcher: true,
    inCommandPalette: true,
  },
  {
    id: "settings",
    routePath: "/settings",
    matchPrefixes: ["/settings"],
    labelKey: "common.settings",
    iconKey: "settings",
    chord: "⌘,",
    tinykeysBinding: "$mod+Comma",
    inPrimarySidebar: false,
    inMobileSwitcher: true,
    inCommandPalette: true,
  },
];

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
  {
    id: "cmd-k",
    surfaceGroup: "global",
    settingsCategory: "navigation",
    labelKey: "nav.shortcutCommandPalette",
    settingsLabelKey: "settings.shortcutCmdK",
    keys: ["⌘", "K"],
    chord: "⌘K",
    tinykeysBinding: "$mod+k",
  },
  {
    id: "cmd-shift-j",
    surfaceGroup: "global",
    labelKey: "nav.shortcutAskDrawer",
    keys: ["⌘", "⇧", "J"],
    chord: "⌘⇧J",
  },
  {
    id: "quick-capture",
    surfaceGroup: "global",
    labelKey: "nav.shortcutQuickCapture",
    keys: ["C"],
    chord: "C",
    tinykeysBinding: "c",
  },
  {
    id: "open-shortcuts",
    surfaceGroup: "global",
    labelKey: "nav.shortcutOpenShortcuts",
    keys: ["?"],
    chord: "?",
  },
  {
    id: "cmd-dot",
    surfaceGroup: "global",
    settingsCategory: "navigation",
    labelKey: "nav.shortcutToggleInspector",
    settingsLabelKey: "settings.shortcutCmdDot",
    keys: ["⌘", "."],
    chord: "⌘.",
    tinykeysBinding: "$mod+.",
  },
  {
    id: "toggle-sidebar",
    surfaceGroup: "global",
    labelKey: "nav.shortcutToggleSidebar",
    keys: ["⌘", "\\"],
    chord: "⌘\\",
    tinykeysBinding: "$mod+Backslash",
  },
  {
    id: "open-settings",
    surfaceGroup: "global",
    labelKey: "nav.shortcutOpenSettings",
    keys: ["⌘", ","],
    chord: "⌘,",
    tinykeysBinding: "$mod+Comma",
  },
  {
    id: "go-daily",
    surfaceGroup: "global",
    settingsCategory: "navigation",
    labelKey: "nav.shortcutGoDaily",
    settingsLabelKey: "settings.shortcutGoDaily",
    keys: ["G", "D"],
    chord: "G D",
    tinykeysBinding: "g d",
  },
  {
    id: "go-inbox",
    surfaceGroup: "global",
    settingsCategory: "navigation",
    labelKey: "nav.shortcutGoInbox",
    settingsLabelKey: "settings.shortcutGoInbox",
    keys: ["G", "I"],
    chord: "G I",
    tinykeysBinding: "g i",
  },
  {
    id: "go-tasks",
    surfaceGroup: "global",
    labelKey: "nav.shortcutGoTasks",
    keys: ["G", "K"],
    chord: "G K",
    tinykeysBinding: "g k",
  },
  {
    id: "go-library",
    surfaceGroup: "global",
    settingsCategory: "navigation",
    labelKey: "nav.shortcutGoLibrary",
    settingsLabelKey: "settings.shortcutGoLibrary",
    keys: ["G", "L"],
    chord: "G L",
    tinykeysBinding: "g l",
  },
  {
    id: "go-graph",
    surfaceGroup: "global",
    settingsCategory: "navigation",
    labelKey: "graph.shortcutNav",
    settingsLabelKey: "graph.shortcutNav",
    keys: ["G", "G"],
    chord: "G G",
    tinykeysBinding: "g g",
  },
  {
    id: "go-threads",
    surfaceGroup: "global",
    settingsCategory: "navigation",
    labelKey: "nav.shortcutGoThreads",
    settingsLabelKey: "settings.shortcutGoThreads",
    keys: ["G", "T"],
    chord: "G T",
    tinykeysBinding: "g t",
  },
  {
    id: "go-ask",
    surfaceGroup: "global",
    labelKey: "nav.shortcutGoAsk",
    keys: ["G", "A"],
    chord: "G A",
    tinykeysBinding: "g a",
  },
  {
    id: "go-connect",
    surfaceGroup: "global",
    labelKey: "nav.shortcutGoConnect",
    keys: ["G", "C"],
    chord: "G C",
    tinykeysBinding: "g c",
  },
  {
    id: "esc-settings",
    surfaceGroup: "global",
    settingsCategory: "navigation",
    labelKey: "settings.shortcutEscSettings",
    settingsLabelKey: "settings.shortcutEscSettings",
    keys: ["Esc"],
    chord: "Esc",
  },
  {
    id: "tab-close",
    surfaceGroup: "tabs-split",
    settingsCategory: "navigation",
    labelKey: "tabs.shortcutCloseTab",
    keys: ["⌘", "W"],
    chord: "⌘W",
  },
  {
    id: "tab-reopen",
    surfaceGroup: "tabs-split",
    settingsCategory: "navigation",
    labelKey: "tabs.shortcutReopenTab",
    keys: ["⌘", "⇧", "T"],
    chord: "⌘⇧T",
  },
  {
    id: "tab-switch",
    surfaceGroup: "tabs-split",
    settingsCategory: "navigation",
    labelKey: "tabs.shortcutSwitchTab",
    keys: ["⌘", "1–9"],
    chord: "⌘1–9",
  },
  {
    id: "split-open",
    surfaceGroup: "tabs-split",
    settingsCategory: "navigation",
    labelKey: "tabs.shortcutSplitOpen",
    keys: ["⇧", "⏎"],
    chord: "⇧⏎",
  },
  {
    id: "daily-focus-rail",
    surfaceGroup: "daily",
    labelKey: "nav.shortcutDailyFocusRail",
    keys: ["⌘", "⇧", "B"],
    chord: "⌘⇧B",
  },
  {
    id: "daily-toggle-edit",
    surfaceGroup: "daily",
    labelKey: "nav.shortcutToggleEdit",
    keys: ["E"],
    chord: "E",
  },
  {
    id: "daily-review-hunks",
    surfaceGroup: "daily",
    labelKey: "nav.shortcutReviewHunks",
    keys: ["[", "/", "]"],
    chord: "[ / ]",
  },
  {
    id: "outline-enter",
    surfaceGroup: "daily",
    settingsCategory: "outliner",
    labelKey: "settings.shortcutOutlineEnter",
    keys: ["Enter"],
    chord: "Enter",
  },
  {
    id: "outline-tab",
    surfaceGroup: "daily",
    settingsCategory: "outliner",
    labelKey: "settings.shortcutOutlineTab",
    keys: ["Tab"],
    chord: "Tab",
  },
  {
    id: "outline-shift-tab",
    surfaceGroup: "daily",
    settingsCategory: "outliner",
    labelKey: "settings.shortcutOutlineShiftTab",
    keys: ["Shift", "Tab"],
    chord: "⇧Tab",
  },
  {
    id: "outline-slash",
    surfaceGroup: "daily",
    settingsCategory: "outliner",
    labelKey: "settings.shortcutOutlineSlash",
    keys: ["/"],
    chord: "/",
  },
  {
    id: "outline-wikilink",
    surfaceGroup: "daily",
    settingsCategory: "outliner",
    labelKey: "settings.shortcutOutlineWikilink",
    keys: ["[["],
    chord: "[[",
  },
  {
    id: "editor-toggle",
    surfaceGroup: "daily",
    settingsCategory: "editor",
    labelKey: "settings.shortcutToggleEdit",
    keys: ["E"],
    chord: "E",
  },
  {
    id: "editor-save",
    surfaceGroup: "daily",
    settingsCategory: "editor",
    labelKey: "settings.shortcutSaveDoc",
    keys: ["⌘", "S"],
    chord: "⌘S",
  },
  {
    id: "review-next",
    surfaceGroup: "inbox",
    settingsCategory: "review",
    labelKey: "settings.shortcutReviewNext",
    keys: ["J"],
    chord: "J",
  },
  {
    id: "review-prev",
    surfaceGroup: "inbox",
    settingsCategory: "review",
    labelKey: "settings.shortcutReviewPrev",
    keys: ["K"],
    chord: "K",
  },
  {
    id: "review-accept",
    surfaceGroup: "inbox",
    settingsCategory: "review",
    labelKey: "settings.shortcutReviewAccept",
    keys: ["Y"],
    chord: "Y",
  },
  {
    id: "review-reject",
    surfaceGroup: "inbox",
    settingsCategory: "review",
    labelKey: "settings.shortcutReviewReject",
    keys: ["N"],
    chord: "N",
  },
  {
    id: "review-rollback",
    surfaceGroup: "inbox",
    settingsCategory: "review",
    labelKey: "settings.shortcutReviewRollback",
    keys: ["Z"],
    chord: "Z",
  },
  {
    id: "inbox-approve",
    surfaceGroup: "inbox",
    labelKey: "nav.shortcutInboxApprove",
    keys: ["J", "/", "K", "Enter"],
    chord: "J / K · Enter",
  },
  {
    id: "inbox-snooze",
    surfaceGroup: "inbox",
    labelKey: "nav.shortcutInboxSnooze",
    keys: ["H"],
    chord: "H",
  },
  {
    id: "inbox-unread",
    surfaceGroup: "inbox",
    labelKey: "nav.shortcutInboxUnread",
    keys: ["U"],
    chord: "U",
  },
  {
    id: "inbox-dismiss",
    surfaceGroup: "inbox",
    labelKey: "nav.shortcutInboxDismiss",
    keys: ["E"],
    chord: "E",
  },
  {
    id: "inbox-clear-read",
    surfaceGroup: "inbox",
    labelKey: "nav.shortcutInboxClearRead",
    keys: ["⇧", "⌫"],
    chord: "⇧⌫",
  },
  {
    id: "tasks-quick-add",
    surfaceGroup: "tasks",
    labelKey: "nav.shortcutTasksQuickAdd",
    keys: ["N"],
    chord: "N",
  },
  {
    id: "tasks-toggle-complete",
    surfaceGroup: "tasks",
    labelKey: "nav.shortcutTasksToggleComplete",
    keys: ["Space"],
    chord: "Space",
  },
  {
    id: "tasks-when",
    surfaceGroup: "tasks",
    labelKey: "nav.shortcutTasksWhen",
    keys: ["S"],
    chord: "S",
  },
  {
    id: "tasks-dispatch",
    surfaceGroup: "tasks",
    labelKey: "nav.shortcutTasksDispatch",
    keys: ["D"],
    chord: "D",
  },
  {
    id: "library-select-toggle",
    surfaceGroup: "library",
    labelKey: "nav.shortcutLibrarySelectToggle",
    keys: ["X"],
    chord: "X",
  },
  {
    id: "library-display-options",
    surfaceGroup: "library",
    labelKey: "nav.shortcutLibraryDisplayOptions",
    keys: ["⇧", "V"],
    chord: "⇧V",
  },
];

export interface WorkspaceBreadcrumbRule {
  readonly id: WorkspaceNavId | "space" | "document";
  readonly exactPaths?: readonly string[] | undefined;
  readonly prefixes?: readonly string[] | undefined;
  readonly labelKey: WorkspaceNavLabelKey | "common.untitled";
  readonly iconKey: WorkspaceNavIconKey;
}

export const WORKSPACE_BREADCRUMB_RULES: readonly WorkspaceBreadcrumbRule[] = [
  {
    id: "settings",
    exactPaths: ["/settings"],
    prefixes: ["/settings/"],
    labelKey: "common.settings",
    iconKey: "settings",
  },
  {
    id: "daily",
    exactPaths: ["/daily"],
    prefixes: ["/daily/"],
    labelKey: "nav.tabToday",
    iconKey: "daily",
  },
  {
    id: "inbox",
    exactPaths: ["/inbox"],
    labelKey: "nav.inbox",
    iconKey: "inbox",
  },
  {
    id: "tasks",
    exactPaths: ["/tasks"],
    labelKey: "nav.tasks",
    iconKey: "tasks",
  },
  {
    id: "library",
    exactPaths: ["/library"],
    labelKey: "nav.library",
    iconKey: "library",
  },
  {
    id: "space",
    prefixes: ["/spaces/"],
    labelKey: "nav.library",
    iconKey: "space",
  },
  {
    id: "threads",
    exactPaths: ["/threads"],
    labelKey: "nav.threads",
    iconKey: "threads",
  },
  {
    id: "ask",
    exactPaths: ["/ask"],
    labelKey: "nav.askInkade",
    iconKey: "ask",
  },
  {
    id: "graph",
    exactPaths: ["/graph"],
    labelKey: "graph.navTitle",
    iconKey: "graph",
  },
  {
    id: "connect",
    exactPaths: ["/connect"],
    labelKey: "nav.connectAi",
    iconKey: "connect",
  },
  {
    id: "trash",
    exactPaths: ["/trash"],
    labelKey: "nav.trash",
    iconKey: "trash",
  },
  {
    id: "document",
    prefixes: ["/docs/"],
    labelKey: "common.untitled",
    iconKey: "document",
  },
];

export function resolveWorkspaceBreadcrumbRule(pathname: string): WorkspaceBreadcrumbRule | null {
  for (const rule of WORKSPACE_BREADCRUMB_RULES) {
    if (rule.exactPaths?.includes(pathname)) {
      return rule;
    }
    if (rule.prefixes?.some((prefix) => pathname.startsWith(prefix))) {
      return rule;
    }
  }
  return null;
}
