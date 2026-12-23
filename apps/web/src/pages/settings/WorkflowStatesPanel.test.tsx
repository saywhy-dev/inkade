import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asWorkflowStateId, asWorkspaceId, type WorkflowStateRecord } from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { WorkflowStatesPanel } from "./WorkflowStatesPanel.tsx";

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeState(
  id: string,
  name: string,
  category: WorkflowStateRecord["category"],
  position: number,
  isDefault = false,
): WorkflowStateRecord {
  return {
    id: asWorkflowStateId(id),
    workspaceId: asWorkspaceId("ws_default"),
    scopeType: "workspace",
    scopeId: null,
    name,
    category,
    color: "indigo",
    position,
    isDefault,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
  };
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error("expected clickable element");
  act(() => {
    (el as HTMLElement).click();
  });
}

describe("WorkflowStatesPanel V2 two-step safe delete & CRUD", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    harness?.cleanup();
    harness = null;
  });

  it("requires selecting fallbackStateId in two-step delete before invoking deleteState", async () => {
    const states: WorkflowStateRecord[] = [
      makeState("wfs_todo", "Todo", "unstarted", 0, true),
      makeState("wfs_doing", "In Progress", "started", 10),
      makeState("wfs_done", "Done", "completed", 20),
    ];
    const deleteCalls: Array<{ readonly url: string; readonly body: unknown }> = [];
    const taskPreflightUrls: string[] = [];

    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonRes({
            principalKind: "user",
            userId: "usr_owner",
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/api/v1/tasks") && method === "GET") {
        taskPreflightUrls.push(url);
        return Promise.resolve(jsonRes({ tasks: [], total: 247, hasMore: true, nextCursor: null }));
      }
      if (url.includes("/api/v1/workflow-states/wfs_doing") && method === "DELETE") {
        deleteCalls.push({
          url,
          body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
        });
        return Promise.resolve(jsonRes({ deleted: true, migratedTaskCount: 2 }));
      }
      if (url.includes("/api/v1/workflow-states") && method === "GET") {
        return Promise.resolve(jsonRes({ states }));
      }
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonRes({ spaces: [] }));
      if (url.includes("/api/v1/projects")) return Promise.resolve(jsonRes({ projects: [] }));
      return Promise.resolve(jsonRes({ ok: true }));
    });

    mounted = await renderWithApp(<WorkflowStatesPanel />, {
      container: harness!.container,
      client,
    });

    const menuTrigger = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="workflow-state-menu-wfs_doing"]'),
      { label: "workflow state row menu" },
    );
    click(menuTrigger);

    const deleteMenuItem = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="workflow-state-delete-wfs_doing"]'),
      { label: "workflow state delete menu item" },
    );
    click(deleteMenuItem);

    // Step 1: Dialog opens with confirm disabled until a fallback state is selected; no DELETE request fired.
    const dialog = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="workflow-state-delete-dialog"]'),
      { label: "two-step delete dialog" },
    );
    expect(deleteCalls).toHaveLength(0);
    expect(dialog.textContent).toContain("In Progress");
    await waitForCondition(() => taskPreflightUrls.length === 1, { label: "task preflight request" });
    const parsedPreflight = new URL(taskPreflightUrls[0]!, "https://inkade.test");
    expect(parsedPreflight.searchParams.get("statusId")).toBe("wfs_doing");
    expect(parsedPreflight.searchParams.get("includeCompleted")).toBe("true");
    expect(parsedPreflight.searchParams.get("includeTrashed")).toBe("true");
    expect(parsedPreflight.searchParams.get("limit")).toBe("1");
    await waitForCondition(
      () => dialog.querySelector('[data-testid="workflow-state-preflight-callout"]')?.textContent?.includes("247") ?? false,
      { label: "preflight count 247" },
    );
    const confirmBeforeSelect = dialog.querySelector<HTMLButtonElement>('[data-testid="workflow-state-delete-confirm"]');
    expect(confirmBeforeSelect?.disabled).toBe(true);

    // Pick a specific fallback state ("Done" / wfs_done).
    const fallbackSelect = dialog.querySelector('[data-testid="workflow-fallback-select"]');
    click(fallbackSelect);
    const doneOption = await waitForCondition(
      () =>
        Array.from(harness!.document.body.querySelectorAll<HTMLElement>('[role="option"]')).find(
          (opt) => opt.textContent?.includes("Done"),
        ),
      { label: "Done fallback option" },
    );
    click(doneOption);
    await waitForCondition(
      () => {
        const text = dialog.querySelector('[data-testid="workflow-state-migration-preview"]')?.textContent ?? "";
        return text.includes("247") && text.includes("In Progress") && text.includes("Done");
      },
      { label: "migration preview with authoritative total" },
    );

    // Step 2: Confirm deletion activates and sends { fallbackStateId }.
    const confirmBtn = await waitForCondition(
      () => {
        const btn = dialog.querySelector<HTMLButtonElement>('[data-testid="workflow-state-delete-confirm"]');
        return btn && !btn.disabled ? btn : null;
      },
      { label: "enabled delete confirm button" },
    );
    click(confirmBtn);

    await waitForCondition(() => deleteCalls.length === 1, { label: "deleteState request" });
    expect(deleteCalls[0]?.body).toEqual({ fallbackStateId: "wfs_done" });
  });

  it("blocks deletion when no fallback state exists", async () => {
    const states: WorkflowStateRecord[] = [makeState("wfs_only", "Only State", "unstarted", 0, true)];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonRes({
            principalKind: "user",
            userId: "usr_owner",
            workspaceId: "ws_default",
            workspaceRole: "owner",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false, allowGovernanceMutation: true },
          }),
        );
      }
      if (url.includes("/api/v1/workflow-states")) return Promise.resolve(jsonRes({ states }));
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonRes({ spaces: [] }));
      if (url.includes("/api/v1/projects")) return Promise.resolve(jsonRes({ projects: [] }));
      return Promise.resolve(jsonRes({ ok: true }));
    });

    mounted = await renderWithApp(<WorkflowStatesPanel />, {
      container: harness!.container,
      client,
    });

    const menuTrigger = await waitForCondition(
      () => harness!.container.querySelector('[data-testid="workflow-state-menu-wfs_only"]'),
      { label: "single state menu" },
    );
    click(menuTrigger);
    const deleteItem = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="workflow-state-delete-wfs_only"]'),
      { label: "single state delete menu item" },
    );
    click(deleteItem);

    const dialog = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="workflow-state-delete-dialog"]'),
      { label: "blocked delete dialog" },
    );
    expect(dialog.textContent).toContain("At least one other workflow state is required");
    const confirmBtn = dialog.querySelector<HTMLButtonElement>('[data-testid="workflow-state-delete-confirm"]');
    expect(confirmBtn?.disabled).toBe(true);
  });
});
