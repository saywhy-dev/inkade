import type { MobileCanvasThemePayload } from "@inkade/core/pure";
import { enUS, zhCN } from "@inkade/i18n";
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { READER_FONT_OPTIONS } from "../features/settings/settings-helpers.ts";
import { readKvString } from "../storage/kv.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";

const SHEET_TEST_ID = "doc-typography-sheet";
/** `rn-module-mocks` pins the mock device to 390x844pt, so sheet detents scale off 844. */
const MOCKED_WINDOW_HEIGHT = 844;
/** 0.62 (`half`, the medium sheet tier) × 844 = 523.28 → 523. */
const MEDIUM_DETENT_MAX_HEIGHT = 523;
/** 0.9 (`tall`) × 844 = 759.6 → 760: the height this wave must move away from. */
const TALL_DETENT_MAX_HEIGHT = 760;

let DocumentTypographySheet: typeof import("./DocumentTypographySheet.tsx").DocumentTypographySheet;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  DocumentTypographySheet = (await import("./DocumentTypographySheet.tsx")).DocumentTypographySheet;
});

afterEach(async () => {
  if (!activeScreen) return;
  const screen = activeScreen;
  activeScreen = null;
  await screen.unmount();
});

function readDataStyle(element: Element): Record<string, unknown> {
  const raw = element.getAttribute("data-style");
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

function preferenceUpdates(screen: RenderedMobileScreen): readonly Record<string, unknown>[] {
  return screen.requests
    .filter((request) => request.method === "PATCH" && request.path === "/api/v1/preferences")
    .map((request) => request.body as Record<string, unknown>);
}

async function renderSheet(options: {
  readonly onThemeChange?: ((theme: MobileCanvasThemePayload) => void) | undefined;
} = {}): Promise<RenderedMobileScreen> {
  const screen = await renderMobileScreen(
    <DocumentTypographySheet
      visible
      onClose={() => undefined}
      onThemeChange={options.onThemeChange}
    />,
  );
  activeScreen = screen;
  await screen.waitFor(() => screen.queryByTestId(SHEET_TEST_ID));
  return screen;
}

describe("lean document typography sheet", () => {
  test("keeps the live specimen and readerFont/fontSize/paper/surface controls while the 10-skin grid stays retired", async () => {
    const screen = await renderSheet();

    expect(screen.getByTestId(SHEET_TEST_ID)).toBeTruthy();
    expect(screen.getByTestId("doc-typography-specimen")).toBeTruthy();
    expect(screen.getByTestId("doc-typography-font-control")).toBeTruthy();
    for (const font of READER_FONT_OPTIONS) {
      expect(screen.getByTestId(`doc-typography-font-${font}`)).toBeTruthy();
    }
    for (const size of ["sm", "base", "lg"] as const) {
      expect(screen.getByTestId(`doc-typography-size-${size}`)).toBeTruthy();
    }
    for (const paper of ["default", "sepia"] as const) {
      expect(screen.getByTestId(`doc-typography-paper-${paper}`)).toBeTruthy();
    }
    for (const surface of ["system", "light", "light-dimmed", "dark", "dark-dimmed"] as const) {
      expect(screen.getByTestId(`settings-surface-${surface}`)).toBeTruthy();
    }

    const renderedLabels = Array.from(screen.container.querySelectorAll("[aria-label]")).map(
      (el) => el.getAttribute("aria-label") ?? "",
    );
    expect(renderedLabels.some((label) => label.includes("Control UI"))).toBe(false);
    expect(renderedLabels.some((label) => /skin|皮肤/i.test(label))).toBe(false);
    expect("skin" in enUS.mobile.settings).toBe(false);
    expect("skin" in zhCN.mobile.settings).toBe(false);
    expect(
      enUS.mobile.settings.appearanceSheetSubtitle.toLowerCase().includes("skin"),
    ).toBe(false);
    expect(enUS.mobile.settings.appearanceSheetSubtitle).toBe("Surface & accent");
    expect(zhCN.mobile.settings.appearanceSheetSubtitle).toBe("表面与强调色");
    expect(screen.queryByTestId("settings-skin-entry-row")).toBeNull();
    expect(screen.queryByTestId("settings-skin-sheet")).toBeNull();
  });

  test("retires TypographySkinGrid, skin settings modules, and the skin pipeline imports from the sheet module", async () => {
    const source = await Bun.file(
      new URL("./DocumentTypographySheet.tsx", import.meta.url),
    ).text();

    for (const retired of [
      "TypographySkinGrid",
      "SkinSwatchGraphic",
      "buildSkinSwatchPreviews",
      "resolveSkinNameKey",
      "resolveSkinTagKey",
      "buildUiSkinPreferencesPatch",
      "setUiSkinId",
      "UiSkinId",
    ]) {
      expect(source.includes(retired)).toBe(false);
    }
    expect(
      await Bun.file(new URL("../features/settings/SkinPickerSheet.tsx", import.meta.url)).exists(),
    ).toBe(false);
    expect(
      await Bun.file(
        new URL("../features/settings/skin-swatch-catalog.ts", import.meta.url),
      ).exists(),
    ).toBe(false);
    // The sheet must still own live typography controls, so the guard above cannot pass vacuously.
    expect(source.includes("READER_FONT_OPTIONS")).toBe(true);
    expect(source.includes("buildReaderFontPreferencesPatch")).toBe(true);
  });

  test("renders at the medium half detent instead of the previous tall detent", async () => {
    const screen = await renderSheet();

    const sheetStyle = readDataStyle(screen.getByTestId(SHEET_TEST_ID));
    expect(sheetStyle.maxHeight).toBe(MEDIUM_DETENT_MAX_HEIGHT);
    expect(sheetStyle.maxHeight).not.toBe(TALL_DETENT_MAX_HEIGHT);
    // Medium keeps the live canvas visible above the sheet.
    expect(sheetStyle.maxHeight as number).toBeLessThan(
      Math.round(MOCKED_WINDOW_HEIGHT * 0.9),
    );
  });

  test("readerFont changes update the mobile theme, push the live canvas payload, and persist the remote patch", async () => {
    const payloads: MobileCanvasThemePayload[] = [];
    const screen = await renderSheet({ onThemeChange: (theme) => payloads.push(theme) });

    expect(screen.getByTestId("doc-typography-font-sans").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(payloads).toHaveLength(0);

    await screen.press(screen.getByTestId("doc-typography-font-serif"));
    await screen.waitFor(() => screen.getByTestId("doc-typography-font-serif").getAttribute("aria-selected") === "true");

    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toEqual({
      surface: "light",
      accent: "mono",
      paperMode: "default",
      readerFont: "serif",
      fontSize: "base",
      typeset: "standard",
      motionProfile: "comfort",
      fontScale: 1,
    });
    expect(readKvString(MOBILE_KV_KEYS.readerFont)).toBe("serif");
    expect(
      screen.getByTestId("doc-typography-specimen").getAttribute("data-style"),
    ).toContain("Georgia");

    await screen.waitFor(() => (preferenceUpdates(screen).length === 1 ? true : null));
    expect(preferenceUpdates(screen)).toEqual([{ reader: { fontFamily: "serif" } }]);

    await screen.press(screen.getByTestId("doc-typography-font-mono"));
    await screen.waitFor(() => (payloads.length === 2 ? true : null));
    expect(payloads[1]?.readerFont).toBe("mono");
    // A later change still ships the whole live theme, not a font-only fragment.
    expect(payloads[1]?.readerFont).not.toBe(payloads[1]?.fontSize);
    expect(payloads[1]?.surface).toBe("light");
    expect(readKvString(MOBILE_KV_KEYS.readerFont)).toBe("mono");
    await screen.waitFor(() =>
      screen.getByTestId("doc-typography-specimen").getAttribute("data-style")?.includes("Menlo")
        ? true
        : null,
    );

    await screen.waitFor(() => (preferenceUpdates(screen).length === 2 ? true : null));
    expect(preferenceUpdates(screen)).toEqual([
      { reader: { fontFamily: "serif" } },
      { reader: { fontFamily: "mono" } },
    ]);
  });

  test("fontSize, paper, and surface controls keep pushing their canvas payload and remote patches", async () => {
    const payloads: MobileCanvasThemePayload[] = [];
    const screen = await renderSheet({ onThemeChange: (theme) => payloads.push(theme) });

    await screen.press(screen.getByTestId("doc-typography-size-lg"));
    await screen.waitFor(() => (payloads.length === 1 ? true : null));
    expect(payloads[0]?.fontSize).toBe("lg");
    expect(readKvString(MOBILE_KV_KEYS.readerFontSize)).toBe("lg");
    await screen.waitFor(() =>
      screen.getByTestId("doc-typography-specimen").getAttribute("data-style")?.includes("18.5")
        ? true
        : null,
    );

    await screen.press(screen.getByTestId("doc-typography-paper-sepia"));
    await screen.waitFor(() => (payloads.length === 2 ? true : null));
    expect(payloads[1]?.paperMode).toBe("sepia");
    // The payload spread the already-updated theme, so fontSize survives the paper change.
    expect(payloads[1]?.fontSize).toBe("lg");
    expect(readKvString(MOBILE_KV_KEYS.paper)).toBe("sepia");

    await screen.press(screen.getByTestId("settings-surface-dark"));
    await screen.waitFor(() => (payloads.length === 3 ? true : null));
    expect(payloads[2]?.surface).toBe("dark");
    expect(payloads[2]?.paperMode).toBe("sepia");
    expect(readKvString(MOBILE_KV_KEYS.surface)).toBe("dark");

    // Only reader typography mutations sync to server; surface stays strictly device-local.
    await screen.waitFor(() => (preferenceUpdates(screen).length === 2 ? true : null));
    expect(preferenceUpdates(screen)).toEqual([
      { reader: { fontSize: "lg" } },
      { reader: { paper: "sepia" } },
    ]);
  });
});
