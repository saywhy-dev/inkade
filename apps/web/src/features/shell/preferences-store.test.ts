import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { DEFAULT_APPEARANCE_PREFERENCES, DEFAULT_USER_PREFERENCES } from "@inkade/core";
import { mergePreferencesPatches } from "./preferences/preferences-merge.ts";
import {
  syncAppearanceToDocument,
  usePreferencesStore,
  USER_PREFERENCES_STORAGE_KEY,
} from "./preferences-store.ts";
import { resetPreferencesStoreForTests } from "./preferences-store.test-support.ts";

function installMemoryDom(systemIsDark = false) {
  const store = new Map<string, string>();
  const classes = new Set<string>();
  const dataset: Record<string, string | undefined> = {};

  const mockStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };

  const mockWindow = {
    localStorage: mockStorage,
    matchMedia: () => ({
      matches: systemIsDark,
      media: "(prefers-color-scheme: dark)",
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => true,
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  };

  const mockDocument = {
    documentElement: {
      dataset,
      classList: {
        add: (cls: string) => {
          classes.add(cls);
        },
        remove: (cls: string) => {
          classes.delete(cls);
        },
        toggle: (cls: string, force?: boolean) => {
          if (force === undefined) {
            if (classes.has(cls)) classes.delete(cls);
            else classes.add(cls);
          } else if (force) {
            classes.add(cls);
          } else {
            classes.delete(cls);
          }
          return classes.has(cls);
        },
        contains: (cls: string) => classes.has(cls),
      },
    },
  };

  Object.defineProperty(globalThis, "window", {
    value: mockWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "document", {
    value: mockDocument,
    configurable: true,
    writable: true,
  });

  return { store, classes, dataset };
}

const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");

beforeEach(() => {
  installMemoryDom(false);
  resetPreferencesStoreForTests();
});

afterEach(() => {
  if (originalWindowDescriptor) {
    Object.defineProperty(globalThis, "window", originalWindowDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "window");
  }
  if (originalDocumentDescriptor) {
    Object.defineProperty(globalThis, "document", originalDocumentDescriptor);
  } else {
    Reflect.deleteProperty(globalThis, "document");
  }
});

describe("apps/web unified Zustand preferences store", () => {
  test("initializes defaults and persists solely under inkade:preferences:v1 with zero legacy mirrors", () => {
    const { store, dataset } = installMemoryDom(false);
    resetPreferencesStoreForTests();

    const state = usePreferencesStore.getState();
    expect(state.preferences).toEqual(DEFAULT_USER_PREFERENCES);
    expect(state.shellStyle).toBe(DEFAULT_APPEARANCE_PREFERENCES.shellStyle);
    expect(state.surfaceTheme).toBe(DEFAULT_APPEARANCE_PREFERENCES.surfaceTheme);
    expect(state.accentPreset).toBe(DEFAULT_APPEARANCE_PREFERENCES.accentPreset);

    state.updatePreferences({
      library: { viewMode: "grid" },
      reader: { measure: "full", paper: "sepia", fontFamily: "serif" },
    });
    state.setShellStyle("flush");

    const persistedRaw = store.get(USER_PREFERENCES_STORAGE_KEY);
    expect(persistedRaw).toBeDefined();
    expect(Array.from(store.keys())).toEqual([USER_PREFERENCES_STORAGE_KEY]);

    const parsed = JSON.parse(persistedRaw ?? "{}") as {
      readonly state?: {
        readonly preferences?: typeof DEFAULT_USER_PREFERENCES;
        readonly shellStyle?: string;
      };
    };
    expect(parsed.state?.preferences?.library.viewMode).toBe("grid");
    expect(parsed.state?.preferences?.reader.measure).toBe("full");
    expect(parsed.state?.shellStyle).toBe("flush");

    expect(dataset["shell"]).toBe("flush");
    expect(dataset["paper"]).toBe("sepia");
    expect(dataset["readerFont"]).toBe("serif");
    expect(dataset["readerMeasure"]).toBe("full");
  });

  test("surface theme mutations remember crisp vs dimmed variants and sync dark class", () => {
    const { classes, dataset } = installMemoryDom(false);
    resetPreferencesStoreForTests();

    usePreferencesStore.getState().setSurfaceTheme("dark-dimmed", { freezeTransitions: false });
    expect(classes.has("dark")).toBe(true);
    expect(dataset["surface"]).toBe("dark-dimmed");
    expect(usePreferencesStore.getState().themePreference).toBe("dark");
    expect(usePreferencesStore.getState().preferredDarkSurface).toBe("dark-dimmed");

    usePreferencesStore.getState().setThemePreference("light", { freezeTransitions: false });
    expect(classes.has("dark")).toBe(false);
    expect(dataset["surface"]).toBe("light");

    usePreferencesStore.getState().setThemePreference("dark", { freezeTransitions: false });
    expect(classes.has("dark")).toBe(true);
    expect(dataset["surface"]).toBe("dark-dimmed");
  });

  test("resetAppearancePreferences atomically restores dark/light preferred surfaces and appearance defaults", () => {
    const { dataset } = installMemoryDom(true);
    resetPreferencesStoreForTests();
    const store = usePreferencesStore.getState();
    store.setSurfaceTheme("dark-dimmed", { freezeTransitions: false });
    store.setAccentPreset("terracotta");
    store.setShellStyle("inset");
    store.setTypesetPreset("relaxed");
    store.setMotionProfile("reduced-pulse");
    store.setUiSkinId("linear");
    store.setIconPackPreference("phosphor");
    store.setHoverPeek(false);

    usePreferencesStore.getState().resetAppearancePreferences();
    const after = usePreferencesStore.getState();
    expect(after.preferredDarkSurface).toBe(DEFAULT_APPEARANCE_PREFERENCES.preferredDarkSurface);
    expect(after.preferredLightSurface).toBe(DEFAULT_APPEARANCE_PREFERENCES.preferredLightSurface);
    expect(after.surfaceTheme).toBe(DEFAULT_APPEARANCE_PREFERENCES.surfaceTheme);
    expect(after.themePreference).toBe(DEFAULT_APPEARANCE_PREFERENCES.themePreference);
    expect(after.accentPreset).toBe(DEFAULT_APPEARANCE_PREFERENCES.accentPreset);
    expect(after.shellStyle).toBe(DEFAULT_APPEARANCE_PREFERENCES.shellStyle);
    expect(after.typesetPreset).toBe(DEFAULT_APPEARANCE_PREFERENCES.typesetPreset);
    expect(after.motionProfile).toBe(DEFAULT_APPEARANCE_PREFERENCES.motionProfile);
    expect(after.hoverPeek).toBe(DEFAULT_APPEARANCE_PREFERENCES.hoverPeek);
    expect(after.uiSkinId).toBe("inkade");
    expect(after.iconPackPreference).toBe("auto");
    // Under system dark, reset now resolves to the crisp default dark instead of dark-dimmed.
    expect(dataset["surface"]).toBe("dark");
  });

  test("rehydrates fault-tolerantly from inkade:preferences:v1 on corrupted partial payloads", async () => {
    const { store, dataset } = installMemoryDom(true);
    store.set(
      USER_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        state: {
          preferences: {
            library: { viewMode: "table", sortBy: "invalid-field" },
            reader: { paper: "sepia", measure: "not-a-measure" },
          },
          shellStyle: "flush",
          accentPreset: "broken-accent",
          typesetPreset: "relaxed",
          motionProfile: "reduced-pulse",
          legacyDeprecatedToggle: false,
        },
      }),
    );

    await usePreferencesStore.persist.rehydrate();
    const state = usePreferencesStore.getState();
    expect(state).not.toHaveProperty("legacyDeprecatedToggle");

    expect(state.preferences.library.viewMode).toBe("table");
    expect(state.preferences.library.sortBy).toBe("updatedAt");
    expect(state.preferences.reader.paper).toBe("sepia");
    expect(state.preferences.reader.measure).toBe("72ch");
    expect(state.shellStyle).toBe("flush");
    expect(state.accentPreset).toBe("mono");
    expect(state.typesetPreset).toBe("relaxed");
    expect(state.motionProfile).toBe("reduced-pulse");

    syncAppearanceToDocument(state);
    expect(dataset["shell"]).toBe("flush");
    expect(dataset["typeset"]).toBe("relaxed");
    expect(dataset["motion"]).toBe("reduced-pulse");
    expect(state.iconPackPreference).toBe("auto");
  });

  test("rehydrate falls back all 7 removed skin IDs to inkade and removed pixel icon pack to auto even from non-default memory state", async () => {
    const { store } = installMemoryDom(false);
    for (const removedSkin of [
      "sketch",
      "xp",
      "windows-98",
      "cuicui",
      "modern-apple",
      "mastra",
      "rig",
    ] as const) {
      resetPreferencesStoreForTests();
      usePreferencesStore.getState().setUiSkinId("linear");
      expect(usePreferencesStore.getState().uiSkinId).toBe("linear");
      store.set(
        USER_PREFERENCES_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          state: { uiSkinId: removedSkin },
        }),
      );
      await usePreferencesStore.persist.rehydrate();
      expect(usePreferencesStore.getState().uiSkinId).toBe("inkade");
    }

    // Cold-start + rehydrate for deprecated pixel icon pack
    resetPreferencesStoreForTests();
    usePreferencesStore.getState().setIconPackPreference("phosphor");
    expect(usePreferencesStore.getState().iconPackPreference).toBe("phosphor");
    store.set(
      USER_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        state: { iconPackPreference: "pixel" },
      }),
    );
    await usePreferencesStore.persist.rehydrate();
    expect(usePreferencesStore.getState().iconPackPreference).toBe("auto");
  });

  test("persists iconPackPreference and falls back to auto on invalid stored values", async () => {
    const { store } = installMemoryDom(false);

    expect(usePreferencesStore.getState().iconPackPreference).toBe("auto");
    usePreferencesStore.getState().setPreviewIconPackPreference("solar-duotone");
    expect(usePreferencesStore.getState().previewIconPackPreference).toBe("solar-duotone");

    usePreferencesStore.getState().setIconPackPreference("lucide");
    expect(usePreferencesStore.getState().iconPackPreference).toBe("lucide");
    expect(usePreferencesStore.getState().previewIconPackPreference).toBeNull();

    const persisted = JSON.parse(store.get(USER_PREFERENCES_STORAGE_KEY) ?? "{}") as {
      state?: { iconPackPreference?: string };
    };
    expect(persisted.state?.iconPackPreference).toBe("lucide");

    store.set(
      USER_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        state: {
          iconPackPreference: "not-a-valid-pack",
        },
      }),
    );
    resetPreferencesStoreForTests();
    await usePreferencesStore.persist.rehydrate();
    expect(usePreferencesStore.getState().iconPackPreference).toBe("auto");
  });

  test("keeps all appearance preferences strictly device-local without queueing pendingServerPatch or being overwritten by applyServerRecord", () => {
    installMemoryDom(false);
    resetPreferencesStoreForTests();

    const store = usePreferencesStore.getState();
    store.setThemePreference("dark", { freezeTransitions: false });
    store.setSurfaceTheme("dark-dimmed", { freezeTransitions: false });
    store.setAccentPreset("terracotta");
    store.setUiSkinId("linear");
    store.setIconPackPreference("phosphor");
    store.setShellStyle("inset");
    store.setTypesetPreset("relaxed");
    store.setMotionProfile("reduced-pulse");
    store.setHoverPeek(false);

    expect(usePreferencesStore.getState().pendingServerPatch).toBeNull();

    usePreferencesStore.getState().applyServerRecord({
      preferences: {
        ...DEFAULT_USER_PREFERENCES,
        reader: { ...DEFAULT_USER_PREFERENCES.reader, paper: "sepia" },
      },
      updatedAt: "2026-12-10T00:00:00.000Z",
    });

    const afterServer = usePreferencesStore.getState();
    expect(afterServer.themePreference).toBe("dark");
    expect(afterServer.surfaceTheme).toBe("dark-dimmed");
    expect(afterServer.accentPreset).toBe("terracotta");
    expect(afterServer.uiSkinId).toBe("linear");
    expect(afterServer.iconPackPreference).toBe("phosphor");
    expect(afterServer.shellStyle).toBe("inset");
    expect(afterServer.typesetPreset).toBe("relaxed");
    expect(afterServer.motionProfile).toBe("reduced-pulse");
    expect(afterServer.hoverPeek).toBe(false);
    expect(afterServer.preferences.reader.paper).toBe("sepia");
  });

  test("persists validated customHotkeys locally without queueing pendingServerPatch and resets on identity reset", async () => {
    const { store } = installMemoryDom(false);
    resetPreferencesStoreForTests();

    usePreferencesStore.getState().setCustomHotkeys({ "go-daily": ["Z", "D"], "quick-capture": null });
    expect(usePreferencesStore.getState().pendingServerPatch).toBeNull();
    expect(usePreferencesStore.getState().customHotkeys).toEqual({
      "go-daily": ["Z", "D"],
      "quick-capture": null,
    });

    usePreferencesStore.getState().resetPreferences();
    expect(usePreferencesStore.getState().customHotkeys).toEqual({
      "go-daily": ["Z", "D"],
      "quick-capture": null,
    });

    usePreferencesStore.getState().applyServerRecord({
      preferences: DEFAULT_USER_PREFERENCES,
      updatedAt: "2026-12-10T00:00:00.000Z",
    });
    expect(usePreferencesStore.getState().customHotkeys).toEqual({
      "go-daily": ["Z", "D"],
      "quick-capture": null,
    });

    resetPreferencesStoreForTests();
    store.set(
      USER_PREFERENCES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        state: {
          customHotkeys: {
            "go-daily": ["Z", "D"],
            "quick-capture": null,
            "unknown-id": "Mod+X",
            "open-shortcuts": "Shift+/",
            "go-inbox": ["A", "B", "C", "D", "E"],
            "go-tasks": { nested: true },
            "go-library": "",
          },
        },
      }),
    );
    await usePreferencesStore.persist.rehydrate();
    expect(usePreferencesStore.getState().customHotkeys).toEqual({
      "go-daily": ["Z", "D"],
      "quick-capture": null,
    });

    usePreferencesStore.getState().resetCustomHotkeys();
    expect(usePreferencesStore.getState().customHotkeys).toEqual({});
  });

  test("mergePreferencesPatches preserves personalPrompts bidirectionally with layout patches", () => {
    const promptsPatch = {
      personalPrompts: {
        templates: [{ id: "ppt_1", title: "Tighten", prompt: "Make concise." }],
      },
    };
    const layoutPatch = {
      layout: { showAiShortcuts: false },
    };

    expect(mergePreferencesPatches(layoutPatch, promptsPatch)).toEqual({
      layout: { showAiShortcuts: false },
      personalPrompts: promptsPatch.personalPrompts,
    });
    expect(mergePreferencesPatches(promptsPatch, layoutPatch)).toEqual({
      layout: { showAiShortcuts: false },
      personalPrompts: promptsPatch.personalPrompts,
    });
  });
});
