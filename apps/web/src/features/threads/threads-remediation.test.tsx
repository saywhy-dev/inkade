import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
} from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestBinding, makeTestSpace } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { ThreadsView } from "./ThreadsView.tsx";

describe("Threads as secondary AI activity ledger (clean more menu & empty-state CTAs)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("frames Threads as an activity ledger without Briefings and keeps clean More Actions / empty CTAs", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              principalId: "usr_1",
              principalKind: "user",
              workspaceRole: "editor",
              workspaceId: asWorkspaceId("ws_default"),
              scope: { permission: "write", spaceIds: "*" },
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
      expect(header?.textContent).toContain("AI Activity & Batch Ledger");
      expect(header?.textContent).toContain("Day-to-day approvals belong in Inbox");
      expect(header?.querySelector('[data-testid="threads-briefings-btn"]')).toBeNull();

      // Empty state renders direct actionable CTAs without dead-end copy
      expect(harness.container.textContent).toContain("Start from Today's Daily");
      expect(harness.container.textContent).toContain("Connect AI tools");

      // More Actions menu offers Refresh + Connect AI settings only
      const moreBtn = header?.querySelector<HTMLButtonElement>('button[aria-label="More actions"]');
      expect(moreBtn).not.toBeNull();
      act(() => moreBtn!.click());
      await waitForCondition(
        () => Boolean(document.body.textContent?.includes("Connect AI settings")),
        { label: "more menu includes enriched actions" },
      );
      expect(document.body.textContent).not.toContain("Briefings");
      expect(document.body.textContent).toContain("Refresh");
      expect(document.body.textContent).toContain("Connect AI settings");
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("highlights delegate_race conflicts and invokes one-click cancel delegation", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const canceledIds: string[] = [];
    const taskId = asTaskId("tsk_race_99");
    const bindings: readonly AdeThreadBinding[] = [
      makeTestBinding({
        id: asThreadBindingId("bnd_race_1"),
        target: { entityType: "task", entityId: taskId },
        targetTitle: "Migrate Sync Engine",
        adeKind: "bb",
        status: "running",
        title: "BB Runner",
        createdAt: "2026-12-10T10:00:00.000Z",
      }),
      makeTestBinding({
        id: asThreadBindingId("bnd_race_2"),
        target: { entityType: "task", entityId: taskId },
        targetTitle: "Migrate Sync Engine",
        adeKind: "codex",
        status: "running",
        title: "Codex Runner",
        createdAt: "2026-12-10T10:05:00.000Z",
      }),
    ];

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              principalId: "usr_1",
              workspaceId: asWorkspaceId("ws_default"),
              scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    client.spaces.list = () => Promise.resolve([makeTestSpace({ id: asSpaceId("spc_res"), name: "Research" })]);
    client.documents.list = () => Promise.resolve([]);
    client.tasks.list = () => Promise.resolve([]);
    client.projects.list = () => Promise.resolve([]);
    client.threadBindings.list = () => Promise.resolve(bindings);
    client.threadBindings.cancel = (id) => {
      canceledIds.push(id);
      return Promise.resolve({ ...bindings[1]!, id, status: "canceled", cancelRequestedAt: "2026-12-10T10:06:00.000Z" });
    };

    const queryClient = createTestQueryClient();
    const handle = await renderWithApp(<ThreadsView urlState={{ mode: "conflicts" }} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const conflictSection = await waitForCondition(
        () => harness!.container.querySelector('[data-testid="threads-conflict-section"]'),
        { label: "delegate_race conflict section" },
      );
      expect(conflictSection.getAttribute("data-conflict-scope")).toBe("delegate_race");
      expect(conflictSection.textContent).toContain("Task delegation race");
      expect(conflictSection.textContent).toContain("Migrate Sync Engine");

      const cancelBtn = await waitForCondition(
        () =>
          conflictSection.querySelector<HTMLButtonElement>(
            '[data-testid="conflict-cancel-delegation-btn"]',
          ),
        { label: "cancel delegation button enabled after whoami resolves" },
      );
      act(() => {
        cancelBtn.click();
      });

      await waitForCondition(() => (canceledIds.length > 0 ? true : null), {
        label: "cancel delegation mutation invoked",
      });
      expect(canceledIds).toEqual(["bnd_race_2"]);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
