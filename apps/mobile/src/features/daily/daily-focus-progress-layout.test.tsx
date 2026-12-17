import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { todayLocalDateString } from "@inkade/core";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let DailyFocusTasksCard: typeof import("./DailyFocusTasksCard.tsx").DailyFocusTasksCard;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  DailyFocusTasksCard = (await import("./DailyFocusTasksCard.tsx")).DailyFocusTasksCard;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("DailyFocusTasksCard focus progress layout", () => {
  test("progress ring capsule sits inside an auto-widening header icon well", async () => {
    const today = todayLocalDateString();
    const screen = await renderMobileScreen(
      <DailyFocusTasksCard selectedDate={today} todayDate={today} onOpenTasks={() => undefined} />,
    );
    activeScreen = screen;

    const ring = await screen.waitFor(() => screen.queryByTestId("daily-focus-progress-ring"));
    const ringStyle = JSON.parse(ring.getAttribute("data-style") ?? "{}") as Record<
      string,
      unknown
    >;
    expect(ringStyle.flexDirection).toBe("row");
    expect(ringStyle.alignItems).toBe("center");
    expect(ringStyle.gap).toBe(5);
    expect(ringStyle.flexShrink).toBe(0);

    const iconWell = ring.parentElement;
    expect(iconWell).toBeTruthy();
    const wellStyle = JSON.parse(iconWell?.getAttribute("data-style") ?? "{}") as Record<
      string,
      unknown
    >;
    expect(wellStyle.minWidth).toBe(20);
    expect(wellStyle.minHeight).toBe(20);
    expect(wellStyle.borderWidth).toBeUndefined();
    expect(wellStyle.flexShrink).toBe(0);
    expect(wellStyle.width).toBeUndefined();
  });
});
