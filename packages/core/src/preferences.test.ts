import { describe, expect, test } from "bun:test";
import {
  agendaColorModeSchema,
  agendaPreferencesSchema,
  agendaSlotDensitySchema,
  agendaViewModeSchema,
  agendaWallClockSchema,
  appearanceSectionSchema,
  DEFAULT_APPEARANCE_PREFERENCES,
  DEFAULT_USER_PREFERENCES,
  dailyViewModeSchema,
  mergeUserPreferences,
  normalizeDailyViewMode,
  normalizePersonalPromptTemplates,
  parseUserPreferences,
  primaryNavItemIdSchema,
  userPreferencesPatchSchema,
} from "./preferences.ts";

describe("UserPreferences domain schema & helpers", () => {
  test("parses empty or malformed inputs into defaults and tolerates unknown legacy JSON keys cleanly", () => {
    expect(Object.keys(DEFAULT_APPEARANCE_PREFERENCES).sort()).toEqual([
      "accentPreset",
      "hoverPeek",
      "motionProfile",
      "preferredDarkSurface",
      "preferredLightSurface",
      "shellStyle",
      "surfaceTheme",
      "themePreference",
      "typesetPreset",
    ]);
    expect(parseUserPreferences(null)).toEqual(DEFAULT_USER_PREFERENCES);
    expect(DEFAULT_USER_PREFERENCES.library.displayOptions.showSplitPreview).toBe(true);
    expect(parseUserPreferences("not-an-object")).toEqual(DEFAULT_USER_PREFERENCES);
    expect(
      parseUserPreferences({
        tasks: { viewMode: "bogus", boardGroupBy: "priority" },
        reader: { measure: "full", paper: "invalid" },
        library: { displayOptions: { density: "compact", showTags: "nope" } },
        appearance: {
          themePreference: "dark",
          surfaceTheme: "dark",
          accentPreset: "sage",
          uiSkinId: "linear",
          iconPackPreference: "lucide",
          legacyDeprecatedFlag: false,
        },
        legacyUnknownSection: { staleKey: true },
      }),
    ).toEqual({
      ...DEFAULT_USER_PREFERENCES,
      tasks: {
        ...DEFAULT_USER_PREFERENCES.tasks,
        boardGroupBy: "priority",
      },
      reader: {
        ...DEFAULT_USER_PREFERENCES.reader,
        measure: "full",
      },
      library: {
        ...DEFAULT_USER_PREFERENCES.library,
        displayOptions: {
          ...DEFAULT_USER_PREFERENCES.library.displayOptions,
          density: "compact",
        },
      },
      appearance: {},
    });
    expect(appearanceSectionSchema.parse({})).toEqual({});
    expect(DEFAULT_USER_PREFERENCES.appearance).toEqual({});
    expect(
      userPreferencesPatchSchema.parse({
        appearance: {
          themePreference: "dark",
          surfaceTheme: "dark",
          accentPreset: "sage",
          uiSkinId: "linear",
          iconPackPreference: "lucide",
        },
      }),
    ).toEqual({ appearance: {} });

    expect(parseUserPreferences({ inbox: { defaultTab: "exceptions" } }).inbox.defaultTab).toBe(
      "exceptions",
    );
    expect(parseUserPreferences({ inbox: { defaultTab: "digest" } }).inbox.defaultTab).toBe(
      "digest",
    );
    expect(parseUserPreferences({ inbox: { defaultTab: "clips" } }).inbox.defaultTab).toBe(
      "clips",
    );
    expect(parseUserPreferences({ inbox: { defaultTab: "snoozed" } }).inbox.defaultTab).toBe(
      "snoozed",
    );
    // Unrecognized enum values (whether legacy names or arbitrary invalid strings) are stripped
    // and fall back to DEFAULT_USER_PREFERENCES.inbox.defaultTab ("exceptions").
    expect(parseUserPreferences({ inbox: { defaultTab: "approvals" } }).inbox.defaultTab).toBe(
      DEFAULT_USER_PREFERENCES.inbox.defaultTab,
    );
    expect(parseUserPreferences({ inbox: { defaultTab: "bogus" } }).inbox.defaultTab).toBe(
      DEFAULT_USER_PREFERENCES.inbox.defaultTab,
    );
  });

  test("deep-merges partial preference patches without dropping siblings", () => {
    const step1 = mergeUserPreferences(DEFAULT_USER_PREFERENCES, {
      tasks: { viewMode: "board", boardGroupBy: "priority" },
      library: {
        viewMode: "table",
        displayOptions: { density: "compact" },
      },
      layout: { workspaceCanvasWidth: "centered" },
      reader: { measure: "full", paper: "sepia" },
    });

    const step2 = mergeUserPreferences(step1, {
      tasks: { viewMode: "agenda" },
      library: {
        sortBy: "title",
        displayOptions: { showProperties: true },
      },
    });

    expect(step2.tasks.viewMode).toBe("agenda");
    expect(step2.tasks.boardGroupBy).toBe("priority");
    expect(step2.library.viewMode).toBe("table");
    expect(step2.library.sortBy).toBe("title");
    expect(step2.library.displayOptions.density).toBe("compact");
    expect(step2.library.displayOptions.showProperties).toBe(true);
    expect(step2.library.displayOptions.showExcerpt).toBe(true);
    expect(step2.layout.workspaceCanvasWidth).toBe("centered");
    expect(step2.reader.measure).toBe("full");
    expect(step2.reader.paper).toBe("sepia");
  });

  test("patch schema validates allowed literals including 'full' reader measure", () => {
    expect(
      userPreferencesPatchSchema.safeParse({
        layout: { workspaceCanvasWidth: "centered", sidebarMode: "doc", showFormatBar: true },
        reader: { measure: "full" },
        inbox: { defaultTab: "clips" },
      }).success,
    ).toBe(true);

    expect(
      userPreferencesPatchSchema.safeParse({
        reader: { measure: "120ch" },
      }).success,
    ).toBe(false);
  });

  test("patch schema does not inject default values for omitted sibling fields", () => {
    expect(userPreferencesPatchSchema.parse({ layout: { sidebarMode: "doc" } })).toEqual({
      layout: { sidebarMode: "doc" },
    });
    expect(
      userPreferencesPatchSchema.parse({
        tasks: { statusFilter: "all", showCardDetails: true },
        daily: { focusRailOpen: true },
        library: { displayOptions: { showEmptyDailies: true } },
        threads: { hostFilter: "bb" },
        inbox: { defaultTab: "digest" },
        reader: { fontSize: "lg" },
        sidebar: { hiddenPrimaryNav: ["projects"], badgeStyle: "dot" },
      }),
    ).toEqual({
      tasks: { statusFilter: "all", showCardDetails: true },
      daily: { focusRailOpen: true },
      library: { displayOptions: { showEmptyDailies: true } },
      threads: { hostFilter: "bb" },
      inbox: { defaultTab: "digest" },
      reader: { fontSize: "lg" },
      sidebar: { hiddenPrimaryNav: ["projects"], badgeStyle: "dot" },
    });
  });

  test("normalizes Daily view modes: outline | document | tasks, with legacy kanban coerced to outline", () => {
    expect(dailyViewModeSchema.options).toEqual(["outline", "document", "tasks"]);
    expect(normalizeDailyViewMode("document")).toBe("document");
    expect(normalizeDailyViewMode("kanban")).toBe("outline");
    expect(normalizeDailyViewMode("board")).toBeUndefined();
    expect(normalizeDailyViewMode(undefined)).toBeUndefined();

    expect(parseUserPreferences({ daily: { viewMode: "document" } }).daily.viewMode).toBe(
      "document",
    );
    expect(parseUserPreferences({ daily: { viewMode: "kanban" } }).daily.viewMode).toBe("outline");
    expect(parseUserPreferences({ daily: { viewMode: "bogus" } }).daily.viewMode).toBe("outline");
    expect(
      parseUserPreferences({ daily: { viewMode: "kanban", focusRailOpen: true } }).daily,
    ).toEqual({ viewMode: "outline", focusRailOpen: true });
  });

  test("normalizes sidebar primaryNavOrder and merges sidebar customization safely", () => {
    const parsed = parseUserPreferences({
      sidebar: {
        primaryNavOrder: ["library", "daily"],
        hiddenPrimaryNav: ["projects", "projects"],
        collapsedSections: ["pinned", "tags"],
        badgeStyle: "dot",
      },
      tasks: { showCardDetails: true },
    });
    expect(parsed.sidebar.primaryNavOrder).toEqual([
      "library",
      "daily",
      "inbox",
      "tasks",
      "projects",
    ]);
    expect(primaryNavItemIdSchema.parse("projects")).toBe("projects");
    expect(parsed.sidebar.hiddenPrimaryNav).toEqual(["projects"]);
    expect(parsed.sidebar.collapsedSections).toEqual(["pinned", "tags"]);
    expect(parsed.sidebar.badgeStyle).toBe("dot");
    expect(parsed.tasks.showCardDetails).toBe(true);
  });

  test("backfills the agenda slice for legacy stores that never persisted `agenda`", () => {
    expect(DEFAULT_USER_PREFERENCES.agenda).toEqual({
      defaultView: "timeGridDay",
      workHoursStart: "09:00",
      workHoursEnd: "18:00",
      slotDensity: "standard",
      colorMode: "space",
      showWeekends: true,
      secondaryTimezone: null,
      sidebarCollapsed: false,
      showCompleted: true,
    });

    const legacy = parseUserPreferences({
      tasks: { viewMode: "agenda" },
      layout: { sidebarMode: "tree" },
    });
    expect(legacy.agenda).toEqual(DEFAULT_USER_PREFERENCES.agenda);
    expect(parseUserPreferences(null).agenda).toEqual(DEFAULT_USER_PREFERENCES.agenda);
  });

  test("validates agenda enum, wall-clock and timezone fields while falling back on invalid values", () => {
    expect(
      agendaViewModeSchema.options,
    ).toEqual([
      "timeGridDay",
      "timeGridThreeDay",
      "timeGridWorkWeek",
      "timeGridWeek",
      "dayGridMonth",
      "listWeek",
    ]);
    expect(agendaSlotDensitySchema.options).toEqual(["compact", "standard", "comfortable"]);
    expect(agendaColorModeSchema.options).toEqual(["space", "project", "priority"]);

    const parsed = parseUserPreferences({
      agenda: {
        defaultView: "timeGridWorkWeek",
        workHoursStart: "07:30",
        workHoursEnd: "19:45",
        slotDensity: "compact",
        colorMode: "priority",
        showWeekends: false,
        secondaryTimezone: "America/New_York",
        sidebarCollapsed: true,
        showCompleted: false,
      },
    });
    expect(parsed.agenda).toEqual({
      defaultView: "timeGridWorkWeek",
      workHoursStart: "07:30",
      workHoursEnd: "19:45",
      slotDensity: "compact",
      colorMode: "priority",
      showWeekends: false,
      secondaryTimezone: "America/New_York",
      sidebarCollapsed: true,
      showCompleted: false,
    });

    // Invalid literals are stripped per-field so valid siblings survive intact.
    const invalid = parseUserPreferences({
      agenda: {
        defaultView: "timeGridYear",
        workHoursStart: "9:00",
        workHoursEnd: "25:00",
        slotDensity: "dense",
        colorMode: "tag",
        showWeekends: "yes",
        secondaryTimezone: 42,
        sidebarCollapsed: true,
        showCompleted: false,
      },
    });
    expect(invalid.agenda).toEqual({
      ...DEFAULT_USER_PREFERENCES.agenda,
      sidebarCollapsed: true,
      showCompleted: false,
    });
    expect(agendaWallClockSchema.safeParse("00:00").success).toBe(true);
    expect(agendaWallClockSchema.safeParse("23:59").success).toBe(true);
    expect(agendaWallClockSchema.safeParse("24:00").success).toBe(false);
    expect(agendaWallClockSchema.safeParse("09:60").success).toBe(false);
    expect(agendaPreferencesSchema.safeParse({ workHoursStart: "08:00" }).success).toBe(true);
  });

  test("merges agenda patches without dropping sibling fields or injecting defaults", () => {
    expect(userPreferencesPatchSchema.parse({ agenda: { defaultView: "listWeek" } })).toEqual({
      agenda: { defaultView: "listWeek" },
    });
    const merged = mergeUserPreferences(DEFAULT_USER_PREFERENCES, {
      agenda: { colorMode: "project", workHoursStart: "08:15" },
    });
    expect(merged.agenda).toEqual({
      ...DEFAULT_USER_PREFERENCES.agenda,
      colorMode: "project",
      workHoursStart: "08:15",
    });
    expect(
      userPreferencesPatchSchema.safeParse({ agenda: { defaultView: "timeGridFortnight" } })
        .success,
    ).toBe(false);
  });

  test("defaults layout.showAiShortcuts to true, backfills legacy payloads, and merges patches cleanly", () => {
    expect(DEFAULT_USER_PREFERENCES.layout.showAiShortcuts).toBe(true);

    const legacy = parseUserPreferences({
      layout: { workspaceCanvasWidth: "centered", sidebarMode: "doc" },
    });
    expect(legacy.layout).toEqual({
      ...DEFAULT_USER_PREFERENCES.layout,
      workspaceCanvasWidth: "centered",
      sidebarMode: "doc",
      showAiShortcuts: true,
    });

    const invalid = parseUserPreferences({
      layout: { showAiShortcuts: "yes", showFormatBar: true },
    });
    expect(invalid.layout.showAiShortcuts).toBe(true);
    expect(invalid.layout.showFormatBar).toBe(true);

    const patched = mergeUserPreferences(legacy, {
      layout: { showAiShortcuts: false },
    });
    expect(patched.layout.showAiShortcuts).toBe(false);
    expect(patched.layout.workspaceCanvasWidth).toBe("centered");
    expect(patched.layout.sidebarMode).toBe("doc");

    expect(userPreferencesPatchSchema.parse({ layout: { showAiShortcuts: false } })).toEqual({
      layout: { showAiShortcuts: false },
    });
  });

  test("normalizePersonalPromptTemplates slices ids before deduplication", () => {
    const longPrefix = "p".repeat(64);
    const normalized = normalizePersonalPromptTemplates([
      { id: `${longPrefix}-one`, title: "First", prompt: "First prompt" },
      { id: `${longPrefix}-two`, title: "Second", prompt: "Second prompt" },
    ]);
    expect(normalized).toHaveLength(1);
    expect(normalized[0]?.id).toBe(longPrefix);
    expect(normalized[0]?.title).toBe("First");
  });
});
