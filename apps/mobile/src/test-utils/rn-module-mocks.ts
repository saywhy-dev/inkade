import { Database } from "bun:sqlite";
import { mock } from "bun:test";
import type { UserPreferencesPatch } from "@inkade/core";
import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import type {
  ExpoSqliteBindValue,
  ExpoSqliteDatabaseLike,
  ExpoSqliteStatementTarget,
} from "../storage/sync-sqlite-store.ts";
import { readAllThemePrefs, type ThemePrefKey, type ThemePrefsState } from "../theme/theme-prefs.ts";
import { buildMobileTheme, type MobileTheme } from "../theme/tokens.ts";
import {
  clearRecordedWebViewScripts,
  MOCK_SVG_EXPORTS,
  MockActivityIndicator,
  MockAnimated,
  MockEasing,
  MockFlatList,
  MockLegendList,
  MockModal,
  MockPlatform,
  MockPressable,
  MockRefreshControl,
  MockScrollView,
  MockStyleSheet,
  MockSwitch,
  MockText,
  MockTextInput,
  MockView,
  MockWebView,
} from "./rn-mock-primitives.ts";
import {
  getMockPathname,
  getMockSegments,
  MOCK_SAFE_AREA_INSETS,
  resetMockKeyboard,
  resetMockRouteLocation,
  subscribeMockKeyboard,
} from "./rn-mock-host-env.ts";

export interface RouterCall {
  readonly method: "push" | "replace" | "back" | "setParams";
  readonly target?: unknown;
}

const routerCalls: RouterCall[] = [];
let currentRouteParams: Record<string, string | string[] | undefined> = {};
let canGoBackFlag = true;
const secureStoreMemory = new Map<string, string>();
const sqliteMemoryDbs = new Map<string, ExpoSqliteDatabaseLike>();
let clipboardText = "";
let staticMocksInstalled = false;

export function getRouterCalls(): readonly RouterCall[] {
  return routerCalls;
}

export function setMockRouteParams(
  params: Readonly<Record<string, string | string[] | undefined>>,
): void {
  currentRouteParams = { ...params };
}

export function setMockCanGoBack(value: boolean): void {
  canGoBackFlag = value;
}

export function setMockClipboardText(value: string): void {
  clipboardText = value;
}

export function getMockSecureStore(): Map<string, string> {
  return secureStoreMemory;
}

export function resetRnMocks(): void {
  routerCalls.length = 0;
  currentRouteParams = {};
  canGoBackFlag = true;
  clipboardText = "";
  resetMockRouteLocation();
  resetMockKeyboard();
  secureStoreMemory.clear();
  clearRecordedWebViewScripts();
}

export function resetMockSqliteDbs(): void {
  sqliteMemoryDbs.clear();
}

function openInMemoryExpoSqlite(dbName: string): ExpoSqliteDatabaseLike {
  const existing = sqliteMemoryDbs.get(dbName);
  if (existing) return existing;
  const db = new Database(":memory:");
  let txDepth = 0;

  const target: ExpoSqliteStatementTarget = {
    execAsync(source) {
      db.exec(source);
      return Promise.resolve();
    },
    runAsync(source, params) {
      const res = db.query(source).run(...params);
      return Promise.resolve({
        changes: res.changes,
        lastInsertRowId: Number(res.lastInsertRowid),
      });
    },
    getFirstAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T | null> {
      return Promise.resolve((db.query(source).get(...params) as T | undefined) ?? null);
    },
    getAllAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T[]> {
      return Promise.resolve(db.query(source).all(...params) as T[]);
    },
  };

  const wrapped: ExpoSqliteDatabaseLike = {
    ...target,
    async withExclusiveTransactionAsync(task) {
      if (txDepth > 0) {
        await task(target);
        return;
      }
      txDepth += 1;
      db.exec("BEGIN IMMEDIATE");
      try {
        await task(target);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
  };

  sqliteMemoryDbs.set(dbName, wrapped);
  return wrapped;
}

function buildReactNativeMock(): Record<string, unknown> {
  return {
    Platform: MockPlatform,
    StyleSheet: MockStyleSheet,
    Animated: MockAnimated,
    Easing: MockEasing,
    PanResponder: { create: () => ({ panHandlers: {} }) },
    Dimensions: {
      get: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
      addEventListener: () => ({ remove: () => undefined }),
    },
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
    useColorScheme: () => "light" as const,
    Appearance: {
      getColorScheme: () => "light" as const,
      addChangeListener: () => ({ remove: () => undefined }),
    },
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(true),
      addEventListener: () => ({ remove: () => undefined }),
    },
    AppState: {
      currentState: "active",
      addEventListener: () => ({ remove: () => undefined }),
    },
    Keyboard: {
      dismiss: () => undefined,
      addListener: subscribeMockKeyboard,
    },
    BackHandler: {
      addEventListener: () => ({ remove: () => undefined }),
    },
    Linking: {
      openURL: () => Promise.resolve(),
      canOpenURL: () => Promise.resolve(true),
      addEventListener: () => ({ remove: () => undefined }),
    },
    View: MockView,
    Text: MockText,
    Pressable: MockPressable,
    TextInput: MockTextInput,
    Switch: MockSwitch,
    ScrollView: MockScrollView,
    RefreshControl: MockRefreshControl,
    KeyboardAvoidingView: MockView,
    ActivityIndicator: MockActivityIndicator,
    Modal: MockModal,
    FlatList: MockFlatList,
  };
}

interface FallbackThemeContextValue {
  readonly theme: MobileTheme;
  readonly prefs: ThemePrefsState;
  readonly systemReduceMotion: boolean;
  readonly pendingPreferencesPatch: UserPreferencesPatch | null;
  getLocallyOverriddenKeys: () => ReadonlySet<ThemePrefKey>;
  clearLocallyOverriddenKeys: () => void;
  clearPendingPreferencesPatch: () => void;
  setSurfacePreference: (next: ThemePrefsState["surface"]) => void;
  setAccentPreset: (next: ThemePrefsState["accent"]) => void;
  setUiSkinId: (next: ThemePrefsState["uiSkinId"]) => void;
  setPaperMode: (next: ThemePrefsState["paper"]) => void;
  setReaderFont: (next: ThemePrefsState["readerFont"]) => void;
  setFontSize: (next: ThemePrefsState["fontSize"]) => void;
  setTypesetPreset: (next: ThemePrefsState["typeset"]) => void;
  setMotionProfile: (next: ThemePrefsState["motionProfile"]) => void;
  applyRemoteThemePrefs: (patch: Partial<ThemePrefsState>) => void;
}

const FallbackThemeContext = createContext<FallbackThemeContextValue | null>(null);

function FallbackMobileThemeProvider({
  children,
}: {
  readonly children: React.ReactNode;
}): React.ReactElement {
  const [prefs, setPrefs] = useState<ThemePrefsState>(() => readAllThemePrefs());
  const theme = useMemo(
    () =>
      buildMobileTheme({
        preference: prefs.surface,
        systemScheme: "light",
        accentPreset: prefs.accent,
        uiSkinId: prefs.uiSkinId,
        paperMode: prefs.paper,
        readerFont: prefs.readerFont,
        fontSize: prefs.fontSize,
        typesetPreset: prefs.typeset,
        motionProfile: prefs.motionProfile,
        systemReduceMotion: true,
        platformOs: "ios",
      }),
    [prefs],
  );
  const updateField = useCallback(
    <K extends ThemePrefKey>(key: K) =>
      (next: ThemePrefsState[K]) => {
        setPrefs((prev) => ({ ...prev, [key]: next }));
      },
    [],
  );
  const value = useMemo<FallbackThemeContextValue>(
    () => ({
      theme,
      prefs,
      systemReduceMotion: true,
      pendingPreferencesPatch: null,
      getLocallyOverriddenKeys: () => new Set(),
      clearLocallyOverriddenKeys: () => undefined,
      clearPendingPreferencesPatch: () => undefined,
      setSurfacePreference: updateField("surface"),
      setAccentPreset: updateField("accent"),
      setUiSkinId: updateField("uiSkinId"),
      setPaperMode: updateField("paper"),
      setReaderFont: updateField("readerFont"),
      setFontSize: updateField("fontSize"),
      setTypesetPreset: updateField("typeset"),
      setMotionProfile: updateField("motionProfile"),
      applyRemoteThemePrefs: (patch) => setPrefs((prev) => ({ ...prev, ...patch })),
    }),
    [prefs, theme, updateField],
  );
  return React.createElement(FallbackThemeContext.Provider, { value }, children);
}

function useFallbackMobileTheme(): FallbackThemeContextValue {
  const ctx = useContext(FallbackThemeContext);
  if (!ctx) {
    throw new Error("useMobileTheme must be used inside InkadeMobileThemeProvider");
  }
  return ctx;
}

function installExpoCoreMocks(): void {
  const mockRouter = {
    push: (target: unknown) => routerCalls.push({ method: "push", target }),
    replace: (target: unknown) => routerCalls.push({ method: "replace", target }),
    back: () => routerCalls.push({ method: "back" }),
    canGoBack: () => canGoBackFlag,
    setParams: (target: unknown) => routerCalls.push({ method: "setParams", target }),
  };
  void mock.module("expo-router", () => ({
    router: mockRouter,
    useLocalSearchParams: () => currentRouteParams,
    useGlobalSearchParams: () => currentRouteParams,
    usePathname: () => getMockPathname(),
    useSegments: () => getMockSegments(),
    Redirect: ({ href }: { readonly href: string }) =>
      React.createElement("div", { "data-testid": "expo-router-redirect", "data-href": href }),
    Stack: Object.assign(({ children }: { readonly children?: React.ReactNode }) => children ?? null, {
      Screen: () => null,
    }),
  }));
  void mock.module("expo-router/js-tabs", () => ({
    Tabs: Object.assign(({ children }: { readonly children?: React.ReactNode }) => children ?? null, {
      Screen: () => null,
    }),
  }));
  void mock.module("expo-haptics", () => ({
    ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
    NotificationFeedbackType: { Success: "success", Warning: "warning", Error: "error" },
    impactAsync: () => Promise.resolve(),
    notificationAsync: () => Promise.resolve(),
    selectionAsync: () => Promise.resolve(),
  }));
  void mock.module("expo-clipboard", () => ({
    getStringAsync: () => Promise.resolve(clipboardText),
    setStringAsync: (val: string) => {
      clipboardText = val;
      return Promise.resolve(true);
    },
  }));
  void mock.module("expo-network", () => ({
    getNetworkStateAsync: () => Promise.resolve({ isConnected: true, isInternetReachable: true }),
    useNetworkState: () => ({ isConnected: true, isInternetReachable: true }),
  }));
  void mock.module("expo-secure-store", () => ({
    isAvailableAsync: () => Promise.resolve(true),
    getItemAsync: (key: string) => Promise.resolve(secureStoreMemory.get(key) ?? null),
    setItemAsync: (key: string, val: string) => {
      secureStoreMemory.set(key, val);
      return Promise.resolve();
    },
    deleteItemAsync: (key: string) => {
      secureStoreMemory.delete(key);
      return Promise.resolve();
    },
  }));
  void mock.module("expo-sqlite", () => ({
    openDatabaseAsync: (dbName: string) => Promise.resolve(openInMemoryExpoSqlite(dbName)),
  }));
}

function installNativeBridgeMocks(): void {
  void mock.module("expo-splash-screen", () => ({
    preventAutoHideAsync: () => Promise.resolve(true),
    hideAsync: () => Promise.resolve(true),
  }));
  void mock.module("expo-status-bar", () => ({ StatusBar: () => null }));
  void mock.module("expo-system-ui", () => ({ setBackgroundColorAsync: () => Promise.resolve() }));
  void mock.module("expo-blur", () => ({ BlurView: null, BlurTargetView: null }));
  void mock.module("expo-glass-effect", () => ({
    GlassView: null,
    GlassContainer: null,
    isLiquidGlassAvailable: () => false,
  }));
  void mock.module("expo-linking", () => ({
    openURL: () => Promise.resolve(),
    createURL: (path: string) => `inkade://${path}`,
  }));
  void mock.module("react-native-safe-area-context", () => ({
    SafeAreaProvider: ({ children }: { readonly children?: React.ReactNode }) => children ?? null,
    useSafeAreaInsets: () => MOCK_SAFE_AREA_INSETS,
  }));
  void mock.module("react-native-gesture-handler", () => ({ GestureHandlerRootView: MockView }));
  void mock.module("react-native-screens", () => ({ enableScreens: () => undefined }));
  void mock.module("react-native-svg", () => MOCK_SVG_EXPORTS);
  void mock.module("react-native-webview", () => ({ WebView: MockWebView }));
  void mock.module("@legendapp/list/react-native", () => ({ LegendList: MockLegendList }));
}

export async function ensureRnModuleMocks(): Promise<{
  readonly ThemeProviderComponent: React.ComponentType<{ readonly children: React.ReactNode }>;
}> {
  void mock.module("react-native", buildReactNativeMock);

  if (!staticMocksInstalled) {
    staticMocksInstalled = true;
    installExpoCoreMocks();
    installNativeBridgeMocks();
  }

  const themeMod = (await import("../theme/ThemeProvider.tsx")) as {
    readonly InkadeMobileThemeProvider?: React.ComponentType<{ readonly children: React.ReactNode }>;
  };
  if (typeof themeMod.InkadeMobileThemeProvider === "function") {
    return { ThemeProviderComponent: themeMod.InkadeMobileThemeProvider };
  }

  void mock.module("../theme/ThemeProvider.tsx", () => ({
    InkadeMobileThemeProvider: FallbackMobileThemeProvider,
    useMobileTheme: useFallbackMobileTheme,
  }));
  return { ThemeProviderComponent: FallbackMobileThemeProvider };
}
