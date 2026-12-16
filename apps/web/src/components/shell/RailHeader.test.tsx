import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { RailHeader } from "./RailHeader.tsx";

describe("RailHeader", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders title, trailing content and invokes close with drawer vs rail icon", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let closed = 0;
    const handle = await renderWithApp(
      <div>
        <RailHeader
          closeAriaLabel="Close drawer"
          isDrawer
          onClose={() => { closed += 1; }}
          title="Inspector"
          trailing={<span data-trailing="yes">live</span>}
        />
        <RailHeader bordered={false} closeAriaLabel="Close rail" title="Focus" />
      </div>,
      { container: harness.container },
    );
    try {
      expect(harness.container.textContent).toContain("Inspector");
      expect(harness.container.querySelector("[data-trailing='yes']")).not.toBeNull();
      const close = harness.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Close drawer"]',
      );
      expect(close?.getAttribute("data-touch-expand")).toBe("true");
      act(() => {
        close?.click();
      });
      expect(closed).toBe(1);
      expect(harness.container.querySelector('[data-slot="rail-header"]')).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });
});
