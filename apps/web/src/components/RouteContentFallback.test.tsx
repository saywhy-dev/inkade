import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { RouteContentFallback } from "./RouteContentFallback.tsx";

describe("RouteContentFallback", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders an accessible busy skeleton placeholder", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(<RouteContentFallback />, {
      container: harness.container,
    });
    try {
      const status = harness.container.querySelector('[role="status"]');
      expect(status?.getAttribute("aria-busy")).toBe("true");
      expect(status?.getAttribute("aria-label")).toContain("Loading");
      expect(status?.querySelectorAll(".animate-pulse, [data-slot]")).not.toHaveLength(0);
    } finally {
      await handle.unmount();
    }
  });
});
