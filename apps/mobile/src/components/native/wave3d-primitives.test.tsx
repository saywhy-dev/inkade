import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { enUS } from "@inkade/i18n";
import React, { useState } from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { buildMobileTheme } from "../../theme/tokens.ts";
import type { MobileFilterOption } from "./MobileFilterBar.tsx";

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

describe("Wave 3D native primitives", () => {
  test("resolveMobileButtonAppearance maps all 4 variants to borderless semantic tokens", () => {
    const theme = buildMobileTheme({
      preference: "light",
      systemScheme: "light",
      accentPreset: "mono",
      paperMode: "default",
      systemReduceMotion: false,
    });

    const primary = primitives.resolveMobileButtonAppearance(theme, "primary");
    const secondary = primitives.resolveMobileButtonAppearance(theme, "secondary");
    const ghost = primitives.resolveMobileButtonAppearance(theme, "ghost");
    const destructive = primitives.resolveMobileButtonAppearance(theme, "destructive");

    expect(primary.backgroundColor).toBe(theme.colors.actionTint);
    expect(primary.textColor).toBe(theme.colors.actionTintOnSolid);
    expect(secondary.backgroundColor).toBe(theme.colors.subtleSurface);
    expect(ghost.backgroundColor).toBe("transparent");
    expect(ghost.textColor).toBe(theme.colors.actionTint);
    expect(destructive.backgroundColor).toBe(theme.colors.destructiveSubtle);
    expect(destructive.textColor).toBe(theme.colors.destructive);
  });

  test("resolveMobileBadgeColors maps every badge tone semantically", () => {
    const theme = buildMobileTheme({
      preference: "dark",
      systemScheme: "dark",
      accentPreset: "indigo",
      paperMode: "default",
      systemReduceMotion: false,
    });

    expect(primitives.resolveMobileBadgeColors(theme, "accent")).toEqual({
      backgroundColor: theme.colors.actionTintSubtle,
      textColor: theme.colors.actionTint,
    });
    expect(primitives.resolveMobileBadgeColors(theme, "warning").textColor).toBe(theme.colors.warning);
    expect(primitives.resolveMobileBadgeColors(theme, "success").textColor).toBe(theme.colors.success);
    expect(primitives.resolveMobileBadgeColors(theme, "destructive").textColor).toBe(
      theme.colors.destructive,
    );
    expect(primitives.resolveMobileBadgeColors(theme, "info").textColor).toBe(theme.colors.info);
  });

  test("resolveFilterBarNextValue toggles active chips back to 'all' and resets explicitly on allKey", () => {
    expect(
      primitives.resolveFilterBarNextValue({ activeKey: "all", tappedKey: "clips", allKey: "all" }),
    ).toBe("clips");
    expect(
      primitives.resolveFilterBarNextValue({ activeKey: "clips", tappedKey: "clips", allKey: "all" }),
    ).toBe("all");
    expect(
      primitives.resolveFilterBarNextValue({ activeKey: "clips", tappedKey: "all", allKey: "all" }),
    ).toBe("all");
    expect(
      primitives.resolveFilterBarNextValue({ activeKey: "urgent", tappedKey: "urgent" }),
    ).toBeNull();
  });

  test("renders MobileButton, MobileBadge, MobileSectionHeader, MobileSearchInput, MobileFilterBar, and ConfirmActionSheet without the retired MobileSearchTrigger", async () => {
    expect("MobileSearchTrigger" in primitives).toBe(false);
    const {
      ConfirmActionSheet,
      MobileBadge,
      MobileButton,
      MobileFilterBar,
      MobileSearchInput,
      MobileSectionHeader,
    } = primitives;

    const events: string[] = [];
    const options: readonly MobileFilterOption<"all" | "open" | "done">[] = [
      { key: "all", label: "All", testID: "flt-all" },
      { key: "open", label: "Open", count: 3, testID: "flt-open" },
      { key: "done", label: "Done", testID: "flt-done" },
    ];

    function PrimitivesShowcase(): React.ReactElement {
      const [query, setQuery] = useState("abc");
      const [filterKey, setFilterKey] = useState<"all" | "open" | "done">("all");
      const [collapsed, setCollapsed] = useState(false);
      const [confirmOpen, setConfirmOpen] = useState(true);

      return (
        <>
          <MobileSectionHeader
            testID="showcase-sec-header"
            title="Tasks"
            count={4}
            collapsible
            collapsed={collapsed}
            onToggleCollapse={() => setCollapsed((v) => !v)}
            actionLabel="Reset"
            onAction={() => events.push("header-action")}
            actionTestID="showcase-sec-action"
          />
          <MobileSearchInput
            testID="showcase-input"
            clearTestID="showcase-input-clear"
            variant="header"
            value={query}
            onChangeText={setQuery}
            placeholder="Search"
          />
          <MobileFilterBar
            testID="showcase-filter-bar"
            options={options}
            selectedKey={filterKey}
            allKey="all"
            onSelect={(next) => setFilterKey(next ?? "all")}
          />
          <MobileBadge testID="showcase-badge" tone="warning" label="Pending" />
          <MobileButton
            testID="showcase-btn"
            variant="destructive"
            label="Remove"
            onPress={() => setConfirmOpen(true)}
          />
          <ConfirmActionSheet
            testID="showcase-confirm-sheet"
            confirmTestID="showcase-confirm-ok"
            cancelTestID="showcase-confirm-cancel"
            visible={confirmOpen}
            policyId="task.delete"
            title="Delete item?"
            description="Irreversible action"
            confirmLabel={enUS.tasks.deleteTaskConfirm}
            onConfirm={() => {
              events.push("confirmed");
              setConfirmOpen(false);
            }}
            onClose={() => setConfirmOpen(false)}
          />
        </>
      );
    }

    const screen = await renderMobileScreen(<PrimitivesShowcase />);
    activeScreen = screen;

    expect(screen.getByTestId("showcase-badge").textContent).toContain("Pending");
    expect(screen.getByTestId("showcase-confirm-sheet")).toBeTruthy();

    await screen.press(screen.getByTestId("showcase-input-clear"));
    expect((screen.getByTestId("showcase-input") as HTMLInputElement).value).toBe("");

    await screen.press(screen.getByTestId("flt-open"));
    expect(screen.getByTestId("flt-open").getAttribute("aria-selected")).toBe("true");
    await screen.press(screen.getByTestId("flt-open"));
    expect(screen.getByTestId("flt-all").getAttribute("aria-selected")).toBe("true");

    await screen.press(screen.getByTestId("showcase-sec-action"));
    await screen.press(screen.getByTestId("showcase-confirm-ok"));
    expect(events).toEqual(["header-action", "confirmed"]);
    await screen.waitFor(() => screen.queryByTestId("showcase-confirm-sheet") === null);

    // #13 & #14: unique SVG gradient IDs across multiple MobileFilterBars & flexShrink: 1 labels
    const screen2 = await renderMobileScreen(
      <>
        <MobileFilterBar testID="bar-1" options={options} selectedKey="all" onSelect={() => undefined} />
        <MobileFilterBar testID="bar-2" options={options} selectedKey="open" onSelect={() => undefined} />
        <MobileButton testID="shrink-btn" label="Button Label" onPress={() => undefined} />
        <MobileBadge testID="shrink-badge" label="Badge Label" />
      </>,
    );
    try {
      const gradFills = Array.from(screen2.container.querySelectorAll("rect"))
        .map((el) => el.getAttribute("fill"))
        .filter((fill): fill is string => typeof fill === "string" && fill.startsWith("url(#"));
      expect(gradFills).toHaveLength(2);
      expect(new Set(gradFills).size).toBe(2);
      expect(
        screen2.getByTestId("shrink-btn").querySelector("span")?.getAttribute("data-style"),
      ).toContain('"flexShrink":1');
      expect(
        screen2.getByTestId("shrink-badge").querySelector("span")?.getAttribute("data-style"),
      ).toContain('"flexShrink":1');
    } finally {
      await screen2.unmount();
    }
  });

  test("MobileSectionHeader icon well expands around wide progress pills without clipping", async () => {
    const { MobileSectionHeader } = primitives;
    const screen = await renderMobileScreen(
      <MobileSectionHeader
        testID="wide-icon-header"
        title="Focus tasks"
        icon={<span data-testid="wide-icon-content">0/1</span>}
      />,
    );
    activeScreen = screen;

    const iconWell = screen.getByTestId("wide-icon-header-icon-well");
    const wellStyle = JSON.parse(iconWell.getAttribute("data-style") ?? "{}") as Record<
      string,
      unknown
    >;
    expect(wellStyle.minWidth).toBe(20);
    expect(wellStyle.minHeight).toBe(20);
    expect(wellStyle.borderWidth).toBeUndefined();
    expect(wellStyle.flexShrink).toBe(0);
    expect(wellStyle.width).toBeUndefined();
    expect(screen.getByTestId("wide-icon-content").parentElement).toBe(iconWell);
  });

  test("ToastHost moves inside active MobileBottomSheet modal, avoids root duplicate, and ConfirmActionSheet retains on error", async () => {
    const { ConfirmActionSheet, MobileBottomSheet } = primitives;
    const { useAppStore } = await import("../../store/app-store.ts");
    const { enUS: i18nEn } = await import("@inkade/i18n");

    let failFirstConfirm = true;
    function ModalToastHarness(): React.ReactElement {
      const [sheetOpen, setSheetOpen] = useState(true);
      const [confirmOpen, setConfirmOpen] = useState(false);
      return (
        <>
          <MobileBottomSheet
            visible={sheetOpen}
            onClose={() => setSheetOpen(false)}
            testID="inner-sheet"
            title="Inner"
          >
            <primitives.MobileButton
              testID="open-confirm-btn"
              label="Open confirm"
              onPress={() => {
                setSheetOpen(false);
                setConfirmOpen(true);
              }}
            />
          </MobileBottomSheet>
          <ConfirmActionSheet
            visible={confirmOpen}
            title="Confirm risk"
            confirmLabel={i18nEn.tasks.deleteTaskConfirm}
            testID="err-confirm-sheet"
            confirmTestID="err-confirm-ok"
            cancelTestID="err-confirm-cancel"
            onConfirm={() => {
              if (failFirstConfirm) {
                failFirstConfirm = false;
                return Promise.reject(new Error("Server conflict 409"));
              }
              setConfirmOpen(false);
              return Promise.resolve();
            }}
            onClose={() => setConfirmOpen(false)}
          />
        </>
      );
    }

    const screen = await renderMobileScreen(<ModalToastHarness />);
    activeScreen = screen;

    const modalEl = screen.container.querySelector('[data-rn-modal="true"]');
    expect(modalEl).toBeTruthy();

    React.act(() => {
      useAppStore.getState().showToast(
        {
          message: "Saved inside modal",
          tone: "success",
          actionLabel: "Inspect",
          onAction: () => undefined,
        },
        10_000,
      );
    });
    const toastCards = screen.container.querySelectorAll('[data-testid="global-toast-card"]');
    expect(toastCards).toHaveLength(1);
    expect(modalEl?.contains(toastCards[0]!)).toBe(true);
    const actionBtn = screen.getByTestId("global-toast-action-btn");
    expect(actionBtn.innerHTML.toLowerCase()).toContain("#93c5fd");

    // Transition to ConfirmActionSheet and reject once -> sheet stays open with inline error box.
    await screen.press(screen.getByTestId("open-confirm-btn"));
    await screen.waitFor(() => screen.queryByTestId("err-confirm-sheet"));
    expect(screen.container.querySelectorAll('[data-rn-modal="true"]')).toHaveLength(1);

    await screen.press(screen.getByTestId("err-confirm-ok"));
    const inlineErr = await screen.waitFor(() => screen.queryByTestId("confirm-action-error"));
    expect(inlineErr.textContent).toContain(enUS.mobile.offline.errorConflict);
    expect(inlineErr.textContent).not.toContain("Server conflict 409");
    expect(screen.queryByTestId("err-confirm-sheet")).toBeTruthy();

    // Retry succeeds -> sheet closes.
    await screen.press(screen.getByTestId("err-confirm-ok"));
    await screen.waitFor(() => screen.queryByTestId("err-confirm-sheet") === null);
  });
});
