import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { buildMobileTheme } from "../../theme/tokens.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { buildSevenDayStrip, resolveDailyTaskDateBadge } from "./daily-helpers.ts";

let DailySevenDayStrip: typeof import("./DailySevenDayStrip.tsx").DailySevenDayStrip;

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  DailySevenDayStrip = (await import("./DailySevenDayStrip.tsx")).DailySevenDayStrip;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function parseStyle(element: Element | null | undefined): Record<string, unknown> {
  if (!element) throw new Error("Expected rendered element");
  const raw = element.getAttribute("data-style");
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function dayButton(screen: RenderedMobileScreen, isoDate: string): HTMLElement {
  const button = screen.container.querySelector<HTMLElement>(
    `button[aria-label="${isoDate}"]`,
  );
  if (!button) throw new Error(`Expected day button for ${isoDate}`);
  return button;
}

function dayVisualParts(button: HTMLElement): {
  readonly weekday: Element;
  readonly pill: Element;
  readonly dayNum: Element;
  readonly dot: Element;
} {
  const children = Array.from(button.children);
  const weekday = children[0];
  const pill = children[1];
  const dot = children[2];
  const dayNum = pill?.children[0];
  if (!weekday || !pill || !dot || !dayNum) {
    throw new Error("Unexpected DailySevenDayStrip DOM structure");
  }
  return { weekday, pill, dayNum, dot };
}

async function renderStrip(input: {
  readonly surface: "light" | "dark";
  readonly selectedDate: string;
  readonly todayDate: string;
  readonly populatedDates?: readonly string[];
  readonly onSelectDate?: (isoDate: string) => void;
}): Promise<RenderedMobileScreen> {
  const screen = await renderMobileScreen(
    <DailySevenDayStrip
      stripDays={buildSevenDayStrip(input.selectedDate, input.todayDate)}
      populatedDates={new Set(input.populatedDates ?? [])}
      locale="en-US"
      hapticsEnabled={false}
      onSelectDate={input.onSelectDate ?? (() => undefined)}
    />,
    { surfacePreference: input.surface },
  );
  activeScreen = screen;
  await screen.waitFor(() => screen.container.querySelector(`button[aria-label="${input.todayDate}"]`));
  return screen;
}

describe("DailySevenDayStrip restrained mono accent & today semantics", () => {
  test("today selected pill uses actionTint + actionTintOnSolid instead of todayFlag in light and dark", async () => {
    for (const surface of ["light", "dark"] as const) {
      const todayDate = "2026-12-08";
      const theme = buildMobileTheme({ preference: surface, accentPreset: "mono" });
      const screen = await renderStrip({
        surface,
        selectedDate: todayDate,
        todayDate,
        populatedDates: [todayDate],
      });

      const parts = dayVisualParts(dayButton(screen, todayDate));
      const pillStyle = parseStyle(parts.pill);
      const dayNumStyle = parseStyle(parts.dayNum);
      const weekdayStyle = parseStyle(parts.weekday);
      const dotStyle = parseStyle(parts.dot);

      expect(theme.colors.actionTint).toBe(surface === "dark" ? "#F3F4F6" : "#1F2937");
      expect(theme.colors.todayFlag).toBe(surface === "dark" ? "#F87171" : "#CE4035");
      expect(pillStyle.backgroundColor).toBe(theme.colors.actionTint);
      expect(dayNumStyle.color).toBe(theme.colors.actionTintOnSolid);
      expect(weekdayStyle.color).toBe(theme.colors.actionTint);
      expect(dotStyle.backgroundColor).toBe(theme.colors.actionTint);
      expect(pillStyle.backgroundColor).not.toBe(theme.colors.todayFlag);
      expect(dayNumStyle.color).not.toBe(theme.colors.todayFlag);
      expect(weekdayStyle.color).not.toBe(theme.colors.todayFlag);
      expect(dotStyle.backgroundColor).not.toBe(theme.colors.todayFlag);
      expect(JSON.stringify([pillStyle, dayNumStyle, weekdayStyle, dotStyle])).not.toContain(
        theme.colors.todayFlag,
      );
      expect(dayNumStyle.fontWeight).toBe("700");
      expect(weekdayStyle.fontWeight).toBe("600");

      await screen.unmount();
      activeScreen = null;
    }
  });

  test("today unselected uses high-contrast foreground weight + actionTint presence dot without todayFlag", async () => {
    for (const surface of ["light", "dark"] as const) {
      const todayDate = "2026-12-08";
      const selectedDate = "2026-12-10";
      const theme = buildMobileTheme({ preference: surface, accentPreset: "mono" });
      const screen = await renderStrip({
        surface,
        selectedDate,
        todayDate,
      });

      const todayParts = dayVisualParts(dayButton(screen, todayDate));
      expect(parseStyle(todayParts.pill).backgroundColor).toBe("transparent");
      expect(parseStyle(todayParts.dayNum).color).toBe(theme.colors.foreground);
      expect(parseStyle(todayParts.weekday).color).toBe(theme.colors.foreground);
      expect(parseStyle(todayParts.dayNum).fontWeight).toBe("700");
      expect(parseStyle(todayParts.weekday).fontWeight).toBe("600");
      expect(parseStyle(todayParts.dot).backgroundColor).toBe(theme.colors.actionTint);
      expect(parseStyle(todayParts.dot).opacity).toBe(1);
      expect(parseStyle(todayParts.dayNum).color).not.toBe(theme.colors.todayFlag);
      expect(parseStyle(todayParts.weekday).color).not.toBe(theme.colors.todayFlag);
      expect(parseStyle(todayParts.dot).backgroundColor).not.toBe(theme.colors.todayFlag);

      await screen.unmount();
      activeScreen = null;

      // A populated but unselected non-today day keeps the muted presence dot.
      const populatedIso = "2026-12-11";
      const screenWithDot = await renderStrip({
        surface,
        selectedDate,
        todayDate,
        populatedDates: [populatedIso],
      });
      const otherDotStyle = parseStyle(dayVisualParts(dayButton(screenWithDot, populatedIso)).dot);
      expect(otherDotStyle.backgroundColor).toBe(theme.colors.mutedForeground);
      expect(otherDotStyle.opacity).toBe(0.45);

      await screenWithDot.unmount();
      activeScreen = null;
    }
  });

  test("selecting a day still dispatches onSelectDate from the pressable date button", async () => {
    const selected: string[] = [];
    const screen = await renderStrip({
      surface: "dark",
      selectedDate: "2026-12-08",
      todayDate: "2026-12-08",
      onSelectDate: (isoDate) => {
        selected.push(isoDate);
      },
    });
    await screen.press(dayButton(screen, "2026-12-09"));
    expect(selected).toEqual(["2026-12-09"]);
  });

  test("retains todayFlag exclusively for overdue/today task urgency badge semantics", () => {
    const base = {
      todayDate: "2026-12-08",
      isChecked: false,
      locale: "en-US",
      labels: { today: "Today", yesterday: "Yesterday", tomorrow: "Tomorrow" },
    };
    expect(
      resolveDailyTaskDateBadge({ ...base, dueDate: "2026-12-07" }),
    ).toEqual({ text: "Yesterday", tone: "todayFlag" });
    expect(
      resolveDailyTaskDateBadge({ ...base, dueDate: "2026-12-08" }),
    ).toEqual({ text: "Today", tone: "todayFlag" });
    expect(
      resolveDailyTaskDateBadge({ ...base, dueDate: "2026-12-09" }),
    ).toEqual({ text: "Tomorrow", tone: "muted" });
    expect(buildMobileTheme({ preference: "light" }).colors.todayFlag).toBe("#CE4035");
    expect(buildMobileTheme({ preference: "dark" }).colors.todayFlag).toBe("#F87171");
  });
});
