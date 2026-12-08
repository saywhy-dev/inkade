import * as SystemUI from "expo-system-ui";
import { useEffect, useState } from "react";
import { AccessibilityInfo, Appearance } from "react-native";
import { resolveNativeColorSchemeOverride, type MobileTheme } from "./tokens.ts";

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

  const nativeColorScheme = resolveNativeColorSchemeOverride(theme);
  useEffect(() => {
    if (typeof Appearance?.setColorScheme !== "function") {
      return;
    }
    try {
      Appearance.setColorScheme(nativeColorScheme);
    } catch {
      /* native Appearance override may be unsupported in headless tests or older runtimes */
    }
  }, [nativeColorScheme, theme.isDark]);
}
