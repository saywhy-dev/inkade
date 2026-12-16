import { z } from "zod";

import {
  ICON_PACK_PREFERENCES,
  makeEnumGuard,
  UI_SKIN_IDS,
} from "./preferences-pure.ts";

export * from "./preferences-pure.ts";

import {
  LIBRARY_SORT_FIELDS,
  libraryViewModeSchema,
  sortDirectionSchema,
} from "./types/index.ts";
import { isPlainRecord } from "./utils/index.ts";

export const WORKSPACE_CANVAS_WIDTHS = ["fluid", "centered"] as const;
export const workspaceCanvasWidthSchema = z.enum(WORKSPACE_CANVAS_WIDTHS);
export type WorkspaceCanvasWidth = (typeof WORKSPACE_CANVAS_WIDTHS)[number];

export const THEME_PREFERENCES = ["light", "dark", "system"] as const;
export const themePreferenceSchema = z.enum(THEME_PREFERENCES);
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export const ACCENT_PRESETS = ["indigo", "sage", "terracotta", "mono"] as const;
export const accentPresetSchema = z.enum(ACCENT_PRESETS);
export type AccentPreset = (typeof ACCENT_PRESETS)[number];

export const SHELL_STYLES = ["inset", "flush"] as const;
export const shellStyleSchema = z.enum(SHELL_STYLES);
export type ShellStyle = (typeof SHELL_STYLES)[number];

export const SURFACE_THEMES = ["light", "light-dimmed", "dark", "dark-dimmed"] as const;
export const surfaceThemeSchema = z.enum(SURFACE_THEMES);
export type SurfaceTheme = (typeof SURFACE_THEMES)[number];

export const TYPESET_PRESETS = ["compact", "standard", "relaxed"] as const;
export const typesetPresetSchema = z.enum(TYPESET_PRESETS);
export type TypesetPreset = (typeof TYPESET_PRESETS)[number];

export const MOTION_PROFILES = ["comfort", "reduced-pulse"] as const;
export const motionProfileSchema = z.enum(MOTION_PROFILES);
export type MotionProfile = (typeof MOTION_PROFILES)[number];

export const READER_FONT_FAMILIES = ["sans", "serif", "mono"] as const;
export const readerFontFamilySchema = z.enum(READER_FONT_FAMILIES);
export type ReaderFontFamilyPref = (typeof READER_FONT_FAMILIES)[number];

export const READER_FONT_SIZES = ["sm", "base", "lg"] as const;
export const readerFontSizeSchema = z.enum(READER_FONT_SIZES);
export type ReaderFontSizePref = (typeof READER_FONT_SIZES)[number];

export const READER_MEASURES = ["65ch", "72ch", "88ch", "full"] as const;
export const readerMeasureSchema = z.enum(READER_MEASURES);
export type ReaderMeasurePref = (typeof READER_MEASURES)[number];

export const READER_PAPER_MODES = ["default", "sepia"] as const;
export const readerPaperModeSchema = z.enum(READER_PAPER_MODES);
export type ReaderPaperModePref = (typeof READER_PAPER_MODES)[number];

export const UI_DENSITIES = ["comfortable", "compact"] as const;
export const uiDensitySchema = z.enum(UI_DENSITIES);
export type UiDensity = (typeof UI_DENSITIES)[number];

export const uiSkinIdSchema = z.enum(UI_SKIN_IDS);

export const iconPackPreferenceSchema = z.enum(ICON_PACK_PREFERENCES);

export interface ReaderTypographyPrefs {
  readonly fontFamily: ReaderFontFamilyPref;
  readonly fontSize: ReaderFontSizePref;
  readonly measure: ReaderMeasurePref;
  readonly paper: ReaderPaperModePref;
}


// Single-source generated type guards retained for downstream Web store/tests until W3-Web migration.
export const isThemePreference = makeEnumGuard(THEME_PREFERENCES);
export const isAccentPreset = makeEnumGuard(ACCENT_PRESETS);
export const isShellStyle = makeEnumGuard(SHELL_STYLES);
export const isSurfaceTheme = makeEnumGuard(SURFACE_THEMES);
export const isTypesetPreset = makeEnumGuard(TYPESET_PRESETS);
export const isMotionProfile = makeEnumGuard(MOTION_PROFILES);
export const isReaderFontFamily = makeEnumGuard(READER_FONT_FAMILIES);
export const isReaderMeasure = makeEnumGuard(READER_MEASURES);

export const PREFERRED_LIGHT_SURFACES = ["light", "light-dimmed"] as const;
export const preferredLightSurfaceSchema = z.enum(PREFERRED_LIGHT_SURFACES);
export type PreferredLightSurface = (typeof PREFERRED_LIGHT_SURFACES)[number];

export const PREFERRED_DARK_SURFACES = ["dark", "dark-dimmed"] as const;
export const preferredDarkSurfaceSchema = z.enum(PREFERRED_DARK_SURFACES);
export type PreferredDarkSurface = (typeof PREFERRED_DARK_SURFACES)[number];

export interface AppearancePreferences {
  readonly themePreference: ThemePreference;
  readonly surfaceTheme: SurfaceTheme;
  readonly preferredLightSurface: PreferredLightSurface;
  readonly preferredDarkSurface: PreferredDarkSurface;
  readonly shellStyle: ShellStyle;
  readonly accentPreset: AccentPreset;
  readonly typesetPreset: TypesetPreset;
  readonly motionProfile: MotionProfile;
  readonly hoverPeek: boolean;
}

export const DEFAULT_APPEARANCE_PREFERENCES: AppearancePreferences = Object.freeze({
  themePreference: "system",
  surfaceTheme: "light",
  preferredLightSurface: "light",
  preferredDarkSurface: "dark",
  shellStyle: "flush",
  accentPreset: "mono",
  typesetPreset: "standard",
  motionProfile: "comfort",
  hoverPeek: true,
});

export function cloneDefaultAppearancePreferences(): AppearancePreferences {
  return { ...DEFAULT_APPEARANCE_PREFERENCES };
}

export function isDarkSurfaceTheme(surface: SurfaceTheme): boolean {
  return surface === "dark" || surface === "dark-dimmed";
}

export function resolveEffectiveTheme(
  pref: ThemePreference,
  systemIsDark = false,
): "light" | "dark" {
  if (pref === "light" || pref === "dark") return pref;
  return systemIsDark ? "dark" : "light";
}

export function resolveEffectiveSurfaceTheme(
  pref: ThemePreference,
  storedSurface: SurfaceTheme,
  options?: {
    readonly preferredLight?: PreferredLightSurface | undefined;
    readonly preferredDark?: PreferredDarkSurface | undefined;
    readonly systemIsDark?: boolean | undefined;
  },
): SurfaceTheme {
  const effective = resolveEffectiveTheme(pref, options?.systemIsDark ?? false);
  if (effective === "dark") {
    return isDarkSurfaceTheme(storedSurface)
      ? storedSurface
      : (options?.preferredDark ?? "dark");
  }
  return !isDarkSurfaceTheme(storedSurface)
    ? storedSurface
    : (options?.preferredLight ?? "light");
}

export function resolveToggledSurfaceTheme(
  currentSurface: SurfaceTheme,
  options?: {
    readonly preferredLight?: PreferredLightSurface | undefined;
    readonly preferredDark?: PreferredDarkSurface | undefined;
  },
): SurfaceTheme {
  return isDarkSurfaceTheme(currentSurface)
    ? (options?.preferredLight ?? "light")
    : (options?.preferredDark ?? "dark");
}

export const tasksViewModeSchema = z.enum(["list", "board", "agenda"]);
export type TasksViewMode = z.infer<typeof tasksViewModeSchema>;

export const tasksBoardGroupBySchema = z.enum(["schedule", "priority"]);
export type TasksBoardGroupBy = z.infer<typeof tasksBoardGroupBySchema>;

export const tasksGroupFilterSchema = z.enum(["all", "today", "overdue", "anytime", "ade"]);
export type TasksGroupFilter = z.infer<typeof tasksGroupFilterSchema>;

export const tasksStatusFilterSchema = z.enum(["all", "open", "done"]);
export type TasksStatusFilter = z.infer<typeof tasksStatusFilterSchema>;

export const tasksQuickAddPresetSchema = z.enum(["today", "tonight", "tomorrow", "anytime"]);
export type TasksQuickAddPreset = z.infer<typeof tasksQuickAddPresetSchema>;

export const dailyViewModeSchema = z.enum(["outline", "document", "tasks"]);
export type DailyViewMode = z.infer<typeof dailyViewModeSchema>;

export const AGENDA_VIEW_MODES = [
  "timeGridDay",
  "timeGridThreeDay",
  "timeGridWorkWeek",
  "timeGridWeek",
  "dayGridMonth",
  "listWeek",
] as const;
export const agendaViewModeSchema = z.enum(AGENDA_VIEW_MODES);
export type AgendaViewMode = z.infer<typeof agendaViewModeSchema>;

export const AGENDA_SLOT_DENSITIES = ["compact", "standard", "comfortable"] as const;
export const agendaSlotDensitySchema = z.enum(AGENDA_SLOT_DENSITIES);
export type AgendaSlotDensity = z.infer<typeof agendaSlotDensitySchema>;

export const AGENDA_COLOR_MODES = ["space", "project", "priority"] as const;
export const agendaColorModeSchema = z.enum(AGENDA_COLOR_MODES);
export type AgendaColorMode = z.infer<typeof agendaColorModeSchema>;

/** Local wall-clock `HH:mm` used by agenda working hours (24h, no seconds). */
export const AGENDA_WALL_CLOCK_REGEX = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
export const agendaWallClockSchema = z
  .string()
  .trim()
  .regex(AGENDA_WALL_CLOCK_REGEX, { message: "Expected a 24h HH:mm wall clock time" });

const timezonePreferenceSchema = z.string().trim().min(1).max(64);

/**
 * Legacy Daily view modes that were persisted before the Kanban board was retired. They are
 * coerced onto their closest surviving behaviour instead of being dropped on the floor.
 */
const LEGACY_DAILY_VIEW_MODES: Readonly<Record<string, DailyViewMode>> = Object.freeze({
  kanban: "outline",
});

export function normalizeDailyViewMode(value: unknown): DailyViewMode | undefined {
  if (typeof value !== "string") return undefined;
  const legacy = LEGACY_DAILY_VIEW_MODES[value];
  if (legacy) return legacy;
  const parsed = dailyViewModeSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export const librarySortBySchema = z.enum([...LIBRARY_SORT_FIELDS, "space"]);
export type LibrarySortByPref = z.infer<typeof librarySortBySchema>;

export const threadsViewModeSchema = z.enum(["status", "conflicts"]);
export type ThreadsViewMode = z.infer<typeof threadsViewModeSchema>;

export const INBOX_TABS = ["exceptions", "digest", "clips", "snoozed"] as const;
export const inboxTabSchema = z.enum(INBOX_TABS);
export type InboxTabPref = z.infer<typeof inboxTabSchema>;

export const sidebarModeSchema = z.enum(["tree", "doc"]);
export type SidebarModePref = z.infer<typeof sidebarModeSchema>;

export const PRIMARY_NAV_ITEM_IDS = ["inbox", "daily", "tasks", "projects", "library", "threads"] as const;
export const primaryNavItemIdSchema = z.enum(PRIMARY_NAV_ITEM_IDS);
export type PrimaryNavItemId = (typeof PRIMARY_NAV_ITEM_IDS)[number];

export const SIDEBAR_SECTION_IDS = ["pinned", "spaces", "views", "tags"] as const;
export const sidebarSectionIdSchema = z.enum(SIDEBAR_SECTION_IDS);
export type SidebarSectionId = (typeof SIDEBAR_SECTION_IDS)[number];

export const SIDEBAR_BADGE_STYLES = ["count", "dot", "hidden"] as const;
export const sidebarBadgeStyleSchema = z.enum(SIDEBAR_BADGE_STYLES);
export type SidebarBadgeStyle = (typeof SIDEBAR_BADGE_STYLES)[number];

export function normalizePrimaryNavOrder(
  order: readonly PrimaryNavItemId[] | undefined,
): PrimaryNavItemId[] {
  const seen = new Set<PrimaryNavItemId>();
  const out: PrimaryNavItemId[] = [];
  for (const id of [...(order ?? []), ...PRIMARY_NAV_ITEM_IDS]) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export const DEFAULT_HOME_VIEWS = ["last", "daily", "tasks", "inbox", "library"] as const;
export const defaultHomeViewSchema = z.enum(DEFAULT_HOME_VIEWS);
export type DefaultHomeView = (typeof DEFAULT_HOME_VIEWS)[number];

export const SEND_MESSAGE_KEYS = ["mod-enter", "enter"] as const;
export const sendMessageKeySchema = z.enum(SEND_MESSAGE_KEYS);
export type SendMessageKey = (typeof SEND_MESSAGE_KEYS)[number];

export const WEEK_START_DAYS = ["monday", "sunday"] as const;
export const weekStartDaySchema = z.enum(WEEK_START_DAYS);
export type WeekStartDay = (typeof WEEK_START_DAYS)[number];

const libraryDisplayOptionsBaseShape = {
  showExcerpt: z.boolean(),
  showTags: z.boolean(),
  showAdeBadge: z.boolean(),
  showProperties: z.boolean(),
  showEmptyDailies: z.boolean(),
  showSplitPreview: z.boolean(),
  density: uiDensitySchema,
};

export const libraryDisplayOptionsPrefSchema = z.object({
  showExcerpt: libraryDisplayOptionsBaseShape.showExcerpt.default(true),
  showTags: libraryDisplayOptionsBaseShape.showTags.default(false),
  showAdeBadge: libraryDisplayOptionsBaseShape.showAdeBadge.default(true),
  showProperties: libraryDisplayOptionsBaseShape.showProperties.default(false),
  showEmptyDailies: libraryDisplayOptionsBaseShape.showEmptyDailies.default(false),
  showSplitPreview: libraryDisplayOptionsBaseShape.showSplitPreview.default(true),
  density: libraryDisplayOptionsBaseShape.density.default("comfortable"),
});

const tasksBaseShape = {
  viewMode: tasksViewModeSchema,
  boardGroupBy: tasksBoardGroupBySchema,
  groupFilter: tasksGroupFilterSchema,
  statusFilter: tasksStatusFilterSchema,
  quickAddPreset: tasksQuickAddPresetSchema,
  showCompletedInAll: z.boolean(),
  showCardDetails: z.boolean(),
};
export const tasksPreferencesSchema = z.object({
  viewMode: tasksBaseShape.viewMode.default("list"),
  boardGroupBy: tasksBaseShape.boardGroupBy.default("schedule"),
  groupFilter: tasksBaseShape.groupFilter.default("all"),
  statusFilter: tasksBaseShape.statusFilter.default("open"),
  quickAddPreset: tasksBaseShape.quickAddPreset.default("today"),
  showCompletedInAll: tasksBaseShape.showCompletedInAll.default(false),
  showCardDetails: tasksBaseShape.showCardDetails.default(false),
});

const dailyBaseShape = {
  viewMode: dailyViewModeSchema,
  focusRailOpen: z.boolean(),
};
export const dailyPreferencesSchema = z.object({
  viewMode: dailyBaseShape.viewMode.default("outline"),
  focusRailOpen: dailyBaseShape.focusRailOpen.default(false),
});

const agendaBaseShape = {
  defaultView: agendaViewModeSchema,
  workHoursStart: agendaWallClockSchema,
  workHoursEnd: agendaWallClockSchema,
  slotDensity: agendaSlotDensitySchema,
  colorMode: agendaColorModeSchema,
  showWeekends: z.boolean(),
  secondaryTimezone: timezonePreferenceSchema.nullable(),
  sidebarCollapsed: z.boolean(),
  showCompleted: z.boolean(),
};
export const agendaPreferencesSchema = z.object({
  defaultView: agendaBaseShape.defaultView.default("timeGridDay"),
  workHoursStart: agendaBaseShape.workHoursStart.default("09:00"),
  workHoursEnd: agendaBaseShape.workHoursEnd.default("18:00"),
  slotDensity: agendaBaseShape.slotDensity.default("standard"),
  colorMode: agendaBaseShape.colorMode.default("space"),
  showWeekends: agendaBaseShape.showWeekends.default(true),
  secondaryTimezone: agendaBaseShape.secondaryTimezone.default(null),
  sidebarCollapsed: agendaBaseShape.sidebarCollapsed.default(false),
  showCompleted: agendaBaseShape.showCompleted.default(true),
});
export type AgendaPreferences = z.infer<typeof agendaPreferencesSchema>;

export const libraryPreferencesSchema = z.object({
  viewMode: libraryViewModeSchema.default("list"),
  sortBy: librarySortBySchema.default("updatedAt"),
  sortDir: sortDirectionSchema.default("desc"),
  displayOptions: libraryDisplayOptionsPrefSchema.default(() =>
    libraryDisplayOptionsPrefSchema.parse({}),
  ),
});

const threadsBaseShape = {
  viewMode: threadsViewModeSchema,
  hostFilter: z.string().trim().min(1).max(64),
};
export const threadsPreferencesSchema = z.object({
  viewMode: threadsBaseShape.viewMode.default("status"),
  hostFilter: threadsBaseShape.hostFilter.default("all"),
});

const inboxBaseShape = { defaultTab: inboxTabSchema };
export const inboxPreferencesSchema = z.object({
  defaultTab: inboxBaseShape.defaultTab.default("exceptions"),
});

const layoutBaseShape = {
  workspaceCanvasWidth: workspaceCanvasWidthSchema,
  sidebarMode: sidebarModeSchema,
  showFormatBar: z.boolean(),
  enableWorkspaceTabs: z.boolean(),
  defaultHomeView: defaultHomeViewSchema,
  sendMessageKey: sendMessageKeySchema,
  weekStartDay: weekStartDaySchema,
};
export const layoutPreferencesSchema = z.object({
  workspaceCanvasWidth: layoutBaseShape.workspaceCanvasWidth.default("fluid"),
  sidebarMode: layoutBaseShape.sidebarMode.default("tree"),
  showFormatBar: layoutBaseShape.showFormatBar.default(false),
  enableWorkspaceTabs: layoutBaseShape.enableWorkspaceTabs.default(false),
  defaultHomeView: layoutBaseShape.defaultHomeView.default("daily"),
  sendMessageKey: layoutBaseShape.sendMessageKey.default("mod-enter"),
  weekStartDay: layoutBaseShape.weekStartDay.default("monday"),
});

const readerBaseShape = {
  fontFamily: readerFontFamilySchema,
  fontSize: readerFontSizeSchema,
  measure: readerMeasureSchema,
  paper: readerPaperModeSchema,
};
export const readerPreferencesSchema = z.object({
  fontFamily: readerBaseShape.fontFamily.default("sans"),
  fontSize: readerBaseShape.fontSize.default("base"),
  measure: readerBaseShape.measure.default("72ch"),
  paper: readerBaseShape.paper.default("default"),
});

const sidebarBaseShape = {
  primaryNavOrder: z.array(primaryNavItemIdSchema).max(PRIMARY_NAV_ITEM_IDS.length),
  hiddenPrimaryNav: z.array(primaryNavItemIdSchema).max(PRIMARY_NAV_ITEM_IDS.length - 1),
  badgedPrimaryNav: z.array(primaryNavItemIdSchema).max(PRIMARY_NAV_ITEM_IDS.length),
  collapsedSections: z.array(sidebarSectionIdSchema).max(SIDEBAR_SECTION_IDS.length),
  badgeStyle: sidebarBadgeStyleSchema,
};
export const sidebarPreferencesSchema = z.object({
  primaryNavOrder: sidebarBaseShape.primaryNavOrder.default(() => [...PRIMARY_NAV_ITEM_IDS]),
  hiddenPrimaryNav: sidebarBaseShape.hiddenPrimaryNav.default(() => [] as PrimaryNavItemId[]),
  badgedPrimaryNav: sidebarBaseShape.badgedPrimaryNav.default(
    () => ["threads"] as PrimaryNavItemId[],
  ),
  collapsedSections: sidebarBaseShape.collapsedSections.default(
    () => ["tags"] as SidebarSectionId[],
  ),
  badgeStyle: sidebarBaseShape.badgeStyle.default("count"),
});

const appearanceBaseShape = {
  themePreference: themePreferenceSchema,
  surfaceTheme: surfaceThemeSchema,
  accentPreset: accentPresetSchema,
  uiSkinId: uiSkinIdSchema,
  iconPackPreference: iconPackPreferenceSchema,
};
export const appearanceSectionSchema = z.object({
  themePreference: appearanceBaseShape.themePreference.default("system"),
  surfaceTheme: appearanceBaseShape.surfaceTheme.default("light"),
  accentPreset: appearanceBaseShape.accentPreset.default("mono"),
  uiSkinId: appearanceBaseShape.uiSkinId.default("inkade"),
  iconPackPreference: appearanceBaseShape.iconPackPreference.default("auto"),
});

export const userPreferencesSchema = z.object({
  tasks: tasksPreferencesSchema.default(() => tasksPreferencesSchema.parse({})),
  daily: dailyPreferencesSchema.default(() => dailyPreferencesSchema.parse({})),
  agenda: agendaPreferencesSchema.default(() => agendaPreferencesSchema.parse({})),
  library: libraryPreferencesSchema.default(() => libraryPreferencesSchema.parse({})),
  threads: threadsPreferencesSchema.default(() => threadsPreferencesSchema.parse({})),
  inbox: inboxPreferencesSchema.default(() => inboxPreferencesSchema.parse({})),
  layout: layoutPreferencesSchema.default(() => layoutPreferencesSchema.parse({})),
  reader: readerPreferencesSchema.default(() => readerPreferencesSchema.parse({})),
  sidebar: sidebarPreferencesSchema.default(() => sidebarPreferencesSchema.parse({})),
  appearance: appearanceSectionSchema.default(() => appearanceSectionSchema.parse({})),
});

export type UserPreferences = z.infer<typeof userPreferencesSchema>;

export const userPreferencesPatchSchema = z.object({
  tasks: z.object(tasksBaseShape).partial().optional(),
  daily: z.object(dailyBaseShape).partial().optional(),
  agenda: z.object(agendaBaseShape).partial().optional(),
  library: z
    .object({
      viewMode: libraryViewModeSchema.optional(),
      sortBy: librarySortBySchema.optional(),
      sortDir: sortDirectionSchema.optional(),
      displayOptions: z.object(libraryDisplayOptionsBaseShape).partial().optional(),
    })
    .optional(),
  threads: z.object(threadsBaseShape).partial().optional(),
  inbox: z.object(inboxBaseShape).partial().optional(),
  layout: z.object(layoutBaseShape).partial().optional(),
  reader: z.object(readerBaseShape).partial().optional(),
  sidebar: z.object(sidebarBaseShape).partial().optional(),
  appearance: z.object(appearanceBaseShape).partial().optional(),
});

export type UserPreferencesPatch = z.infer<typeof userPreferencesPatchSchema>;

export const userPreferencesRecordSchema = z.object({
  preferences: userPreferencesSchema,
  updatedAt: z.string().nullable(),
});
export type UserPreferencesRecord = z.infer<typeof userPreferencesRecordSchema>;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = deepFreeze(userPreferencesSchema.parse({}));

export function cloneDefaultUserPreferences(): UserPreferences {
  return userPreferencesSchema.parse({});
}

const SECTION_VALIDATORS: Readonly<Record<keyof UserPreferences, Record<string, z.ZodTypeAny>>> = {
  tasks: tasksBaseShape,
  daily: dailyBaseShape,
  agenda: agendaBaseShape,
  library: { viewMode: libraryViewModeSchema, sortBy: librarySortBySchema, sortDir: sortDirectionSchema },
  threads: threadsBaseShape,
  inbox: inboxBaseShape,
  layout: layoutBaseShape,
  reader: readerBaseShape,
  sidebar: sidebarBaseShape,
  appearance: appearanceBaseShape,
};

function stripInvalidFields(
  input: Record<string, unknown>,
  shape: Record<string, z.ZodTypeAny>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, validator] of Object.entries(shape)) {
    if (input[key] === undefined) continue;
    const res = validator.safeParse(input[key]);
    if (res.success) out[key] = res.data;
  }
  return out;
}

/**
 * Fault-tolerant parser for persisted JSON blobs: preserves valid fields while falling back to
 * defaults per-field on corrupted or outdated schemas.
 */
export function parseUserPreferences(raw: unknown): UserPreferences {
  const base = cloneDefaultUserPreferences();
  if (!isPlainRecord(raw)) return base;

  const candidate: Record<string, unknown> = {};
  for (const [section, shape] of Object.entries(SECTION_VALIDATORS)) {
    const rawSection = raw[section];
    if (!isPlainRecord(rawSection)) continue;
    const stripped = stripInvalidFields(rawSection, shape);
    if (section === "daily") {
      const normalizedViewMode = normalizeDailyViewMode(rawSection.viewMode);
      if (normalizedViewMode) stripped.viewMode = normalizedViewMode;
    }
    if (section === "library" && isPlainRecord(rawSection.displayOptions)) {
      stripped.displayOptions = stripInvalidFields(
        rawSection.displayOptions,
        libraryDisplayOptionsBaseShape,
      );
    }
    candidate[section] = stripped;
  }

  const parsedPatch = userPreferencesPatchSchema.safeParse(candidate);
  return parsedPatch.success ? mergeUserPreferences(base, parsedPatch.data) : base;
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
  base: UserPreferences,
  patch: UserPreferencesPatch,
): UserPreferences {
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
  };
}
