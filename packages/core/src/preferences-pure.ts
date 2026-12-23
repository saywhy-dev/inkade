/**
 * Zod-free preference constants and guards. Lightweight clients can read canonical skin /
 * icon-pack ids and validate enum values without evaluating the preference Zod schemas.
 */
import type { LibrarySortField, LibraryViewMode, SortDirection } from "./domain-constants-pure.ts";
import { defineLiteralSet, defineLiteralSubset } from "./domain-literals.ts";
import { LIBRARY_VIEW_MODES, SORT_DIRECTIONS } from "./domain-constants-pure.ts";

export const SAVED_VIEW_BOARD_GROUPS = /*#__PURE__*/ defineLiteralSet([
  "schedule",
  "priority",
  "status",
  "project",
]);
export type SavedViewBoardGroup = (typeof SAVED_VIEW_BOARD_GROUPS.values)[number];

export const TASKS_BOARD_GROUP_BYS = /*#__PURE__*/ defineLiteralSubset(SAVED_VIEW_BOARD_GROUPS, [
  "schedule",
  "priority",
]);
export type TasksBoardGroupBy = (typeof TASKS_BOARD_GROUP_BYS.values)[number];

export const TASKS_VIEW_MODES = /*#__PURE__*/ defineLiteralSet(["list", "board", "agenda"]);
export type TasksViewMode = (typeof TASKS_VIEW_MODES.values)[number];

export const TASKS_GROUP_FILTERS = /*#__PURE__*/ defineLiteralSet([
  "all",
  "today",
  "overdue",
  "anytime",
  "ade",
]);
export type TasksGroupFilter = (typeof TASKS_GROUP_FILTERS.values)[number];

export const TASKS_STATUS_FILTERS = /*#__PURE__*/ defineLiteralSet(["all", "open", "done"]);
export type TasksStatusFilter = (typeof TASKS_STATUS_FILTERS.values)[number];

export const SAVED_VIEW_TASK_STATUS_FILTERS = /*#__PURE__*/ defineLiteralSet([
  "all",
  "open",
  "completed",
]);
export type SavedViewTaskStatusFilter = (typeof SAVED_VIEW_TASK_STATUS_FILTERS.values)[number];

export const TASKS_QUICK_ADD_PRESETS = /*#__PURE__*/ defineLiteralSet([
  "today",
  "tonight",
  "tomorrow",
  "anytime",
]);
export type TasksQuickAddPreset = (typeof TASKS_QUICK_ADD_PRESETS.values)[number];

export const DAILY_VIEW_MODES = /*#__PURE__*/ defineLiteralSet([
  "outline",
  "document",
  "tasks",
]);
export type DailyViewMode = (typeof DAILY_VIEW_MODES.values)[number];

export const THREADS_VIEW_MODES = /*#__PURE__*/ defineLiteralSet(["status", "conflicts"]);
export type ThreadsViewMode = (typeof THREADS_VIEW_MODES.values)[number];

export const SIDEBAR_MODES = /*#__PURE__*/ defineLiteralSet(["tree", "doc"]);
export type SidebarMode = (typeof SIDEBAR_MODES.values)[number];

export const UI_SKIN_IDS = /*#__PURE__*/ defineLiteralSet([
  "inkade",
  "minimal",
  "modern-apple",
  "linear",
  "sketch",
  "cuicui",
  "mastra",
  "rig",
  "xp",
  "windows-98",
]);
export type UiSkinIdPref = (typeof UI_SKIN_IDS.values)[number];

export const ICON_PACK_PREFERENCES = /*#__PURE__*/ defineLiteralSet([
  "auto",
  "solar-linear",
  "solar-duotone",
  "lucide",
  "phosphor",
  "pixel",
]);
export type IconPackPreferencePref = (typeof ICON_PACK_PREFERENCES.values)[number];

export const ACCENT_PRESETS = /*#__PURE__*/ defineLiteralSet([
  "indigo",
  "sage",
  "terracotta",
  "mono",
]);
export type AccentPreset = (typeof ACCENT_PRESETS.values)[number];

export const WORKSPACE_CANVAS_WIDTHS = /*#__PURE__*/ defineLiteralSet(["fluid", "centered"]);
export type WorkspaceCanvasWidth = (typeof WORKSPACE_CANVAS_WIDTHS.values)[number];

export const THEME_PREFERENCES = /*#__PURE__*/ defineLiteralSet(["light", "dark", "system"]);
export type ThemePreference = (typeof THEME_PREFERENCES.values)[number];

export const EFFECTIVE_THEMES = /*#__PURE__*/ defineLiteralSubset(THEME_PREFERENCES, [
  "light",
  "dark",
]);
export type EffectiveTheme = (typeof EFFECTIVE_THEMES.values)[number];

export const SURFACE_THEMES = /*#__PURE__*/ defineLiteralSet([
  "light",
  "light-dimmed",
  "dark",
  "dark-dimmed",
]);
export type SurfaceTheme = (typeof SURFACE_THEMES.values)[number];

export const PREFERRED_LIGHT_SURFACES = /*#__PURE__*/ defineLiteralSubset(SURFACE_THEMES, [
  "light",
  "light-dimmed",
]);
export type PreferredLightSurface = (typeof PREFERRED_LIGHT_SURFACES.values)[number];

export const PREFERRED_DARK_SURFACES = /*#__PURE__*/ defineLiteralSubset(SURFACE_THEMES, [
  "dark",
  "dark-dimmed",
]);
export type PreferredDarkSurface = (typeof PREFERRED_DARK_SURFACES.values)[number];

export const SHELL_STYLES = /*#__PURE__*/ defineLiteralSet(["inset", "flush"]);
export type ShellStyle = (typeof SHELL_STYLES.values)[number];

export const TYPESET_PRESETS = /*#__PURE__*/ defineLiteralSet([
  "compact",
  "standard",
  "relaxed",
]);
export type TypesetPreset = (typeof TYPESET_PRESETS.values)[number];

export const MOTION_PROFILES = /*#__PURE__*/ defineLiteralSet([
  "comfort",
  "reduced-pulse",
]);
export type MotionProfile = (typeof MOTION_PROFILES.values)[number];

export const READER_FONT_FAMILIES = /*#__PURE__*/ defineLiteralSet([
  "sans",
  "serif",
  "mono",
]);
export type ReaderFontFamilyPref = (typeof READER_FONT_FAMILIES.values)[number];

export const READER_FONT_SIZES = /*#__PURE__*/ defineLiteralSet(["sm", "base", "lg"]);
export type ReaderFontSizePref = (typeof READER_FONT_SIZES.values)[number];

export const READER_MEASURES = /*#__PURE__*/ defineLiteralSet(["65ch", "72ch", "88ch", "full"]);
export type ReaderMeasurePref = (typeof READER_MEASURES.values)[number];

export const READER_PAPER_MODES = /*#__PURE__*/ defineLiteralSet(["default", "sepia"]);
export type ReaderPaperModePref = (typeof READER_PAPER_MODES.values)[number];

export const UI_DENSITIES = /*#__PURE__*/ defineLiteralSet(["comfortable", "compact"]);
export type UiDensity = (typeof UI_DENSITIES.values)[number];

export const AGENDA_VIEW_MODES = /*#__PURE__*/ defineLiteralSet([
  "timeGridDay",
  "timeGridThreeDay",
  "timeGridWorkWeek",
  "timeGridWeek",
  "dayGridMonth",
  "listWeek",
]);
export type AgendaViewMode = (typeof AGENDA_VIEW_MODES.values)[number];

export const AGENDA_SLOT_DENSITIES = /*#__PURE__*/ defineLiteralSet([
  "compact",
  "standard",
  "comfortable",
]);
export type AgendaSlotDensity = (typeof AGENDA_SLOT_DENSITIES.values)[number];

export const INBOX_TABS = /*#__PURE__*/ defineLiteralSet([
  "exceptions",
  "digest",
  "clips",
  "snoozed",
]);
export type InboxTabPref = (typeof INBOX_TABS.values)[number];

export const DEFAULT_HOME_VIEWS = /*#__PURE__*/ defineLiteralSet([
  "last",
  "daily",
  "tasks",
  "inbox",
  "library",
]);
export type DefaultHomeView = (typeof DEFAULT_HOME_VIEWS.values)[number];

export const SEND_MESSAGE_KEYS = /*#__PURE__*/ defineLiteralSet(["mod-enter", "enter"]);
export type SendMessageKey = (typeof SEND_MESSAGE_KEYS.values)[number];

export const WEEK_START_DAYS = /*#__PURE__*/ defineLiteralSet(["monday", "sunday"]);
export type WeekStartDay = (typeof WEEK_START_DAYS.values)[number];

export const AGENDA_COLOR_MODES = /*#__PURE__*/ defineLiteralSet([
  "space",
  "project",
  "priority",
]);
export type AgendaColorMode = (typeof AGENDA_COLOR_MODES.values)[number];

export function isEnumValue<const T extends readonly string[]>(
  allowed: T,
  value: unknown,
): value is T[number] {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

export function makeEnumGuard<const T extends readonly string[]>(
  allowed: T,
): (value: unknown) => value is T[number] {
  return (value: unknown): value is T[number] => isEnumValue(allowed, value);
}

export const PRIMARY_NAV_ITEM_IDS = /*#__PURE__*/ defineLiteralSet([
  "inbox",
  "daily",
  "tasks",
  "projects",
  "library",
]);
export type PrimaryNavItemId = (typeof PRIMARY_NAV_ITEM_IDS.values)[number];

export const MOBILE_TAB_KEYS = /*#__PURE__*/ defineLiteralSubset(PRIMARY_NAV_ITEM_IDS, [
  "daily",
  "tasks",
  "inbox",
  "library",
]);
export type MobileTabKey = (typeof MOBILE_TAB_KEYS.values)[number];

export const SIDEBAR_SECTION_IDS = /*#__PURE__*/ defineLiteralSet([
  "pinned",
  "spaces",
  "views",
  "tags",
]);
export type SidebarSectionId = (typeof SIDEBAR_SECTION_IDS.values)[number];

export const SIDEBAR_BADGE_STYLES = /*#__PURE__*/ defineLiteralSet([
  "count",
  "dot",
  "hidden",
]);
export type SidebarBadgeStyle = (typeof SIDEBAR_BADGE_STYLES.values)[number];

export const PERSONAL_PROMPT_BUILT_IN_KEYS = /*#__PURE__*/ defineLiteralSet([
  "proofread",
  "outline",
  "quiz",
]);
export type PersonalPromptBuiltInKey = (typeof PERSONAL_PROMPT_BUILT_IN_KEYS.values)[number];

export const PERSONAL_PROMPT_TEMPLATE_MAX_COUNT = 20;
export const PERSONAL_PROMPT_TEMPLATE_MAX_TITLE_LENGTH = 48;
export const PERSONAL_PROMPT_TEMPLATE_MAX_PROMPT_LENGTH = 1000;

export interface PersonalPromptTemplate {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly builtInKey?: PersonalPromptBuiltInKey | undefined;
}

export const DEFAULT_PERSONAL_PROMPT_TEMPLATES: readonly PersonalPromptTemplate[] = [
  {
    id: "ppt_proofread",
    builtInKey: PERSONAL_PROMPT_BUILT_IN_KEYS.byKey.Proofread,
    title: "Proofread",
    prompt: "Check spelling, punctuation, and grammar while preserving original meaning and Markdown formatting.",
  },
  {
    id: "ppt_outline",
    builtInKey: PERSONAL_PROMPT_BUILT_IN_KEYS.byKey.Outline,
    title: "Outline",
    prompt: "Distill the selected text into a clear, hierarchical Markdown outline.",
  },
  {
    id: "ppt_quiz",
    builtInKey: PERSONAL_PROMPT_BUILT_IN_KEYS.byKey.Quiz,
    title: "Quiz",
    prompt: "Generate 3 concise self-check questions from the selected text with brief answer hints.",
  },
];

export function cloneDefaultPersonalPromptTemplates(): PersonalPromptTemplate[] {
  return DEFAULT_PERSONAL_PROMPT_TEMPLATES.map((tpl) => ({ ...tpl }));
}

function isBuiltInPromptKey(value: unknown): value is PersonalPromptBuiltInKey {
  return PERSONAL_PROMPT_BUILT_IN_KEYS.is(value);
}

function readTrimmedString(value: unknown): string {
  if (typeof value === "string") return value.trim();
  return "";
}

/**
 * Fault-tolerant normalizer for persisted personal prompt templates. Drops malformed entries,
 * deduplicates IDs, enforces length/count caps, and falls back to defaults if input is invalid.
 */
export function normalizePersonalPromptTemplates(raw: unknown): PersonalPromptTemplate[] {
  if (!Array.isArray(raw)) return cloneDefaultPersonalPromptTemplates();
  const seen = new Set<string>();
  const out: PersonalPromptTemplate[] = [];
  for (const item of raw) {
    if (out.length >= PERSONAL_PROMPT_TEMPLATE_MAX_COUNT) break;
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    const rawId = readTrimmedString(record.id);
    const rawTitle = readTrimmedString(record.title);
    const rawPrompt = readTrimmedString(record.prompt);
    const id = rawId.slice(0, 64);
    if (!id || !rawTitle || !rawPrompt || seen.has(id)) continue;
    seen.add(id);
    const entry: PersonalPromptTemplate = {
      id,
      title: rawTitle.slice(0, PERSONAL_PROMPT_TEMPLATE_MAX_TITLE_LENGTH),
      prompt: rawPrompt.slice(0, PERSONAL_PROMPT_TEMPLATE_MAX_PROMPT_LENGTH),
      ...(isBuiltInPromptKey(record.builtInKey) ? { builtInKey: record.builtInKey } : {}),
    };
    out.push(entry);
  }
  return out;
}

export interface PureUserPreferences {
  readonly tasks: {
    readonly viewMode: TasksViewMode;
    readonly boardGroupBy: TasksBoardGroupBy;
    readonly groupFilter: TasksGroupFilter;
    readonly statusFilter: TasksStatusFilter;
    readonly quickAddPreset: TasksQuickAddPreset;
    readonly showCompletedInAll: boolean;
    readonly showCardDetails: boolean;
  };
  readonly daily: {
    readonly viewMode: DailyViewMode;
    readonly focusRailOpen: boolean;
  };
  readonly agenda: {
    readonly defaultView: AgendaViewMode;
    readonly workHoursStart: string;
    readonly workHoursEnd: string;
    readonly slotDensity: AgendaSlotDensity;
    readonly colorMode: AgendaColorMode;
    readonly showWeekends: boolean;
    readonly secondaryTimezone: string | null;
    readonly sidebarCollapsed: boolean;
    readonly showCompleted: boolean;
  };
  readonly library: {
    readonly viewMode: LibraryViewMode;
    readonly sortBy: LibrarySortField | "space";
    readonly sortDir: SortDirection;
    readonly displayOptions: {
      readonly showExcerpt: boolean;
      readonly showTags: boolean;
      readonly showAdeBadge: boolean;
      readonly showProperties: boolean;
      readonly showEmptyDailies: boolean;
      readonly showSplitPreview: boolean;
      readonly density: UiDensity;
    };
  };
  readonly threads: {
    readonly viewMode: ThreadsViewMode;
    readonly hostFilter: string;
  };
  readonly inbox: {
    readonly defaultTab: InboxTabPref;
  };
  readonly layout: {
    readonly workspaceCanvasWidth: WorkspaceCanvasWidth;
    readonly sidebarMode: SidebarMode;
    readonly showFormatBar: boolean;
    readonly enableWorkspaceTabs: boolean;
    readonly defaultHomeView: DefaultHomeView;
    readonly sendMessageKey: SendMessageKey;
    readonly weekStartDay: WeekStartDay;
    readonly showAiShortcuts: boolean;
  };
  readonly reader: {
    readonly fontFamily: ReaderFontFamilyPref;
    readonly fontSize: ReaderFontSizePref;
    readonly measure: ReaderMeasurePref;
    readonly paper: ReaderPaperModePref;
  };
  readonly sidebar: {
    readonly primaryNavOrder: PrimaryNavItemId[];
    readonly hiddenPrimaryNav: PrimaryNavItemId[];
    readonly badgedPrimaryNav: PrimaryNavItemId[];
    readonly collapsedSections: SidebarSectionId[];
    readonly badgeStyle: SidebarBadgeStyle;
  };
  readonly appearance: Record<string, never>;
  readonly personalPrompts: {
    readonly templates: PersonalPromptTemplate[];
  };
}

type PartialExact<T> = {
  readonly [K in keyof T]?: T[K] | undefined;
};

export type PureUserPreferencesPatch = {
  readonly [K in keyof PureUserPreferences]?: K extends "library"
    ? {
        readonly viewMode?: PureUserPreferences["library"]["viewMode"] | undefined;
        readonly sortBy?: PureUserPreferences["library"]["sortBy"] | undefined;
        readonly sortDir?: PureUserPreferences["library"]["sortDir"] | undefined;
        readonly displayOptions?: PartialExact<PureUserPreferences["library"]["displayOptions"]> | undefined;
      } | undefined
    : PartialExact<PureUserPreferences[K]> | undefined;
};

export function normalizePrimaryNavOrder(
  order: readonly PrimaryNavItemId[] | undefined,
): PrimaryNavItemId[] {
  const seen = new Set<PrimaryNavItemId>();
  const out: PrimaryNavItemId[] = [];
  for (const id of [...(order ?? []), ...PRIMARY_NAV_ITEM_IDS.values]) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * Returns a fresh mutable clone of the canonical default `UserPreferences` object
 * without evaluating any Zod schema runtime.
 */
export function cloneDefaultUserPreferences(): PureUserPreferences {
  return {
    tasks: {
      viewMode: TASKS_VIEW_MODES.byKey.List,
      boardGroupBy: TASKS_BOARD_GROUP_BYS.byKey.Schedule,
      groupFilter: TASKS_GROUP_FILTERS.byKey.All,
      statusFilter: TASKS_STATUS_FILTERS.byKey.Open,
      quickAddPreset: TASKS_QUICK_ADD_PRESETS.byKey.Today,
      showCompletedInAll: false,
      showCardDetails: false,
    },
    daily: {
      viewMode: DAILY_VIEW_MODES.byKey.Outline,
      focusRailOpen: false,
    },
    agenda: {
      defaultView: AGENDA_VIEW_MODES.byKey.TimeGridDay,
      workHoursStart: "09:00",
      workHoursEnd: "18:00",
      slotDensity: AGENDA_SLOT_DENSITIES.byKey.Standard,
      colorMode: AGENDA_COLOR_MODES.byKey.Space,
      showWeekends: true,
      secondaryTimezone: null,
      sidebarCollapsed: false,
      showCompleted: true,
    },
    library: {
      viewMode: LIBRARY_VIEW_MODES.byKey.List,
      sortBy: "updatedAt",
      sortDir: SORT_DIRECTIONS.byKey.Desc,
      displayOptions: {
        showExcerpt: true,
        showTags: false,
        showAdeBadge: true,
        showProperties: false,
        showEmptyDailies: false,
        showSplitPreview: true,
        density: UI_DENSITIES.byKey.Comfortable,
      },
    },
    threads: {
      viewMode: THREADS_VIEW_MODES.byKey.Status,
      hostFilter: "all",
    },
    inbox: {
      defaultTab: INBOX_TABS.byKey.Exceptions,
    },
    layout: {
      workspaceCanvasWidth: WORKSPACE_CANVAS_WIDTHS.byKey.Fluid,
      sidebarMode: SIDEBAR_MODES.byKey.Tree,
      showFormatBar: false,
      enableWorkspaceTabs: false,
      defaultHomeView: DEFAULT_HOME_VIEWS.byKey.Daily,
      sendMessageKey: SEND_MESSAGE_KEYS.byKey.ModEnter,
      weekStartDay: WEEK_START_DAYS.byKey.Monday,
      showAiShortcuts: true,
    },
    reader: {
      fontFamily: READER_FONT_FAMILIES.byKey.Sans,
      fontSize: READER_FONT_SIZES.byKey.Base,
      measure: READER_MEASURES.byKey.V72ch,
      paper: READER_PAPER_MODES.byKey.Default,
    },
    sidebar: {
      primaryNavOrder: [...PRIMARY_NAV_ITEM_IDS.values],
      hiddenPrimaryNav: [],
      badgedPrimaryNav: [],
      collapsedSections: [SIDEBAR_SECTION_IDS.byKey.Tags],
      badgeStyle: SIDEBAR_BADGE_STYLES.byKey.Count,
    },
    appearance: {},
    personalPrompts: {
      templates: cloneDefaultPersonalPromptTemplates(),
    },
  };
}

function mergeDefined<T extends Record<string, unknown>>(
  base: T,
  patch: { readonly [K in keyof T]?: T[K] | undefined } | undefined,
): T {
  if (!patch) return { ...base };
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) out[key] = value;
  }
  return out as T;
}

export function mergeUserPreferences(
  base: PureUserPreferences,
  patch: PureUserPreferencesPatch,
): PureUserPreferences {
  return {
    tasks: mergeDefined(base.tasks, patch.tasks),
    daily: mergeDefined(base.daily, patch.daily),
    agenda: mergeDefined(base.agenda, patch.agenda),
    library: {
      viewMode: patch.library?.viewMode ?? base.library.viewMode,
      sortBy: patch.library?.sortBy ?? base.library.sortBy,
      sortDir: patch.library?.sortDir ?? base.library.sortDir,
      displayOptions: mergeDefined(base.library.displayOptions, patch.library?.displayOptions),
    },
    threads: mergeDefined(base.threads, patch.threads),
    inbox: mergeDefined(base.inbox, patch.inbox),
    layout: mergeDefined(base.layout, patch.layout),
    reader: mergeDefined(base.reader, patch.reader),
    sidebar: {
      primaryNavOrder: normalizePrimaryNavOrder(
        patch.sidebar?.primaryNavOrder ?? base.sidebar.primaryNavOrder,
      ),
      hiddenPrimaryNav: [...new Set(patch.sidebar?.hiddenPrimaryNav ?? base.sidebar.hiddenPrimaryNav)],
      badgedPrimaryNav: [...new Set(patch.sidebar?.badgedPrimaryNav ?? base.sidebar.badgedPrimaryNav)],
      collapsedSections: [
        ...new Set(patch.sidebar?.collapsedSections ?? base.sidebar.collapsedSections),
      ],
      badgeStyle: patch.sidebar?.badgeStyle ?? base.sidebar.badgeStyle,
    },
    appearance: mergeDefined(base.appearance, patch.appearance),
    personalPrompts: {
      templates:
        patch.personalPrompts?.templates !== undefined
          ? normalizePersonalPromptTemplates(patch.personalPrompts.templates)
          : base.personalPrompts.templates.map((tpl) => ({ ...tpl })),
    },
  };
}
