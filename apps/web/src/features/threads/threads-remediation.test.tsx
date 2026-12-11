import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, asWorkspaceId } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { ThreadsView } from "./ThreadsView.tsx";

describe("Threads D8 remediation (standalone Briefings CTA, enriched more menu & empty-state CTAs)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("exposes Briefings directly in Threads header alongside enriched More Actions menu and clean empty CTAs", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              principalId: "usr_1",
              workspaceId: asWorkspaceId("ws_default"),
              scope: { permission: "write", spaceIds: null },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    client.spaces.list = () => Promise.resolve([makeTestSpace({ id: asSpaceId("spc_res"), name: "Research" })]);
    client.documents.list = () => Promise.resolve([]);
    client.threadBindings.list = () => Promise.resolve([]);

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<ThreadsView />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(
        () => Boolean(harness!.container.textContent?.includes("Start from Today's Daily")),
        { label: "threads zero-bindings empty CTAs rendered" },
      );

      const header = harness.container.querySelector('[data-testid="threads-header"]');
      expect(header?.querySelector('[data-testid="threads-briefings-btn"]')?.textContent).toContain("Briefings");

      // Empty state renders direct actionable CTAs without dead-end copy
      expect(harness.container.textContent).toContain("Start from Today's Daily");
      expect(harness.container.textContent).toContain("Connect AI tools");

      // More Actions menu preserves Briefings AND offers Refresh + Connect AI settings
      const moreBtn = header?.querySelector<HTMLButtonElement>('button[aria-label="More actions"]');
      expect(moreBtn).not.toBeNull();
      act(() => moreBtn!.click());
      await waitForCondition(
        () => Boolean(document.body.textContent?.includes("Connect AI settings")),
        { label: "more menu includes enriched actions" },
      );
      expect(document.body.textContent).toContain("Briefings");
      expect(document.body.textContent).toContain("Refresh");
      expect(document.body.textContent).toContain("Connect AI settings");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
