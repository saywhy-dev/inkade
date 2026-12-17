import { Database } from "bun:sqlite";
import { mock } from "bun:test";
import type { UserPreferencesPatch } from "@inkade/core";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  resetOfflineShellNativeModuleCache,
  type InkadeOfflineShellNativeConfig,
  type InkadeOfflineShellNativeModule,
} from "../../modules/inkade-offline-shell/index.ts";
import { resetCaptureMediaAdapterCache } from "../capture/native-media-adapter.ts";
import {
  resetMobileSqliteHandleRegistryForTesting,
  type ExpoSqliteBindValue,
  type ExpoSqliteDatabaseLike,
  type ExpoSqliteStatementTarget,
} from "../storage/sync-sqlite-store.ts";
import { readAllThemePrefs, type ThemePrefKey, type ThemePrefsState } from "../theme/theme-prefs.ts";
import { buildMobileTheme, type MobileTheme } from "../theme/tokens.ts";
import {
  clearRecordedWebViewScripts,
  getRecordedWebViewScripts,
  flushPendingMockModalExits,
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
  resetMockModalDelayedExit,
  setMockModalDelayedExit,
} from "./rn-mock-primitives.ts";
import {
  getMockPathname,
  getMockScreenFocused,
  getMockSegments,
  MOCK_SAFE_AREA_INSETS,
  resetMockKeyboard,
  resetMockRouteLocation,
  resetMockScreenFocus,
  subscribeMockKeyboard,
  subscribeMockScreenFocused,
} from "./rn-mock-host-env.ts";

export interface RouterCall {
  readonly method: "push" | "replace" | "back" | "setParams" | "dismissTo";
  readonly target?: unknown;
}

interface MemorySqliteEntry {
  readonly dbName: string;
  readonly db: Database;
  readonly handle: ExpoSqliteDatabaseLike;
  readonly isClosed: () => boolean;
  readonly markClosed: () => void;
}

export interface ExpoSqliteMockHooks {
  readonly rejectOpenDbName?: string | ((dbName: string) => boolean) | undefined;
  readonly onOpen?: ((dbName: string) => Promise<void> | void) | undefined;
  readonly beforeQuery?: ((dbName: string, sql: string) => Promise<void> | void) | undefined;
  readonly onSql?: ((dbName: string, sql: string) => void) | undefined;
  readonly onClose?: ((dbName: string) => Promise<void> | void) | undefined;
  readonly onDelete?: ((dbName: string) => Promise<void> | void) | undefined;
}

export interface OfflineShellNativeMockHooks {
  readonly onConfigure?: ((config: InkadeOfflineShellNativeConfig) => Promise<void> | void) | undefined;
  readonly onReleaseSqliteDbPath?: (() => Promise<void> | void) | undefined;
  readonly onClearWebViewStorage?: (() => Promise<void> | void) | undefined;
  readonly verifyDatabaseFilesRemoved?: ((dbNameOrPath: string) => Promise<readonly string[]>) | undefined;
  readonly performHttpRequest?: InkadeOfflineShellNativeModule["performHttpRequest"] | undefined;
}

export interface OfflineShellMockState {
  sqliteDbPath: string | null;
  readonly configuredConfigs: InkadeOfflineShellNativeConfig[];
  releaseCalls: number;
  webViewClearedCount: number;
}

const routerCalls: RouterCall[] = [];
const hapticEvents: string[] = [];
const appStateListeners = new Set<(state: string) => void>();
let currentAppState = "active";
let currentRouteParams: Record<string, string | string[] | undefined> = {};
const routeParamSubscriptions = new Set<() => void>();
const canGoBackFlag = true;
const secureStoreMemory = new Map<string, string>();
const sqliteMemoryDbs = new Map<string, MemorySqliteEntry>();
const existingMockDbFiles = new Set<string>();
let activeSqliteMockHooks: ExpoSqliteMockHooks | null = null;
let activeOfflineShellHooks: OfflineShellNativeMockHooks | null = null;
export interface ExpoMediaMockHooks {
  readonly pickedPhoto?: {
    readonly uri: string;
    readonly fileName?: string | null | undefined;
    readonly width?: number | undefined;
    readonly height?: number | undefined;
    readonly fileSize?: number | undefined;
    readonly savedByteSize?: number | undefined;
  } | null | undefined;
  readonly pickedFile?: {
    readonly uri: string;
    readonly name: string;
    readonly mimeType?: string | undefined;
    readonly size?: number | undefined;
  } | null | undefined;
  readonly voiceSupported?: boolean | undefined;
  readonly onStopRecording?: (() => Promise<{ readonly uri: string; readonly byteSize: number } | null>) | undefined;
  readonly onCancelRecording?: (() => Promise<void> | void) | undefined;
}
let activeExpoMediaHooks: ExpoMediaMockHooks | null = null;
const mockVirtualFiles = new Map<string, Uint8Array>();
const offlineShellMockState: OfflineShellMockState = {
  sqliteDbPath: null,
  configuredConfigs: [],
  releaseCalls: 0,
  webViewClearedCount: 0,
};
export interface MockWindowMetrics {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly fontScale: number;
}

const DEFAULT_WINDOW_METRICS: MockWindowMetrics = {
  width: 390,
  height: 844,
  scale: 3,
  fontScale: 1,
};

let currentWindowMetrics: MockWindowMetrics = { ...DEFAULT_WINDOW_METRICS };
const windowMetricsSubscriptions = new Set<() => void>();
const dimensionsChangeListeners = new Set<
  (payload: { readonly window: MockWindowMetrics; readonly screen: MockWindowMetrics }) => void
>();
let mockReduceMotionEnabled = true;
const reduceMotionChangeListeners = new Set<(enabled: boolean) => void>();

export function setMockWindowMetrics(patch: Partial<MockWindowMetrics>): void {
  currentWindowMetrics = { ...currentWindowMetrics, ...patch };
  for (const listener of [...windowMetricsSubscriptions]) listener();
  for (const listener of [...dimensionsChangeListeners]) {
    listener({ window: currentWindowMetrics, screen: currentWindowMetrics });
  }
}

function resetMockWindowMetrics(): void {
  currentWindowMetrics = { ...DEFAULT_WINDOW_METRICS };
  for (const listener of [...windowMetricsSubscriptions]) listener();
}

export function setMockReduceMotion(enabled: boolean): void {
  mockReduceMotionEnabled = enabled;
  for (const listener of [...reduceMotionChangeListeners]) {
    listener(enabled);
  }
}

export {
  flushPendingMockModalExits,
  getRecordedWebViewScripts,
  setMockModalDelayedExit,
};

function getCurrentWindowMetrics(): MockWindowMetrics {
  return currentWindowMetrics;
}

function subscribeWindowMetrics(listener: () => void): () => void {
  windowMetricsSubscriptions.add(listener);
  return () => {
    windowMetricsSubscriptions.delete(listener);
  };
}

let clipboardText = "";
let staticMocksInstalled = false;

export function getRouterCalls(): readonly RouterCall[] {
  return routerCalls;
}

export function getRecordedHapticEvents(): readonly string[] {
  return hapticEvents;
}

export function getMockSecureStoreValue(key: string): string | null {
  return secureStoreMemory.get(key) ?? null;
}

export function setMockSecureStoreValue(key: string, value: string): void {
  secureStoreMemory.set(key, value);
}

export function installExpoSecureStoreMock(): void {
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
}

export function getMockOfflineShellState(): Readonly<OfflineShellMockState> {
  return offlineShellMockState;
}

export function resetMockOfflineShellState(): void {
  offlineShellMockState.sqliteDbPath = null;
  offlineShellMockState.configuredConfigs.length = 0;
  offlineShellMockState.releaseCalls = 0;
  offlineShellMockState.webViewClearedCount = 0;
  activeOfflineShellHooks = null;
  activeExpoMediaHooks = null;
  mockVirtualFiles.clear();
  resetCaptureMediaAdapterCache();
}

export function setExpoMediaMocksForTesting(hooks: ExpoMediaMockHooks | null): void {
  activeExpoMediaHooks = hooks;
  mockVirtualFiles.clear();
  if (hooks?.pickedPhoto) {
    mockVirtualFiles.set(
      hooks.pickedPhoto.uri,
      new Uint8Array(hooks.pickedPhoto.savedByteSize ?? hooks.pickedPhoto.fileSize ?? 4).fill(1),
    );
  }
  if (hooks?.pickedFile) {
    mockVirtualFiles.set(
      hooks.pickedFile.uri,
      new Uint8Array(hooks.pickedFile.size ?? 7).fill(35),
    );
  }
  resetCaptureMediaAdapterCache();
}

export function setMockRouteParams(
  params: Readonly<Record<string, string | string[] | undefined>>,
): void {
  currentRouteParams = { ...params };
  for (const listener of [...routeParamSubscriptions]) listener();
}

function getMockRouteParams(): Readonly<Record<string, string | string[] | undefined>> {
  return currentRouteParams;
}

function subscribeMockRouteParams(listener: () => void): () => void {
  routeParamSubscriptions.add(listener);
  return () => {
    routeParamSubscriptions.delete(listener);
  };
}

export function emitMockAppStateChange(nextState: "active" | "background" | "inactive"): void {
  currentAppState = nextState;
  for (const listener of [...appStateListeners]) {
    listener(nextState);
  }
}

export function resetRnMocks(): void {
  routerCalls.length = 0;
  hapticEvents.length = 0;
  appStateListeners.clear();
  currentAppState = "active";
  currentRouteParams = {};
  routeParamSubscriptions.clear();
  clipboardText = "";
  mockReduceMotionEnabled = true;
  reduceMotionChangeListeners.clear();
  windowMetricsSubscriptions.clear();
  dimensionsChangeListeners.clear();
  resetMockWindowMetrics();
  resetMockModalDelayedExit();
  resetMockRouteLocation();
  resetMockKeyboard();
  resetMockScreenFocus();
  secureStoreMemory.clear();
  clearRecordedWebViewScripts();
}

export function resetMockSqliteDbs(): void {
  for (const entry of sqliteMemoryDbs.values()) {
    if (!entry.isClosed()) {
      entry.markClosed();
      entry.db.close();
    }
  }
  sqliteMemoryDbs.clear();
  existingMockDbFiles.clear();
  activeSqliteMockHooks = null;
  resetMobileSqliteHandleRegistryForTesting();
}

function trackMockDbSidecars(dbName: string, exists: boolean): void {
  const basePath = dbName.startsWith("/") ? dbName : `/mock-sqlite/${dbName}`;
  for (const suffix of ["", "-wal", "-shm"]) {
    const filePath = `${basePath}${suffix}`;
    if (exists) {
      existingMockDbFiles.add(filePath);
    } else {
      existingMockDbFiles.delete(filePath);
    }
  }
}

export function openInMemoryExpoSqlite(dbName: string): ExpoSqliteDatabaseLike {
  const existing = sqliteMemoryDbs.get(dbName);
  if (existing && !existing.isClosed()) return existing.handle;

  const db = new Database(":memory:");
  let txDepth = 0;
  let closed = false;

  const guardAndRun = async <T>(sql: string, execOp: () => T): Promise<T> => {
    if (closed) {
      throw new Error(`SQLite database "${dbName}" is closed`);
    }
    activeSqliteMockHooks?.onSql?.(dbName, sql);
    if (activeSqliteMockHooks?.beforeQuery) {
      await activeSqliteMockHooks.beforeQuery(dbName, sql);
    }
    if (closed) {
      throw new Error(`SQLite database "${dbName}" is closed`);
    }
    return execOp();
  };

  const target: ExpoSqliteStatementTarget = {
    execAsync: (source) =>
      guardAndRun(source, () => {
        db.exec(source);
      }),
    runAsync: (source, params) =>
      guardAndRun(source, () => {
        const res = db.query(source).run(...params);
        return {
          changes: res.changes,
          lastInsertRowId: Number(res.lastInsertRowid),
        };
      }),
    getFirstAsync: <T>(source: string, params: ExpoSqliteBindValue[]): Promise<T | null> =>
      guardAndRun(source, () => (db.query(source).get(...params) as T | undefined) ?? null),
    getAllAsync: <T>(source: string, params: ExpoSqliteBindValue[]): Promise<T[]> =>
      guardAndRun(source, () => db.query(source).all(...params) as T[]),
  };

  const wrapped: ExpoSqliteDatabaseLike = {
    ...target,
    databasePath: `/mock-sqlite/${dbName}`,
    async withExclusiveTransactionAsync(task) {
      if (closed) {
        throw new Error(`SQLite database "${dbName}" is closed`);
      }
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
    async closeAsync() {
      if (closed) return;
      closed = true;
      await activeSqliteMockHooks?.onClose?.(dbName);
      db.close();
    },
  };

  sqliteMemoryDbs.set(dbName, {
    dbName,
    db,
    handle: wrapped,
    isClosed: () => closed,
    markClosed: () => {
      closed = true;
    },
  });
  trackMockDbSidecars(dbName, true);
  return wrapped;
}

export async function deleteInMemoryExpoSqlite(dbName: string): Promise<void> {
  await activeSqliteMockHooks?.onDelete?.(dbName);
  const existing = sqliteMemoryDbs.get(dbName);
  if (existing && !existing.isClosed()) {
    existing.markClosed();
    existing.db.close();
  }
  sqliteMemoryDbs.delete(dbName);
  trackMockDbSidecars(dbName, false);
}

function shouldRejectMockDbOpen(dbName: string): boolean {
  const rejectSpec = activeSqliteMockHooks?.rejectOpenDbName;
  if (!rejectSpec) return false;
  return typeof rejectSpec === "function" ? rejectSpec(dbName) : rejectSpec === dbName;
}

export function installExpoSqliteMock(hooks?: ExpoSqliteMockHooks): void {
  activeSqliteMockHooks = hooks ?? null;
  void mock.module("expo-sqlite", () => ({
    openDatabaseAsync: async (dbName: string) => {
      await activeSqliteMockHooks?.onOpen?.(dbName);
      if (shouldRejectMockDbOpen(dbName)) {
        throw new Error(`SQLite database is unreadable: ${dbName}`);
      }
      return openInMemoryExpoSqlite(dbName);
    },
    deleteDatabaseAsync: (dbName: string) => deleteInMemoryExpoSqlite(dbName),
  }));
}

function buildMockOfflineShellModule(hooks?: OfflineShellNativeMockHooks): InkadeOfflineShellNativeModule {
  return {
    hasBundledWebDist: () => Promise.resolve(true),
    configure: async (config) => {
      offlineShellMockState.configuredConfigs.push(config);
      await activeOfflineShellHooks?.onConfigure?.(config);
      if (config.sqliteDbPath !== undefined) {
        offlineShellMockState.sqliteDbPath = config.sqliteDbPath;
      }
    },
    releaseSqliteDbPath: async () => {
      offlineShellMockState.releaseCalls += 1;
      await activeOfflineShellHooks?.onReleaseSqliteDbPath?.();
      offlineShellMockState.sqliteDbPath = null;
    },
    verifyDatabaseFilesRemoved: async (dbNameOrPath) => {
      if (activeOfflineShellHooks?.verifyDatabaseFilesRemoved) {
        return activeOfflineShellHooks.verifyDatabaseFilesRemoved(dbNameOrPath);
      }
      const basePath = dbNameOrPath.startsWith("/") ? dbNameOrPath : `/mock-sqlite/${dbNameOrPath}`;
      return ["", "-wal", "-shm"]
        .map((suffix) => `${basePath}${suffix}`)
        .filter((filePath) => existingMockDbFiles.has(filePath));
    },
    clearWebViewStorage: async () => {
      offlineShellMockState.webViewClearedCount += 1;
      await activeOfflineShellHooks?.onClearWebViewStorage?.();
      return true;
    },
    ...(hooks?.performHttpRequest
      ? { performHttpRequest: hooks.performHttpRequest }
      : {}),
  };
}

const EXPO_MEDIA_NATIVE_MODULE_NAMES = new Set([
  "FileSystem",
  "ExponentImagePicker",
  "ExpoImageManipulator",
  "ExpoDocumentPicker",
  "ExpoAudio",
]);

function installExpoModuleBridge(offlineShellModule: InkadeOfflineShellNativeModule | null): void {
  void mock.module("expo", () => ({
    Platform: MockPlatform,
    requireOptionalNativeModule: <T,>(name: string): T | null => {
      if (name === "InkadeOfflineShellModule") return offlineShellModule as T | null;
      if (activeExpoMediaHooks !== null && EXPO_MEDIA_NATIVE_MODULE_NAMES.has(name)) {
        return {} as T;
      }
      return null;
    },
  }));
}

export function installOfflineShellNativeMock(hooks?: OfflineShellNativeMockHooks): void {
  activeOfflineShellHooks = hooks ?? null;
  resetOfflineShellNativeModuleCache();
  installExpoModuleBridge(buildMockOfflineShellModule(hooks));
}

function buildReactNativeMock(): Record<string, unknown> {
  return {
    Platform: MockPlatform,
    StyleSheet: MockStyleSheet,
    findNodeHandle: () => null,
    Animated: MockAnimated,
    Easing: MockEasing,
    PanResponder: { create: () => ({ panHandlers: {} }) },
    Dimensions: {
      get: () => getCurrentWindowMetrics(),
      addEventListener: (
        _eventType: string,
        listener: (payload: { readonly window: MockWindowMetrics; readonly screen: MockWindowMetrics }) => void,
      ) => {
        dimensionsChangeListeners.add(listener);
        return {
          remove: () => {
            dimensionsChangeListeners.delete(listener);
          },
        };
      },
    },
    useWindowDimensions: () =>
      React.useSyncExternalStore(
        subscribeWindowMetrics,
        getCurrentWindowMetrics,
        getCurrentWindowMetrics,
      ),
    useColorScheme: () => "light" as const,
    NativeModules: {},
    Appearance: {
      getColorScheme: () => "light" as const,
      addChangeListener: () => ({ remove: () => undefined }),
    },
    AccessibilityInfo: {
      isReduceMotionEnabled: () => Promise.resolve(mockReduceMotionEnabled),
      addEventListener: (eventType: string, listener: (enabled: boolean) => void) => {
        if (eventType === "reduceMotionChanged") {
          reduceMotionChangeListeners.add(listener);
        }
        return {
          remove: () => {
            reduceMotionChangeListeners.delete(listener);
          },
        };
      },
    },
    AppState: {
      get currentState() {
        return currentAppState;
      },
      addEventListener: (_eventType: string, listener: (state: string) => void) => {
        appStateListeners.add(listener);
        return {
          remove: () => {
            appStateListeners.delete(listener);
          },
        };
      },
    },
    Keyboard: {
      dismiss: () => undefined,
      addListener: subscribeMockKeyboard,
    },
    Alert: {
      alert: () => undefined,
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
  clearPendingPreferencesPatch: () => void;
  setSurfacePreference: (next: ThemePrefsState["surface"]) => void;
  setAccentPreset: (next: ThemePrefsState["accent"]) => void;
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
  const [systemReduceMotion, setSystemReduceMotion] = useState<boolean>(
    () => mockReduceMotionEnabled,
  );
  useEffect(() => {
    setSystemReduceMotion(mockReduceMotionEnabled);
    reduceMotionChangeListeners.add(setSystemReduceMotion);
    return () => {
      reduceMotionChangeListeners.delete(setSystemReduceMotion);
    };
  }, []);
  const theme = useMemo(
    () =>
      buildMobileTheme({
        preference: prefs.surface,
        systemScheme: "light",
        accentPreset: prefs.accent,
        paperMode: prefs.paper,
        readerFont: prefs.readerFont,
        fontSize: prefs.fontSize,
        typesetPreset: prefs.typeset,
        motionProfile: prefs.motionProfile,
        systemReduceMotion,
        platformOs: "ios",
      }),
    [prefs, systemReduceMotion],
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
      systemReduceMotion,
      pendingPreferencesPatch: null,
      clearPendingPreferencesPatch: () => undefined,
      setSurfacePreference: updateField("surface"),
      setAccentPreset: updateField("accent"),
      setPaperMode: updateField("paper"),
      setReaderFont: updateField("readerFont"),
      setFontSize: updateField("fontSize"),
      setTypesetPreset: updateField("typeset"),
      setMotionProfile: updateField("motionProfile"),
      applyRemoteThemePrefs: (patch) => setPrefs((prev) => ({ ...prev, ...patch })),
    }),
    [prefs, systemReduceMotion, theme, updateField],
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
    dismissTo: (target: unknown) => routerCalls.push({ method: "dismissTo", target }),
    setParams: (target: unknown) => routerCalls.push({ method: "setParams", target }),
  };
  void mock.module("expo-router", () => ({
    router: mockRouter,
    useRouter: () => mockRouter,
    useLocalSearchParams: () =>
      React.useSyncExternalStore(subscribeMockRouteParams, getMockRouteParams, getMockRouteParams),
    useGlobalSearchParams: () =>
      React.useSyncExternalStore(subscribeMockRouteParams, getMockRouteParams, getMockRouteParams),
    usePathname: () => getMockPathname(),
    useSegments: () => getMockSegments(),
    useIsFocused: () =>
      React.useSyncExternalStore(subscribeMockScreenFocused, getMockScreenFocused, getMockScreenFocused),
    Redirect: ({ href }: { readonly href: string }) =>
      React.createElement("div", { "data-testid": "expo-router-redirect", "data-href": href }),
    Stack: Object.assign(
      ({ children }: { readonly children?: React.ReactNode }) =>
        React.createElement("div", { "data-testid": "expo-router-stack" }, children),
      {
        Screen: ({ name }: { readonly name?: string }) =>
          React.createElement("div", {
            "data-testid": `expo-router-stack-screen-${name ?? ""}`,
            "data-name": name ?? "",
          }),
      },
    ),
  }));
  void mock.module("expo-router/js-tabs", () => ({
    Tabs: Object.assign(({ children }: { readonly children?: React.ReactNode }) => children ?? null, {
      Screen: () => null,
    }),
  }));
  void mock.module("expo-haptics", () => ({
    ImpactFeedbackStyle: { Light: "light", Medium: "medium", Heavy: "heavy" },
    NotificationFeedbackType: { Success: "success", Warning: "warning", Error: "error" },
    performAndroidHapticsAsync: (kind: string) => {
      hapticEvents.push(`android:${kind}`);
      return Promise.resolve();
    },
    impactAsync: () => {
      hapticEvents.push("impact");
      return Promise.resolve();
    },
    notificationAsync: () => {
      hapticEvents.push("notification");
      return Promise.resolve();
    },
    selectionAsync: () => {
      hapticEvents.push("selection");
      return Promise.resolve();
    },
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
  installExpoModuleBridge(null);
  installExpoSecureStoreMock();
  installExpoSqliteMock();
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
  void mock.module("expo-crypto", () => ({
    getRandomValues: <T extends ArrayBufferView>(typedArray: T): T => {
      const view = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
      globalThis.crypto.getRandomValues(view);
      return typedArray;
    },
    getRandomBytes: (byteCount: number) => {
      const arr = new Uint8Array(byteCount);
      globalThis.crypto.getRandomValues(arr);
      return arr;
    },
    randomUUID: () => globalThis.crypto.randomUUID(),
  }));
  void mock.module("expo-file-system", () => {
    class MockDirectory {
      readonly uri: string;
      constructor(...parts: Array<string | MockDirectory>) {
        const segs = parts.map((p) => (typeof p === "string" ? p : p.uri)).join("/");
        this.uri = segs.startsWith("file://") ? segs : `file:///mock-sandbox/${segs.replace(/^\/+/, "")}`;
      }
      get exists(): boolean {
        return true;
      }
      create(): void {
        /* mock sandbox directory */
      }
    }
    class MockFile {
      readonly uri: string;
      constructor(...parts: Array<string | MockDirectory | MockFile>) {
        const segs = parts.map((p) => (typeof p === "string" ? p : p.uri)).join("/");
        this.uri = segs.startsWith("file://") ? segs : `file:///mock-sandbox/${segs.replace(/^\/+/, "")}`;
      }
      get exists(): boolean {
        return mockVirtualFiles.has(this.uri);
      }
      get size(): number {
        return mockVirtualFiles.get(this.uri)?.byteLength ?? 0;
      }
      delete(): void {
        mockVirtualFiles.delete(this.uri);
      }
      copy(dest: MockFile): Promise<void> {
        const existing = mockVirtualFiles.get(this.uri) ?? new Uint8Array([5, 6, 7, 8]);
        mockVirtualFiles.set(dest.uri, existing.slice());
        return Promise.resolve();
      }
      async upload(
        url: string,
        options?: {
          readonly httpMethod?: string | undefined;
          readonly mimeType?: string | undefined;
          readonly headers?: Record<string, string> | undefined;
          readonly parameters?: Record<string, string> | undefined;
        },
      ): Promise<{ readonly status: number; readonly headers: Record<string, string>; readonly body: string }> {
        const payload = mockVirtualFiles.get(this.uri) ?? new Uint8Array(0);
        const body = JSON.stringify({
          ...(options?.parameters ?? {}),
          uri: this.uri,
          mimeType: options?.mimeType ?? "application/octet-stream",
          byteSize: payload.byteLength,
        });
        const resp = await globalThis.fetch(url, {
          method: options?.httpMethod ?? "POST",
          headers: {
            "content-type": "application/json",
            ...(options?.headers ?? {}),
          },
          body,
        });
        const headers: Record<string, string> = {};
        resp.headers.forEach((v, k) => {
          headers[k.toLowerCase()] = v;
        });
        return { status: resp.status, headers, body: await resp.text() };
      }
    }
    return {
      File: MockFile,
      Directory: MockDirectory,
      Paths: {
        cache: new MockDirectory("file:///mock-sandbox/cache"),
        document: new MockDirectory("file:///mock-sandbox/document"),
      },
      UploadType: { BINARY_CONTENT: 0, MULTIPART: 1 },
    };
  });
  void mock.module("expo-image-picker", () => ({
    requestMediaLibraryPermissionsAsync: () =>
      Promise.resolve({ granted: true, status: "granted", canAskAgain: true, expires: "never" }),
    launchImageLibraryAsync: () => {
      const photo = activeExpoMediaHooks?.pickedPhoto;
      if (!photo) return Promise.resolve({ canceled: true, assets: null });
      return Promise.resolve({
        canceled: false,
        assets: [
          {
            uri: photo.uri,
            fileName: photo.fileName ?? "photo.png",
            width: photo.width ?? 4000,
            height: photo.height ?? 3000,
            fileSize: photo.fileSize ?? 4,
          },
        ],
      });
    },
  }));
  void mock.module("expo-image-manipulator", () => ({
    SaveFormat: { JPEG: "jpeg", PNG: "png", WEBP: "webp" },
    ImageManipulator: {
      manipulate: (sourceUri: string) => ({
        renderAsync: () =>
          Promise.resolve({
            saveAsync: () => {
              const outUri = `${sourceUri.replace(/\.[^.]+$/, "")}.manipulated.jpg`;
              const bytes = mockVirtualFiles.get(sourceUri) ?? new Uint8Array([1, 2, 3, 4]);
              mockVirtualFiles.set(outUri, bytes);
              return Promise.resolve({ uri: outUri, width: 2048, height: 1536 });
            },
            release: () => undefined,
          }),
        release: () => undefined,
      }),
    },
  }));
  void mock.module("expo-document-picker", () => ({
    getDocumentAsync: () => {
      const file = activeExpoMediaHooks?.pickedFile;
      if (!file) return Promise.resolve({ canceled: true, assets: null });
      return Promise.resolve({
        canceled: false,
        assets: [
          {
            uri: file.uri,
            name: file.name,
            mimeType: file.mimeType ?? "application/octet-stream",
            size: file.size ?? 7,
            lastModified: Date.now(),
          },
        ],
      });
    },
  }));
  void mock.module("expo-audio", () => {
    class MockAudioRecorder {
      uri: string | null = null;
      prepareToRecordAsync(): Promise<void> {
        this.uri = "file:///mock-sandbox/cache/recording-temp.m4a";
        return Promise.resolve();
      }
      record(): void {
        if (this.uri) {
          mockVirtualFiles.set(this.uri, new Uint8Array([5, 6, 7, 8]));
        }
      }
      async stop(): Promise<void> {
        if (activeExpoMediaHooks?.onStopRecording) {
          const override = await activeExpoMediaHooks.onStopRecording();
          if (override) {
            this.uri = override.uri;
            mockVirtualFiles.set(override.uri, new Uint8Array(override.byteSize).fill(7));
          } else {
            this.uri = null;
          }
        }
      }
    }
    return {
      AudioModule: { AudioRecorder: MockAudioRecorder },
      RecordingPresets: { HIGH_QUALITY: { extension: ".m4a" } },
      requestRecordingPermissionsAsync: () =>
        Promise.resolve({
          granted: activeExpoMediaHooks?.voiceSupported !== false,
          status: activeExpoMediaHooks?.voiceSupported !== false ? "granted" : "denied",
          canAskAgain: true,
          expires: "never",
        }),
      setAudioModeAsync: () => Promise.resolve(),
    };
  });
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
