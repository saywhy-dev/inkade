import { describe, expect, it } from "bun:test";
import {
  asSpaceId,
  deriveQuietGovernanceSummary,
  quietModeToScopePatch,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AutonomyDial } from "./AutonomyDial.tsx";

describe("AutonomyDial", () => {
  it("renders 3 Quiet Autonomy execution stops, safety locks, and batch rollback guarantee", () => {
    initInkadeI18n("en-US");

    const sandboxScope = {
      ...quietModeToScopePatch("sandbox_only"),
      spaceIds: "*" as const,
      includeDescendants: true,
    };
    const sandboxSummary = deriveQuietGovernanceSummary(sandboxScope);

    const html = renderToStaticMarkup(
      React.createElement(
        InkadeI18nProvider,
        null,
        React.createElement(AutonomyDial, {
          value: "sandbox_only",
          summary: sandboxSummary,
        }),
      ),
    );

    expect(html).toContain('data-slot="autonomy-dial"');
    expect(html).toContain('data-mode="sandbox_only"');
    expect(html).toContain('data-autonomy-stop="autonomous"');
    expect(html).toContain('data-autonomy-stop="sandbox_only"');
    expect(html).toContain('data-autonomy-stop="read_only"');
    expect(html).toContain('data-slot="autonomy-dial-auto-matrix"');
    expect(html).toContain('data-slot="autonomy-dial-safety-locks"');
    expect(html).toContain('data-slot="autonomy-dial-server-lock"');
    expect(html).toContain("Autonomous (Quiet)");
    expect(html).toContain("Sandbox Only (Append)");
    expect(html).toContain("Read Only");
    expect(html).toContain("Batch Rollback Guarantee: Always Reversible");
    expect(html).toContain("Hard Delete: Server-locked (non-overridable)");
  });

  it("maps autonomous/sandbox_only/read_only modes without pre-write approval blockers", () => {
    initInkadeI18n("en-US");

    const readOnlyScope = {
      ...quietModeToScopePatch("read_only"),
      spaceIds: [asSpaceId("spc_1")],
      includeDescendants: true,
    };
    const readOnlySummary = deriveQuietGovernanceSummary(readOnlyScope);
    expect(readOnlySummary.mode).toBe("read_only");
    expect(readOnlySummary.allowedActions).toEqual(["read"]);
    expect(readOnlySummary.blockedActions).toContain("hard_delete");

    const html = renderToStaticMarkup(
      React.createElement(
        InkadeI18nProvider,
        null,
        React.createElement(AutonomyDial, {
          value: "read_only",
          summary: readOnlySummary,
          readOnly: true,
        }),
      ),
    );

    expect(html).toContain('data-mode="read_only"');
    expect(html).toContain("disabled");
  });
});
