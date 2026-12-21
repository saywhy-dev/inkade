import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asSpaceId, asWorkspaceId, type Space } from "@inkade/core";
import { enUS } from "@inkade/i18n";
import React, { useState } from "react";
import { useAppStore } from "../../store/app-store.ts";
import { buildMobileTheme } from "../../theme/tokens.ts";
import {
  getRecordedHapticEvents,
  ensureRnModuleMocks,
} from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let primitives: typeof import("./index.ts");
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  primitives = await import("./index.ts");
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function readStyle(element: Element): Record<string, unknown> {
  const raw = element.getAttribute("data-style");
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

const SPACES: readonly Space[] = [
  {
    id: asSpaceId("spc_work"),
    workspaceId: asWorkspaceId("ws_test"),
    parentId: null,
    slug: "work",
    name: "Work",
    color: "indigo",
    sortOrder: 0,
    archivedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    icon: null,
    defaultKind: null,
    guidanceDocId: null,
  },
  {
    id: asSpaceId("spc_life"),
    workspaceId: asWorkspaceId("ws_test"),
    parentId: null,
    slug: "life",
    name: "Life",
    color: "emerald",
    sortOrder: 1,
    archivedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    icon: null,
    defaultKind: null,
    guidanceDocId: null,
  },
];

describe("Wave 1 native primitives", () => {
  test("locks MobileScreen/InsetGroup/MobileCard/Skeleton/ProgressBar/ScrollEdgeMask to theme tokens", async () => {
    const {
      InsetGroup,
      MobileCard,
      MobileProgressBar,
      MobileScreen,
      MobileSkeleton,
      ScrollEdgeMask,
    } = primitives;

    const screen = await renderMobileScreen(
      <MobileScreen testID="screen-grouped" surface="grouped" padded>
        <InsetGroup testID="inset-trough" surface="trough">
          <MobileCard testID="card-surface">Card body</MobileCard>
        </InsetGroup>
        <InsetGroup testID="inset-elevated" surface="elevated">
          {null}
        </InsetGroup>
        <MobileProgressBar testID="progress" value={0.426} />
        <MobileProgressBar testID="progress-invalid" value={Number.NaN} />
        <MobileSkeleton testID="skeleton" width={120} height={20} radius="card" />
        <ScrollEdgeMask testID="edge-mask" />
      </MobileScreen>,
      { surfacePreference: "dark" },
    );
    activeScreen = screen;

    const groupedStyle = readStyle(screen.getByTestId("screen-grouped"));
    expect(groupedStyle.backgroundColor).toBe("#111215");
    expect(groupedStyle.paddingHorizontal).toBe(18);

    const insetStyle = readStyle(screen.getByTestId("inset-trough"));
    expect(insetStyle.backgroundColor).toBe("#1C1E24");
    expect(insetStyle.borderRadius).toBe(16);
    expect(insetStyle.paddingHorizontal).toBe(16);
    expect(insetStyle.marginHorizontal).toBe(0);
    expect(readStyle(screen.getByTestId("inset-elevated")).backgroundColor).toBe("#252830");

    const cardStyle = readStyle(screen.getByTestId("card-surface"));
    expect(cardStyle.borderRadius).toBe(14);
    expect(cardStyle.backgroundColor).toBe("#252830");

    const skeletonStyle = readStyle(screen.getByTestId("skeleton"));
    expect(skeletonStyle.width).toBe(120);
    expect(skeletonStyle.height).toBe(20);
    expect(skeletonStyle.borderRadius).toBe(14);
    expect(skeletonStyle.backgroundColor).toBe("#1C1E24");

    const progressFillStyle = readStyle(screen.getByTestId("progress-fill"));
    expect(progressFillStyle.width).toBe("43%");
    expect(progressFillStyle.borderRadius).toBe(999);
    expect(readStyle(screen.getByTestId("progress-invalid-fill")).width).toBe("0%");
    expect(primitives.resolveMobileProgressPercent(1.4)).toBe(100);
    expect(primitives.resolveMobileProgressPercent(-0.2)).toBe(0);

    expect(primitives.SCROLL_EDGE_MASK_HEIGHT).toBe(28);
    const maskStyle = readStyle(screen.getByTestId("edge-mask"));
    expect(maskStyle.height).toBe(28);
    const rect = screen.getByTestId("edge-mask").querySelector("rect");
    expect(rect?.getAttribute("fill") ?? "").toContain("url(#inkade-scroll-edge-mask-");
  });

  test("MobileInput and MobileSwitch own focus, validation, colors, and haptics", async () => {
    const { MobileInput, MobileSwitch } = primitives;

    function FormHarness(): React.ReactElement {
      const [text, setText] = useState("");
      const [enabled, setEnabled] = useState(false);
      return (
        <>
          <MobileInput
            testID="field"
            containerTestID="field-container"
            label="Title"
            value={text}
            onChangeText={setText}
            placeholder="Write a title"
            error={text.trim().length === 0 ? "Required" : null}
          />
          <MobileInput
            testID="multiline"
            containerTestID="multiline-container"
            value="body"
            onChangeText={() => undefined}
            multiline
            helperText="Optional helper"
          />
          <MobileSwitch
            testID="switch"
            accessibilityLabel="Enable alerts"
            value={enabled}
            onValueChange={setEnabled}
          />
        </>
      );
    }

    const screen = await renderMobileScreen(<FormHarness />, { surfacePreference: "dark" });
    activeScreen = screen;

    const input = screen.getByTestId("field") as HTMLInputElement;
    expect(input.placeholder).toBe("Write a title");
    expect(screen.getByText("Title")).toBeTruthy();
    expect(screen.getByTestId("field-error").textContent).toContain("Required");
    expect(readStyle(screen.getByTestId("field-container")).borderRadius).toBe(10);

    await screen.changeText(input, "New title");
    expect(input.value).toBe("New title");
    await screen.waitFor(() => screen.queryByTestId("field-error") === null);
    expect(screen.getByText("Optional helper")).toBeTruthy();
    expect(readStyle(screen.getByTestId("multiline-container")).minHeight).toBeGreaterThanOrEqual(96);

    const sw = screen.getByTestId("switch") as HTMLInputElement;
    expect(sw.checked).toBe(false);
    expect(sw.getAttribute("data-thumb-color")).toBe("#E4E6EC");
    expect(sw.getAttribute("data-track-false")).toBe("#4B5162");
    expect(sw.getAttribute("data-ios-background-color")).toBe("#4B5162");
    expect(sw.getAttribute("aria-label")).toBe("Enable alerts");
    await screen.toggleSwitch(sw);
    await screen.waitFor(() => sw.checked === true);
    const darkTheme = buildMobileTheme({ preference: "dark", accentPreset: "mono" });
    expect(sw.getAttribute("data-thumb-color")).toBe(darkTheme.colors.actionTintOnSolid);
    expect(getRecordedHapticEvents().length).toBeGreaterThan(0);
  });

  test("MobileRow defaults to inset='none' with zero padding and no negative margins, caps meta at 3 signals, and aligns its hairline", async () => {
    const { MobileRow } = primitives;
    const meta = Array.from({ length: 5 }, (_, index) => ({
      key: `m${index + 1}`,
      label: `Meta ${index + 1}`,
    }));

    const screen = await renderMobileScreen(
      <>
        <MobileRow
          testID="row-default"
          title="Default row"
          subtitle="Subtitle"
          meta={meta}
          leading={<span>L</span>}
          onPress={() => undefined}
        />
        <MobileRow testID="row-screen" inset="screen" title="Screen row" showDivider={false} />
      </>,
    );
    activeScreen = screen;

    const rowStyle = readStyle(screen.getByTestId("row-default"));
    expect(rowStyle.paddingHorizontal).toBe(0);
    expect(rowStyle.marginHorizontal).toBeUndefined();
    expect(rowStyle.minHeight).toBeGreaterThanOrEqual(56);
    const rawRowStyle = screen.getByTestId("row-default").getAttribute("data-style") ?? "";
    expect(rawRowStyle).not.toContain("-1");

    expect(screen.queryByText("Meta 1")).toBeTruthy();
    expect(screen.queryByText("Meta 3")).toBeTruthy();
    expect(screen.queryByText("Meta 4")).toBeNull();
    expect(screen.queryByText("Meta 5")).toBeNull();

    const dividerStyle = readStyle(screen.getByTestId("row-default-divider"));
    expect(dividerStyle.height).toBe(0.5);
    expect(dividerStyle.left).toBeGreaterThanOrEqual(36);
    expect(dividerStyle.right).toBe(0);

    const screenRowStyle = readStyle(screen.getByTestId("row-screen"));
    expect(screenRowStyle.paddingHorizontal).toBe(18);
    expect(screen.queryByTestId("row-screen-divider")).toBeNull();
  });

  test("MobileBanner enforces Budget=1 by rendering only the highest-priority banner", async () => {
    const { MOBILE_BANNER_BUDGET, MobileBanner, selectHighestPriorityBanner } = primitives;
    const dismissed: string[] = [];
    const actions: string[] = [];

    const banners = [
      { key: "low", message: "Low info", tone: "info" as const, testID: "banner-low" },
      {
        key: "high",
        message: "Sync failed",
        tone: "destructive" as const,
        actionLabel: "Retry",
        onAction: () => actions.push("retry"),
        onDismiss: () => dismissed.push("dismiss"),
        testID: "banner-high",
      },
      { key: "warn", message: "Pending", tone: "warning" as const, testID: "banner-warn" },
    ];

    expect(
      selectHighestPriorityBanner([
        { key: "a", message: "A", tone: "success" },
        { key: "b", message: "B", tone: "warning" },
        { key: "c", message: "C", tone: "warning" },
      ])?.key,
    ).toBe("b");
    expect(
      selectHighestPriorityBanner([
        { key: "explicit", message: "Explicit", tone: "success", priority: 99 },
        { key: "urgent", message: "Urgent", tone: "destructive" },
      ])?.key,
    ).toBe("explicit");
    expect(selectHighestPriorityBanner([])).toBeNull();
    expect(MOBILE_BANNER_BUDGET).toBe(1);

    const screen = await renderMobileScreen(<MobileBanner banners={banners} />);
    activeScreen = screen;

    expect(screen.getByTestId("banner-high")).toBeTruthy();
    expect(screen.queryByTestId("banner-low")).toBeNull();
    expect(screen.queryByTestId("banner-warn")).toBeNull();
    expect(screen.container.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(screen.getByTestId("banner-high").textContent).toContain("Sync failed");

    await screen.press(screen.getByTestId("banner-high-action"));
    await screen.press(screen.getByTestId("banner-high-dismiss"));
    expect(actions).toEqual(["retry"]);
    expect(dismissed).toEqual(["dismiss"]);
    expect(getRecordedHapticEvents().length).toBeGreaterThanOrEqual(2);
  });

  test("MobileButton supports compact/iconOnly/loading with centralized press scale, haptics, and touch targets", async () => {
    const { MobileButton } = primitives;
    const theme = buildMobileTheme({ preference: "light", platformOs: "ios" });
    const reducedTheme = buildMobileTheme({
      preference: "light",
      platformOs: "ios",
      motionProfile: "reduced-pulse",
    });
    expect(primitives.MOBILE_PRESS_SCALE).toBe(0.97);
    expect(primitives.resolveMobilePressScale(theme, true)).toBe(0.97);
    expect(primitives.resolveMobilePressScale(theme, false)).toBe(1);
    expect(primitives.resolveMobilePressScale(reducedTheme, true)).toBe(1);
    expect(primitives.resolveMobileTouchTarget(theme)).toBe(44);
    expect(
      primitives.resolveMobileTouchTarget(
        buildMobileTheme({ preference: "light", platformOs: "android" }),
      ),
    ).toBe(48);
    expect(primitives.resolveCompactHitSlop(32, 48)).toEqual({
      top: 8,
      bottom: 8,
      left: 4,
      right: 4,
    });
    expect(primitives.resolveCompactHitSlop(48, 48)).toEqual({
      top: 0,
      bottom: 0,
      left: 4,
      right: 4,
    });

    const presses: string[] = [];
    const screen = await renderMobileScreen(
      <>
        <MobileButton testID="btn-compact" label="Compact" compact onPress={() => presses.push("compact")} />
        <MobileButton
          testID="btn-icon"
          label="Add item"
          iconOnly
          icon={<span data-testid="btn-icon-glyph">+</span>}
          onPress={() => presses.push("icon")}
        />
        <MobileButton testID="btn-loading" label="Saving" loading onPress={() => presses.push("loading")} />
        <MobileButton
          testID="btn-variants"
          label="Ink"
          variant="ink"
          onPress={() => presses.push("ink")}
        />
      </>,
    );
    activeScreen = screen;

    const compactStyle = readStyle(screen.getByTestId("btn-compact"));
    expect(compactStyle.minHeight).toBe(32);
    expect(compactStyle.paddingHorizontal).toBe(10);
    expect(compactStyle.paddingVertical).toBe(5);
    const iconStyle = readStyle(screen.getByTestId("btn-icon"));
    expect(iconStyle.minHeight).toBe(42);
    expect(iconStyle.width).toBe(42);
    expect(iconStyle.paddingHorizontal).toBe(0);
    expect(screen.getByTestId("btn-icon").textContent).not.toContain("Add item");
    expect(screen.getByTestId("btn-icon-glyph")).toBeTruthy();
    expect(screen.getByTestId("btn-icon").getAttribute("aria-label")).toBe("Add item");

    const loadingButton = screen.getByTestId("btn-loading");
    expect(loadingButton.querySelector('[role="progressbar"]')).toBeTruthy();
    expect(loadingButton.getAttribute("aria-disabled")).toBe("true");
    await screen.press(loadingButton);
    expect(presses).not.toContain("loading");

    await screen.press(screen.getByTestId("btn-compact"));
    await screen.press(screen.getByTestId("btn-icon"));
    expect(presses).toEqual(["compact", "icon"]);
    expect(getRecordedHapticEvents().length).toBeGreaterThanOrEqual(2);

    const ink = primitives.resolveMobileButtonAppearance(theme, "ink");
    const tonal = primitives.resolveMobileButtonAppearance(theme, "tonal");
    const outline = primitives.resolveMobileButtonAppearance(theme, "outline");
    expect(ink.backgroundColor).toBe(theme.colors.foreground);
    expect(tonal.backgroundColor).toBe(theme.colors.subtleSurface);
    expect(outline.backgroundColor).toBe("transparent");
    expect(outline.borderWidth).toBe(1);
  });

  test("SpacePickerChips is exported from the native barrel and selects a space", async () => {
    const { SpacePickerChips } = primitives;
    const selected: string[] = [];
    const screen = await renderMobileScreen(
      <SpacePickerChips
        spaces={SPACES}
        selectedSpaceId={asSpaceId("spc_work")}
        onSelect={(spaceId) => selected.push(spaceId)}
      />,
      { locale: "en-US" },
    );
    activeScreen = screen;

    expect(screen.getByText(enUS.mobile.capture.spaceLabel)).toBeTruthy();
    expect(screen.getByText("Work")).toBeTruthy();
    const lifeChip = screen.getByText("Life").closest("button");
    expect(lifeChip).toBeTruthy();
    if (lifeChip) await screen.press(lifeChip);
    expect(selected).toEqual(["spc_life"]);
    expect(useAppStore.getState().hapticsEnabled).toBe(true);
  });
});
