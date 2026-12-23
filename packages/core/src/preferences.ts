import { z } from "zod";

import {
  ACCENT_PRESETS,
  AGENDA_COLOR_MODES,
  AGENDA_SLOT_DENSITIES,
  AGENDA_VIEW_MODES,
  cloneDefaultUserPreferences,
  DEFAULT_HOME_VIEWS,
  EFFECTIVE_THEMES,
  INBOX_TABS,
  mergeUserPreferences,
  MOTION_PROFILES,
  normalizePersonalPromptTemplates,
  PERSONAL_PROMPT_BUILT_IN_KEYS,
  PERSONAL_PROMPT_TEMPLATE_MAX_COUNT,
  PERSONAL_PROMPT_TEMPLATE_MAX_PROMPT_LENGTH,
  PERSONAL_PROMPT_TEMPLATE_MAX_TITLE_LENGTH,
  PREFERRED_DARK_SURFACES,
  PREFERRED_LIGHT_SURFACES,
  PRIMARY_NAV_ITEM_IDS,
  READER_FONT_FAMILIES,
  READER_FONT_SIZES,
  READER_MEASURES,
  READER_PAPER_MODES,
  SEND_MESSAGE_KEYS,
  SHELL_STYLES,
  SIDEBAR_BADGE_STYLES,
  SIDEBAR_SECTION_IDS,
  SURFACE_THEMES,
  THEME_PREFERENCES,
  TYPESET_PRESETS,
  UI_DENSITIES,
  UI_SKIN_IDS,
  WEEK_START_DAYS,
  WORKSPACE_CANVAS_WIDTHS,
  type AccentPreset,
  type EffectiveTheme,
  type MotionProfile,
  type PreferredDarkSurface,
  type PreferredLightSurface,
  type PrimaryNavItemId,
  type ReaderFontFamilyPref,
  type ReaderFontSizePref,
  type ReaderMeasurePref,
  type ReaderPaperModePref,
  type ShellStyle,
  type SidebarSectionId,
  type SurfaceTheme,
  type ThemePreference,
  type TypesetPreset,
} from "./preferences-pure.ts";

export * from "./preferences-pure.ts";

import {
  LIBRARY_SORT_FIELDS,
  libraryViewModeSchema,
  sortDirectionSchema,
} from "./types/index.ts";
import { isPlainRecord } from "./utils/index.ts";

export const workspaceCanvasWidthSchema = z.enum(WORKSPACE_CANVAS_WIDTHS.values);

export const themePreferenceSchema = z.enum(THEME_PREFERENCES.values);

export const accentPresetSchema = z.enum(ACCENT_PRESETS.values);

export const shellStyleSchema = z.enum(SHELL_STYLES.values);

export const surfaceThemeSchema = z.enum(SURFACE_THEMES.values);

export const typesetPresetSchema = z.enum(TYPESET_PRESETS.values);

export const motionProfileSchema = z.enum(MOTION_PROFILES.values);

export const readerFontFamilySchema = z.enum(READER_FONT_FAMILIES.values);

export const readerFontSizeSchema = z.enum(READER_FONT_SIZES.values);

export const readerMeasureSchema = z.enum(READER_MEASURES.values);

export const readerPaperModeSchema = z.enum(READER_PAPER_MODES.values);

export const uiDensitySchema = z.enum(UI_DENSITIES.values);

export const uiSkinIdSchema = z.enum(UI_SKIN_IDS.values);

export interface ReaderTypographyPrefs {
  readonly fontFamily: ReaderFontFamilyPref;
  readonly fontSize: ReaderFontSizePref;
  readonly measure: ReaderMeasurePref;
  readonly paper: ReaderPaperModePref;
}


export const isThemePreference = THEME_PREFERENCES.is;
export const isAccentPreset = ACCENT_PRESETS.is;
export const isShellStyle = SHELL_STYLES.is;
export const isSurfaceTheme = SURFACE_THEMES.is;
export const isTypesetPreset = TYPESET_PRESETS.is;
export const isMotionProfile = MOTION_PROFILES.is;
export const isReaderFontFamily = READER_FONT_FAMILIES.is;
export const isReaderMeasure = READER_MEASURES.is;

export const preferredLightSurfaceSchema = z.enum(PREFERRED_LIGHT_SURFACES.values);

export const preferredDarkSurfaceSchema = z.enum(PREFERRED_DARK_SURFACES.values);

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
  themePreference: THEME_PREFERENCES.byKey.System,
  surfaceTheme: SURFACE_THEMES.byKey.Light,
  preferredLightSurface: PREFERRED_LIGHT_SURFACES.byKey.Light,
  preferredDarkSurface: PREFERRED_DARK_SURFACES.byKey.Dark,
  shellStyle: SHELL_STYLES.byKey.Flush,
  accentPreset: ACCENT_PRESETS.byKey.Mono,
  typesetPreset: TYPESET_PRESETS.byKey.Standard,
  motionProfile: MOTION_PROFILES.byKey.Comfort,
  hoverPeek: true,
});

export function cloneDefaultAppearancePreferences(): AppearancePreferences {
  return { ...DEFAULT_APPEARANCE_PREFERENCES };
}

export function isDarkSurfaceTheme(surface: SurfaceTheme): boolean {
  return surface === SURFACE_THEMES.byKey.Dark || surface === SURFACE_THEMES.byKey.DarkDimmed;
}

export function resolveEffectiveTheme(
  pref: ThemePreference,
  systemIsDark = false,
): EffectiveTheme {
  if (pref === THEME_PREFERENCES.byKey.Light || pref === THEME_PREFERENCES.byKey.Dark) return pref;
  return systemIsDark ? EFFECTIVE_THEMES.byKey.Dark : EFFECTIVE_THEMES.byKey.Light;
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
  if (effective === EFFECTIVE_THEMES.byKey.Dark) {
    return isDarkSurfaceTheme(storedSurface)
      ? storedSurface
      : (options?.preferredDark ?? SURFACE_THEMES.byKey.Dark);
  }
  return !isDarkSurfaceTheme(storedSurface)
    ? storedSurface
    : (options?.preferredLight ?? SURFACE_THEMES.byKey.Light);
}

export function resolveToggledSurfaceTheme(
  currentSurface: SurfaceTheme,
  options?: {
    readonly preferredLight?: PreferredLightSurface | undefined;
    readonly preferredDark?: PreferredDarkSurface | undefined;
  },
): SurfaceTheme {
  return isDarkSurfaceTheme(currentSurface)
    ? (options?.preferredLight ?? SURFACE_THEMES.byKey.Light)
    : (options?.preferredDark ?? SURFACE_THEMES.byKey.Dark);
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

export const agendaViewModeSchema = z.enum(AGENDA_VIEW_MODES.values);

export const agendaSlotDensitySchema = z.enum(AGENDA_SLOT_DENSITIES.values);

export const agendaColorModeSchema = z.enum(AGENDA_COLOR_MODES.values);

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

export const librarySortBySchema = z.enum([...LIBRARY_SORT_FIELDS.values, "space"]);
export type LibrarySortByPref = z.infer<typeof librarySortBySchema>;

export const threadsViewModeSchema = z.enum(["status", "conflicts"]);
export type ThreadsViewMode = z.infer<typeof threadsViewModeSchema>;

export const inboxTabSchema = z.enum(INBOX_TABS.values);

export const sidebarModeSchema = z.enum(["tree", "doc"]);
export type SidebarModePref = z.infer<typeof sidebarModeSchema>;

export const primaryNavItemIdSchema = z.enum(PRIMARY_NAV_ITEM_IDS.values);

export const sidebarSectionIdSchema = z.enum(SIDEBAR_SECTION_IDS.values);

export const sidebarBadgeStyleSchema = z.enum(SIDEBAR_BADGE_STYLES.values);

export const defaultHomeViewSchema = z.enum(DEFAULT_HOME_VIEWS.values);

export const sendMessageKeySchema = z.enum(SEND_MESSAGE_KEYS.values);

export const weekStartDaySchema = z.enum(WEEK_START_DAYS.values);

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
  showAiShortcuts: z.boolean(),
};
export const layoutPreferencesSchema = z.object({
  workspaceCanvasWidth: layoutBaseShape.workspaceCanvasWidth.default("fluid"),
  sidebarMode: layoutBaseShape.sidebarMode.default("tree"),
  showFormatBar: layoutBaseShape.showFormatBar.default(false),
  enableWorkspaceTabs: layoutBaseShape.enableWorkspaceTabs.default(false),
  defaultHomeView: layoutBaseShape.defaultHomeView.default("daily"),
  sendMessageKey: layoutBaseShape.sendMessageKey.default("mod-enter"),
  weekStartDay: layoutBaseShape.weekStartDay.default("monday"),
  showAiShortcuts: layoutBaseShape.showAiShortcuts.default(true),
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
  primaryNavOrder: z.array(primaryNavItemIdSchema).max(PRIMARY_NAV_ITEM_IDS.values.length),
  hiddenPrimaryNav: z.array(primaryNavItemIdSchema).max(PRIMARY_NAV_ITEM_IDS.values.length - 1),
  badgedPrimaryNav: z.array(primaryNavItemIdSchema).max(PRIMARY_NAV_ITEM_IDS.values.length),
  collapsedSections: z.array(sidebarSectionIdSchema).max(SIDEBAR_SECTION_IDS.values.length),
  badgeStyle: sidebarBadgeStyleSchema,
};
export const sidebarPreferencesSchema = z.object({
  primaryNavOrder: sidebarBaseShape.primaryNavOrder.default(() => [...PRIMARY_NAV_ITEM_IDS.values]),
  hiddenPrimaryNav: sidebarBaseShape.hiddenPrimaryNav.default(() => [] as PrimaryNavItemId[]),
  badgedPrimaryNav: sidebarBaseShape.badgedPrimaryNav.default(
    () => [] as PrimaryNavItemId[],
  ),
  collapsedSections: sidebarBaseShape.collapsedSections.default(
    () => ["tags"] as SidebarSectionId[],
  ),
  badgeStyle: sidebarBaseShape.badgeStyle.default("count"),
});

const appearanceBaseShape = {};
export const appearanceSectionSchema = z.object({});

export const personalPromptTemplateSchema = z.object({
  id: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(PERSONAL_PROMPT_TEMPLATE_MAX_TITLE_LENGTH),
  prompt: z.string().trim().min(1).max(PERSONAL_PROMPT_TEMPLATE_MAX_PROMPT_LENGTH),
  builtInKey: z.enum(PERSONAL_PROMPT_BUILT_IN_KEYS.values).optional(),
});

const personalPromptsBaseShape = {
  templates: z.array(personalPromptTemplateSchema).max(PERSONAL_PROMPT_TEMPLATE_MAX_COUNT),
};
export const personalPromptsPreferencesSchema = z.object({
  templates: personalPromptsBaseShape.templates.default(() =>
    cloneDefaultUserPreferences().personalPrompts.templates,
  ),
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
  personalPrompts: personalPromptsPreferencesSchema.default(() =>
    personalPromptsPreferencesSchema.parse({}),
  ),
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
  personalPrompts: z.object(personalPromptsBaseShape).partial().optional(),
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

export const DEFAULT_USER_PREFERENCES: UserPreferences = deepFreeze(cloneDefaultUserPreferences());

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
  personalPrompts: personalPromptsBaseShape,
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
    if (section === "personalPrompts" && "templates" in rawSection) {
      stripped.templates = normalizePersonalPromptTemplates(rawSection.templates);
    }
    candidate[section] = stripped;
  }

  const parsedPatch = userPreferencesPatchSchema.safeParse(candidate);
  return parsedPatch.success ? mergeUserPreferences(base, parsedPatch.data) : base;
}
