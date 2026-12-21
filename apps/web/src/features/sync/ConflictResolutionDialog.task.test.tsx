import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asTaskId } from "@inkade/core";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { ConflictResolutionDialog } from "./ConflictResolutionDialog.tsx";

const SPACE_ID = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");

async function flushUi(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe("ConflictResolutionDialog non-document object.patch & lifecycle conflicts", () => {
  let dom: WebDomHarness;
  let mounted: RenderedAppHandle | null = null;

  beforeAll(() => {
    dom = installWebDomHarness({ locale: "en-US" });
  });

  afterAll(() => {
    dom.cleanup();
  });

  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it("renders task object.patch field comparison with manual merge and save-as-duplicate disabled", async () => {
    const taskId = asTaskId("tsk_01ARZ3NDEKTSV4RRFFQ69G5FA1");
    const taskPatchConflict: OutboxMutationRecord = {
      mutationId: "mut_task_patch_ui_1",
      clientId: "cli_test_01",
      clientSeq: 1,
      partitionKey: `task:${taskId}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "task",
        entityId: taskId,
        expectedVersion: 1,
        patch: { priority: "p3", title: "Offline Task Title" },
      },
      status: "conflict",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      conflictDetail: {
        entityId: asDocumentId(taskId),
        baseVersion: 1,
        serverVersion: 3,
        reason: "metadata_version_conflict",
        serverContentMarkdown: "",
        localContentMarkdown: "",
        detectedAt: WEB_TEST_ISO,
        serverEntity: {
          id: taskId,
          spaceId: SPACE_ID,
          priority: "p1",
          title: "Server Task Title",
          version: 3,
        },
      },
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorCode: null,
      lastErrorMessage: null,
    };

    mounted = await renderWithApp(
      <ConflictResolutionDialog
        conflicts={[taskPatchConflict]}
        onAcceptServer={() => {}}
        onDuplicateAsNew={() => {}}
        onKeepLocal={() => {}}
        onManualMerge={() => {}}
        onOpenChange={() => {}}
        open={true}
      />,
    );
    await flushUi();

    const dialog = document.body.querySelector<HTMLElement>('[data-testid="conflict-resolution-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.querySelector('[data-testid="conflict-duplicate-hint"]')).toBeNull();
    const grid = dialog!.querySelector<HTMLElement>('[data-testid="conflict-comparison-grid"]');
    expect(grid!.textContent).toContain("priority: p3");
    expect(grid!.textContent).toContain("priority: p1");
    expect(grid!.textContent).toContain("Offline Task Title");
    expect(grid!.textContent).toContain("Server Task Title");

    const labels = Array.from(dialog!.querySelectorAll("button")).map((b) => b.textContent ?? "");
    expect(labels.some((l) => l.includes("Manual merge"))).toBe(false);
    expect(labels.some((l) => l.includes("Save as duplicate"))).toBe(false);
    expect(labels.some((l) => l.includes("Keep local"))).toBe(true);
    expect(labels.some((l) => l.includes("Accept server"))).toBe(true);
  });
});
