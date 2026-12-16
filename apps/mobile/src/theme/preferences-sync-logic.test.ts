import { describe, expect, test } from "bun:test";
import {
  buildPreferencesSyncPrincipalKey,
  shouldResetLocalPrefOverrides,
} from "./preferences-sync-logic.ts";
import { buildMobileTheme, buildThemeListExtraData, getMinTouchTarget } from "./tokens.ts";

describe("Mobile theme floor & preferences sync principal lifecycle", () => {
  test("guarantees Android 48dp / iOS 44pt touch target, >=13pt caption, and primarySubtle token", () => {
    expect(getMinTouchTarget("android")).toBe(48);
    expect(getMinTouchTarget("ios")).toBe(44);

    const androidLight = buildMobileTheme({
      preference: "light",
      accentPreset: "indigo",
      platformOs: "android",
    });
    const iosDark = buildMobileTheme({
      preference: "dark",
      accentPreset: "terracotta",
      platformOs: "ios",
    });

    expect(androidLight.spacing.touchTarget).toBe(48);
    expect(iosDark.spacing.touchTarget).toBe(44);
    expect(androidLight.typography.caption.fontSize).toBeGreaterThanOrEqual(13);
    expect(androidLight.colors.primarySubtle).toBe(androidLight.colors.subtle);
    expect(iosDark.colors.primarySubtle).toBe(iosDark.colors.subtle);

    // Dark surface warms harsh #0a0b0c ground to warm graphite #111215.
    expect(iosDark.colors.ground).toBe("#111215");
    expect(iosDark.colors.paper.ground).toBe("#111215");
    expect(buildThemeListExtraData(iosDark)).toBe("dark:terracotta:inkade");
    expect(buildThemeListExtraData(androidLight)).toBe("light:indigo:inkade");
  });

  test("resets local preference override tracking on principal change or remote snapshot advance", () => {
    const keyA = buildPreferencesSyncPrincipalKey({
      baseUrl: "https://a.example.com",
      authMode: "token",
      token: "tok_1",
      workspaceId: "ws_1",
      principalId: "usr_1",
    });
    const keyB = buildPreferencesSyncPrincipalKey({
      baseUrl: "https://a.example.com",
      authMode: "token",
      token: "tok_2",
      workspaceId: "ws_1",
      principalId: "usr_2",
    });
    const keyLocalAuto = buildPreferencesSyncPrincipalKey({
      baseUrl: "https://a.example.com",
      authMode: "local-auto",
      token: null,
      workspaceId: "ws_1",
      principalId: null,
    });

    expect(keyA).not.toBe(keyB);
    expect(keyA).not.toBe(keyLocalAuto);
    expect(buildPreferencesSyncPrincipalKey(null)).toBeNull();

    // Principal switch always resets local overrides.
    expect(
      shouldResetLocalPrefOverrides({
        prevPrincipalKey: keyA,
        nextPrincipalKey: keyB,
        prevAppliedUpdatedAt: null,
        nextAppliedUpdatedAt: null,
      }),
    ).toBe(true);

    // Offline cold start with no remote snapshot yet keeps local overrides protected.
    expect(
      shouldResetLocalPrefOverrides({
        prevPrincipalKey: keyA,
        nextPrincipalKey: keyA,
        prevAppliedUpdatedAt: null,
        nextAppliedUpdatedAt: null,
      }),
    ).toBe(false);

    // Once a newer remote revision reconciles (cold start or after push), clear overrides.
    expect(
      shouldResetLocalPrefOverrides({
        prevPrincipalKey: keyA,
        nextPrincipalKey: keyA,
        prevAppliedUpdatedAt: null,
        nextAppliedUpdatedAt: "2026-12-07T12:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      shouldResetLocalPrefOverrides({
        prevPrincipalKey: keyA,
        nextPrincipalKey: keyA,
        prevAppliedUpdatedAt: "2026-12-07T12:00:00.000Z",
        nextAppliedUpdatedAt: "2026-12-07T12:05:00.000Z",
      }),
    ).toBe(true);

    // Re-running on the same reconciled timestamp does not spuriously reset overrides.
    expect(
      shouldResetLocalPrefOverrides({
        prevPrincipalKey: keyA,
        nextPrincipalKey: keyA,
        prevAppliedUpdatedAt: "2026-12-07T12:05:00.000Z",
        nextAppliedUpdatedAt: "2026-12-07T12:05:00.000Z",
      }),
    ).toBe(false);
  });
});
