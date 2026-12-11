import type { InkadeTranslationSchema } from "@inkade/i18n";
import type { PersistedPaneId } from "./preferences-store.ts";
import {
  WORKSPACE_SHORTCUT_SPECS,
  type ShortcutLabelKey,
  type ShortcutSettingsCategory,
  type ShortcutSurfaceGroup,
  type WorkspaceShortcutSpec,
} from "./workspace-shortcuts-registry.ts";

export {
  WORKSPACE_SHORTCUT_SPECS,
  type ShortcutLabelKey,
  type ShortcutSettingsCategory,
  type ShortcutSurfaceGroup,
  type WorkspaceShortcutSpec,
};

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
  | "projects"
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
  | "projects"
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
    id: "projects",
    routePath: "/projects",
    matchPrefixes: ["/projects"],
    labelKey: "nav.projects",
    iconKey: "projects",
    chord: "G P",
    tinykeysBinding: "g p",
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
    inPrimarySidebar: false,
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
    inPrimarySidebar: false,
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
    inPrimarySidebar: false,
    inMobileSwitcher: false,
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

export interface WorkspaceBreadcrumbRule {
  readonly id: WorkspaceNavId | "space" | "document";
  readonly exactPaths?: readonly string[] | undefined;
  readonly prefixes?: readonly string[] | undefined;
  readonly labelKey: WorkspaceNavLabelKey | "common.untitled";
  readonly iconKey: WorkspaceNavIconKey;
}

export const WORKSPACE_BREADCRUMB_RULES: readonly WorkspaceBreadcrumbRule[] = [
  { id: "settings", exactPaths: ["/settings"], prefixes: ["/settings/"], labelKey: "common.settings", iconKey: "settings" },
  { id: "daily", exactPaths: ["/daily"], prefixes: ["/daily/"], labelKey: "nav.tabToday", iconKey: "daily" },
  { id: "inbox", exactPaths: ["/inbox"], labelKey: "nav.inbox", iconKey: "inbox" },
  { id: "tasks", exactPaths: ["/tasks"], labelKey: "nav.tasks", iconKey: "tasks" },
  { id: "projects", exactPaths: ["/projects"], prefixes: ["/projects/"], labelKey: "nav.projects", iconKey: "projects" },
  { id: "library", exactPaths: ["/library"], labelKey: "nav.library", iconKey: "library" },
  { id: "space", prefixes: ["/spaces/"], labelKey: "nav.library", iconKey: "space" },
  { id: "threads", exactPaths: ["/threads"], labelKey: "nav.threads", iconKey: "threads" },
  { id: "ask", exactPaths: ["/ask"], labelKey: "nav.askInkade", iconKey: "ask" },
  { id: "graph", exactPaths: ["/graph"], labelKey: "graph.navTitle", iconKey: "graph" },
  { id: "connect", exactPaths: ["/connect"], labelKey: "nav.connectAi", iconKey: "connect" },
  { id: "trash", exactPaths: ["/trash"], labelKey: "nav.trash", iconKey: "trash" },
  { id: "document", prefixes: ["/docs/"], labelKey: "common.untitled", iconKey: "document" },
];

export function resolveWorkspaceBreadcrumbRule(pathname: string): WorkspaceBreadcrumbRule | null {
  for (const rule of WORKSPACE_BREADCRUMB_RULES) {
    if (rule.exactPaths?.includes(pathname)) return rule;
    if (rule.prefixes?.some((prefix) => pathname.startsWith(prefix))) return rule;
  }
  return null;
}
