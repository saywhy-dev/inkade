import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asSpaceId,
  deriveQuietGovernanceSummary,
  quietModeToScopePatch,
  type ExecutionMode,
} from "@inkade/core";
import React, { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { AutonomyDial } from "./AutonomyDial.tsx";

describe("AutonomyDial", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("renders 3 Quiet Autonomy execution stops, safety locks, and invokes onChange on DOM click", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const sandboxScope = {
      ...quietModeToScopePatch("sandbox_only"),
      spaceIds: "*" as const,
      includeDescendants: true,
    };
    const sandboxSummary = deriveQuietGovernanceSummary(sandboxScope);
    const changes: ExecutionMode[] = [];

    const handle = await renderWithApp(
      React.createElement(AutonomyDial, {
        value: "sandbox_only",
        summary: sandboxSummary,
        onChange: (mode: ExecutionMode) => {
          changes.push(mode);
        },
      }),
      { container: harness.container },
    );

    try {
      const container = harness.container;
      const dial = container.querySelector('[data-slot="autonomy-dial"]');
      expect(dial?.getAttribute("data-mode")).toBe("sandbox_only");
      expect(dial?.innerHTML).not.toContain("emerald-");
      expect(container.querySelector('[data-slot="autonomy-dial-auto-matrix"]')).not.toBeNull();
      expect(container.querySelector('[data-slot="autonomy-dial-safety-locks"]')).not.toBeNull();
      expect(container.querySelector('[data-slot="autonomy-dial-server-lock"]')).not.toBeNull();
      expect(container.textContent).toContain("Autonomous (Quiet)");
      expect(container.textContent).toContain("Sandbox Only (Append)");
      expect(container.textContent).toContain("Read Only");
      expect(container.textContent).toContain("Batch Rollback Guarantee: Always Reversible");
      expect(container.textContent).toContain("Hard Delete: Server-locked (non-overridable)");

      const autoStop = container.querySelector<HTMLButtonElement>('[data-autonomy-stop="autonomous"]');
      const sandboxStop = container.querySelector<HTMLButtonElement>('[data-autonomy-stop="sandbox_only"]');
      const readOnlyStop = container.querySelector<HTMLButtonElement>('[data-autonomy-stop="read_only"]');
      expect(autoStop).not.toBeNull();
      expect(sandboxStop?.getAttribute("aria-checked")).toBe("true");
      expect(readOnlyStop).not.toBeNull();

      act(() => {
        autoStop!.click();
      });
      act(() => {
        readOnlyStop!.click();
      });
      expect(changes).toEqual(["autonomous", "read_only"]);
    } finally {
      await handle.unmount();
    }
  });

  it("disables mode stop buttons and ignores clicks when readOnly is true", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const readOnlyScope = {
      ...quietModeToScopePatch("read_only"),
      spaceIds: [asSpaceId("spc_1")],
      includeDescendants: true,
    };
    const readOnlySummary = deriveQuietGovernanceSummary(readOnlyScope);
    expect(readOnlySummary.mode).toBe("read_only");
    expect(readOnlySummary.allowedActions).toEqual(["read"]);
    expect(readOnlySummary.blockedActions).toContain("hard_delete");

    const changes: ExecutionMode[] = [];
    const handle = await renderWithApp(
      React.createElement(AutonomyDial, {
        value: "read_only",
        summary: readOnlySummary,
        readOnly: true,
        onChange: (mode: ExecutionMode) => {
          changes.push(mode);
        },
      }),
      { container: harness.container },
    );

    try {
      const container = harness.container;
      expect(
        container.querySelector('[data-slot="autonomy-dial"]')?.getAttribute("data-mode"),
      ).toBe("read_only");
      const autoStop = container.querySelector<HTMLButtonElement>('[data-autonomy-stop="autonomous"]');
      expect(autoStop?.disabled).toBe(true);
      act(() => {
        autoStop!.click();
      });
      expect(changes).toEqual([]);
    } finally {
      await handle.unmount();
    }
  });
});
