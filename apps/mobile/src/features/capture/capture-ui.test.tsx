import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { enUS, zhCN } from "@inkade/i18n";
import React, { useState } from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { CaptureAccessoryToolbar } from "./CaptureAccessoryToolbar.tsx";
import { CaptureModalHeader } from "./CaptureModalHeader.tsx";
import type { CaptureTarget } from "../../lib/capture-intent.ts";

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function CaptureChromeHarness({
  initialTarget = "daily",
  canSave = true,
  onDismiss,
  onSubmit,
}: {
  readonly initialTarget?: CaptureTarget;
  readonly canSave?: boolean;
  readonly onDismiss?: () => void;
  readonly onSubmit?: () => void;
}): React.ReactElement {
  const [target, setTarget] = useState<CaptureTarget>(initialTarget);
  const [optionsExpanded, setOptionsExpanded] = useState(false);
  const [isPreview, setIsPreview] = useState(false);

  return (
    <>
      <CaptureModalHeader
        topInset={0}
        target={target}
        canSave={canSave}
        submitting={false}
        onDismiss={onDismiss ?? (() => undefined)}
        onSelectTarget={setTarget}
        onSubmit={onSubmit ?? (() => undefined)}
      />
      <CaptureAccessoryToolbar
        target={target}
        selectedSpaceName="Research"
        optionsExpanded={optionsExpanded}
        isPreview={isPreview}
        onToggleSpaceOptions={() => setOptionsExpanded((prev) => !prev)}
        onCommand={() => undefined}
        onTogglePreview={() => setIsPreview((prev) => !prev)}
      />
    </>
  );
}

function assertNoDuplicatedTargets(screen: RenderedMobileScreen): void {
  for (const target of ["daily", "inbox", "clip"] as const) {
    expect(screen.getAllByTestId(`capture-target-${target}`)).toHaveLength(1);
    expect(screen.getAllByTestId(`capture-dock-target-${target}`)).toHaveLength(0);
  }
  expect(screen.getAllByTestId("capture-dual-layer-dock")).toHaveLength(0);
  expect(screen.queryByTestId("capture-target-switcher-btn")).toBeNull();
  expect(screen.getAllByTestId("capture-target-segmented")).toHaveLength(1);
  expect(screen.getAllByTestId("capture-single-layer-dock")).toHaveLength(1);
}

describe("Capture explicit header target switcher and single-layer dock", () => {
  test("header segmented switcher is the single target source across daily, inbox, and clip", async () => {
    const screen = await renderMobileScreen(<CaptureChromeHarness />);
    activeScreen = screen;

    assertNoDuplicatedTargets(screen);
    expect(screen.getAllByTestId("capture-format-capsule")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-dock-space-pill")).toHaveLength(0);
    expect(screen.getByTestId("capture-target-daily").getAttribute("aria-selected")).toBe("true");

    await screen.press(screen.getByTestId("capture-target-inbox"));
    await screen.waitFor(() => screen.queryByTestId("capture-dock-space-pill"));
    assertNoDuplicatedTargets(screen);
    expect(screen.getAllByTestId("capture-format-capsule")).toHaveLength(1);
    expect(screen.getAllByTestId("capture-dock-space-pill")).toHaveLength(1);
    expect(screen.getByTestId("capture-target-inbox").getAttribute("aria-selected")).toBe("true");

    await screen.press(screen.getByTestId("capture-target-clip"));
    await screen.waitFor(() => screen.queryByTestId("capture-format-capsule") === null);
    assertNoDuplicatedTargets(screen);
    expect(screen.getAllByTestId("capture-format-capsule")).toHaveLength(0);
    expect(screen.getAllByTestId("capture-dock-space-pill")).toHaveLength(1);
    expect(screen.getByTestId("capture-target-clip").getAttribute("aria-selected")).toBe("true");

    await screen.press(screen.getByTestId("capture-target-daily"));
    await screen.waitFor(() => screen.queryByTestId("capture-dock-space-pill") === null);
    assertNoDuplicatedTargets(screen);
    expect(screen.getAllByTestId("capture-format-capsule")).toHaveLength(1);
    expect(screen.getByTestId("capture-target-daily").getAttribute("aria-selected")).toBe("true");
  });

  test("keeps capture-cancel-btn and Save Capture submit accessibility label intact", async () => {
    let dismissed = false;
    let submitted = false;
    const screen = await renderMobileScreen(
      <CaptureChromeHarness
        onDismiss={() => {
          dismissed = true;
        }}
        onSubmit={() => {
          submitted = true;
        }}
      />,
    );
    activeScreen = screen;

    expect(screen.getByTestId("capture-cancel-btn")).toBeTruthy();
    const submitBtn = screen.getByTestId("capture-submit-btn");
    expect(submitBtn.getAttribute("aria-label")).toBe(enUS.mobile.capture.submitBtn);
    expect(enUS.mobile.capture.submitBtn).toBe("Save Capture");

    await screen.press(screen.getByTestId("capture-cancel-btn"));
    expect(dismissed).toBe(true);
    await screen.press(submitBtn);
    expect(submitted).toBe(true);
  });

  test("uses 立即保存 submit accessibility label in zh-CN locale", async () => {
    const screen = await renderMobileScreen(<CaptureChromeHarness />, { locale: "zh-CN" });
    activeScreen = screen;

    expect(screen.getByTestId("capture-cancel-btn")).toBeTruthy();
    const submitBtn = screen.getByTestId("capture-submit-btn");
    expect(submitBtn.getAttribute("aria-label")).toBe(zhCN.mobile.capture.submitBtn);
    expect(zhCN.mobile.capture.submitBtn).toBe("立即保存");
  });

});
