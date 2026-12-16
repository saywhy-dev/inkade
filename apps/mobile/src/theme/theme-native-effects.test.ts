import { beforeAll, describe, expect, test } from "bun:test";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";

let syncAndroidSystemBarsAppearance: typeof import("./theme-native-effects.ts").syncAndroidSystemBarsAppearance;
let syncAndroidModalBlurEnabled: typeof import("./theme-native-effects.ts").syncAndroidModalBlurEnabled;
let useSystemReduceTransparency: typeof import("./theme-native-effects.ts").useSystemReduceTransparency;

beforeAll(async () => {
  await ensureRnModuleMocks();
  const effects = await import("./theme-native-effects.ts");
  syncAndroidSystemBarsAppearance = effects.syncAndroidSystemBarsAppearance;
  syncAndroidModalBlurEnabled = effects.syncAndroidModalBlurEnabled;
  useSystemReduceTransparency = effects.useSystemReduceTransparency;
});

describe("syncAndroidSystemBarsAppearance", () => {
  test("invokes InkadeSystemBars.syncAppearance with dark and light flags on Android", () => {
    const calls: boolean[] = [];
    const nativeModules = {
      InkadeSystemBars: {
        syncAppearance: (isDark: boolean) => {
          calls.push(isDark);
        },
      },
    };

    syncAndroidSystemBarsAppearance(true, "android", nativeModules);
    syncAndroidSystemBarsAppearance(false, "android", nativeModules);

    expect(calls).toEqual([true, false]);
  });

  test("is a no-op on iOS", () => {
    const calls: boolean[] = [];
    const nativeModules = {
      InkadeSystemBars: {
        syncAppearance: (isDark: boolean) => {
          calls.push(isDark);
        },
      },
    };

    syncAndroidSystemBarsAppearance(true, "ios", nativeModules);
    syncAndroidSystemBarsAppearance(false, "ios", nativeModules);

    expect(calls).toEqual([]);
  });

  test("does not throw when the native module is missing or throws", () => {
    expect(() => syncAndroidSystemBarsAppearance(true, "android", {})).not.toThrow();
    expect(() => syncAndroidSystemBarsAppearance(false, "android")).not.toThrow();
    expect(() =>
      syncAndroidSystemBarsAppearance(true, "android", {
        InkadeSystemBars: {
          syncAppearance: () => {
            throw new Error("native module unavailable");
          },
        },
      }),
    ).not.toThrow();
  });

  test("syncs Android 12+ modal blur toggle through InkadeSystemBars safely", () => {
    const calls: boolean[] = [];
    const nativeModules = {
      InkadeSystemBars: {
        setModalBlurEnabled: (enabled: boolean) => {
          calls.push(enabled);
        },
      },
    };

    syncAndroidModalBlurEnabled(false, "android", nativeModules);
    syncAndroidModalBlurEnabled(true, "android", nativeModules);
    expect(calls).toEqual([false, true]);

    const iosCalls: boolean[] = [];
    syncAndroidModalBlurEnabled(false, "ios", {
      InkadeSystemBars: {
        setModalBlurEnabled: (enabled: boolean) => {
          iosCalls.push(enabled);
        },
      },
    });
    expect(iosCalls).toEqual([]);

    expect(() => syncAndroidModalBlurEnabled(false, "android", {})).not.toThrow();
    expect(() =>
      syncAndroidModalBlurEnabled(false, "android", {
        InkadeSystemBars: {
          setModalBlurEnabled: () => {
            throw new Error("custom rom");
          },
        },
      }),
    ).not.toThrow();
    expect(typeof useSystemReduceTransparency).toBe("function");
  });
});
