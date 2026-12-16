import * as SystemUI from "expo-system-ui";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Appearance, NativeModules, Platform } from "react-native";
import { resolveNativeColorSchemeOverride, type MobileTheme } from "./tokens.ts";

interface InkadeSystemBarsNativeModule {
  readonly syncAppearance?: (isDark: boolean) => void;
  readonly setModalBlurEnabled?: (enabled: boolean) => void;
}

/**
 * Mirrors the active dark/light appearance into every Android window (Activity + Modal dialogs),
 * because react-native-keyboard-controller's StatusBarManager replacement ignores Modal windows.
 */
export function syncAndroidSystemBarsAppearance(
  isDark: boolean,
  platformOs: string = Platform.OS,
  nativeModules: Record<string, unknown> | undefined = NativeModules,
): void {
  if (platformOs !== "android") return;
  try {
    const systemBars = nativeModules?.InkadeSystemBars as
      | InkadeSystemBarsNativeModule
      | undefined;
    systemBars?.syncAppearance?.(isDark);
  } catch {
    /* InkadeSystemBars is best-effort and may be unavailable in headless tests or older builds */
  }
}

/**
 * Toggles Android 12+ Modal dialog window-level backdrop blur so accessibility Reduce
 * Transparency can gracefully disable it.
 */
export function syncAndroidModalBlurEnabled(
  enabled: boolean,
  platformOs: string = Platform.OS,
  nativeModules: Record<string, unknown> | undefined = NativeModules,
): void {
  if (platformOs !== "android") return;
  try {
    const systemBars = nativeModules?.InkadeSystemBars as
      | InkadeSystemBarsNativeModule
      | undefined;
    systemBars?.setModalBlurEnabled?.(enabled);
  } catch {
    /* intentional-fallback: InkadeSystemBars modal blur is best-effort on older builds. */
  }
}

let systemReduceTransparency = false;
let reduceTransparencySubscribed = false;
const reduceTransparencyListeners = new Set<() => void>();

function setSystemReduceTransparency(next: boolean): void {
  const normalized = Boolean(next);
  if (systemReduceTransparency === normalized) return;
  systemReduceTransparency = normalized;
  for (const listener of [...reduceTransparencyListeners]) {
    listener();
  }
}

function ensureReduceTransparencySubscription(): void {
  if (reduceTransparencySubscribed) return;
  reduceTransparencySubscribed = true;
  try {
    if (typeof AccessibilityInfo.isReduceTransparencyEnabled === "function") {
      void AccessibilityInfo.isReduceTransparencyEnabled()
        .then((enabled) => {
          setSystemReduceTransparency(enabled);
          syncAndroidModalBlurEnabled(!enabled);
        })
        .catch(() => {
          /* intentional-fallback: reduceTransparency query unsupported on this platform. */
        });
    }
  } catch {
    /* intentional-fallback: AccessibilityInfo reduceTransparency query may be unavailable. */
  }
  try {
    AccessibilityInfo.addEventListener("reduceTransparencyChanged", (enabled) => {
      setSystemReduceTransparency(enabled);
      syncAndroidModalBlurEnabled(!enabled);
    });
  } catch {
    /* intentional-fallback: reduceTransparency events are iOS-only on some runtimes. */
  }
}

function subscribeReduceTransparency(listener: () => void): () => void {
  reduceTransparencyListeners.add(listener);
  ensureReduceTransparencySubscription();
  return () => {
    reduceTransparencyListeners.delete(listener);
  };
}

function getReduceTransparencySnapshot(): boolean {
  return systemReduceTransparency;
}

/**
 * Module-level shared subscription for `AccessibilityInfo.isReduceTransparencyEnabled()` so
 * every glass surface reads the same snapshot without registering duplicate native listeners.
 */
export function useSystemReduceTransparency(): boolean {
  return useSyncExternalStore(
    subscribeReduceTransparency,
    getReduceTransparencySnapshot,
    () => false,
  );
}

export function useSystemReduceMotion(): boolean {
  const [systemReduceMotion, setSystemReduceMotion] = useState(false);

  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setSystemReduceMotion(enabled);
      })
      .catch(() => {
        /* AccessibilityInfo reduceMotion query unsupported on some platforms */
      });
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      setSystemReduceMotion(enabled);
    });
    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  return systemReduceMotion;
}

export function useNativeThemeChromeSync(theme: MobileTheme): void {
  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(theme.colors.canvas).catch(() => {
      /* native root background sync is best-effort */
    });
  }, [theme.colors.canvas]);

  const systemReduceTransparency = useSystemReduceTransparency();
  useEffect(() => {
    syncAndroidModalBlurEnabled(!systemReduceTransparency);
  }, [systemReduceTransparency]);

  const nativeColorScheme = resolveNativeColorSchemeOverride(theme);
  useEffect(() => {
    if (typeof Appearance?.setColorScheme === "function") {
      try {
        Appearance.setColorScheme(nativeColorScheme);
      } catch {
        /* intentional-fallback: native Appearance override may be unsupported in tests. */
      }
    }
    syncAndroidSystemBarsAppearance(theme.isDark);
  }, [nativeColorScheme, theme.isDark]);
}
