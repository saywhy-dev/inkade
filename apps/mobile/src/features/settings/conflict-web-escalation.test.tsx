import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

const WEB_URL = "https://inkade.test/docs/doc_conflict_1";

let ConflictWebEscalation: typeof import("./ConflictWebEscalation.tsx").ConflictWebEscalation;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({ ConflictWebEscalation } = await import("./ConflictWebEscalation.tsx"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("ConflictWebEscalation honest cross-surface guidance", () => {
  test("outline conflicts promise no local copy and route the user to the Web main canvas", async () => {
    const opened: string[] = [];
    activeScreen = await renderMobileScreen(
      <ConflictWebEscalation
        isOutline
        webUrl={WEB_URL}
        onOpenInWeb={(url) => opened.push(url)}
      />,
    );

    const callout = activeScreen.getByTestId("conflict-guidance-outline");
    expect(callout.textContent).toContain("Outline conflicts can't be copied here");
    expect(callout.textContent).toContain("Web main canvas");
    expect(callout.textContent).not.toContain("saved copy");

    await activeScreen.press(activeScreen.getByTestId("conflict-open-in-web-btn"));
    expect(opened).toEqual([WEB_URL]);
  });

  test("article conflicts point line-level merge and save-as-copy at the Web canvas", async () => {
    const opened: string[] = [];
    activeScreen = await renderMobileScreen(
      <ConflictWebEscalation
        isOutline={false}
        webUrl={WEB_URL}
        onOpenInWeb={(url) => opened.push(url)}
      />,
    );

    expect(activeScreen.queryByTestId("conflict-guidance-outline")).toBeNull();
    const callout = activeScreen.getByTestId("conflict-guidance-article");
    expect(callout.textContent).toContain("saved copy");
    expect(callout.textContent).toContain("offline draft stays intact");

    await activeScreen.press(activeScreen.getByTestId("conflict-open-in-web-btn"));
    expect(opened).toEqual([WEB_URL]);
  });

  test("renders nothing when no Web origin is reachable instead of a dead link", async () => {
    activeScreen = await renderMobileScreen(
      <ConflictWebEscalation isOutline={false} webUrl={null} onOpenInWeb={() => undefined} />,
    );

    expect(activeScreen.queryByTestId("conflict-guidance-outline")).toBeNull();
    expect(activeScreen.queryByTestId("conflict-guidance-article")).toBeNull();
    expect(activeScreen.queryByTestId("conflict-open-in-web-btn")).toBeNull();
  });
});
