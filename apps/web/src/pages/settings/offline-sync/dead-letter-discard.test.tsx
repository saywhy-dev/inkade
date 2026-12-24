import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import {
  SyncEngineOperationError,
  type BlockedMutationDetail,
  type DeadLetterExportPayload,
  type DeadLetterRecord,
  type DiscardBlockedMutationOptions,
  type DiscardDeadLetterOptions,
  type DiscardMutationPreview,
} from "@inkade/sync-engine";
import { act } from "react";
import type { OfflineSyncControlProps } from "../../../features/sync/index.ts";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { createTestInkadeClient, WEB_TEST_ISO } from "../../../test-utils/factories.ts";
import { renderWithApp } from "../../../test-utils/render-with-app.tsx";
import { SyncBlockedMutationsCard } from "./SyncBlockedMutationsCard.tsx";
import { SyncDeadLettersCard } from "./SyncDiagnosticsAndDeadLetters.tsx";
import { OfflineSyncSections } from "../OfflineSyncSettings.tsx";

const DOC_A = asDocumentId("doc_dl_web_a");
const DOC_B = asDocumentId("doc_dl_web_b");

const DEAD_LETTER: DeadLetterRecord = {
  mutationId: "dl_web_1",
  clientId: "cli_web",
  clientSeq: 1,
  partitionKey: `doc:${DOC_A}`,
  dependsOn: [],
  op: {
    op: "object.patch",
    entityType: "document",
    entityId: DOC_A,
    patch: { title: "Web DL" },
  },
  errorCode: "VALIDATION_ERROR",
  errorMessage: "Rejected",
  failedAt: WEB_TEST_ISO,
  retryable: false,
};

function makePreview(overrides: Partial<DiscardMutationPreview> = {}): DiscardMutationPreview {
  return {
    kind: "dead_letter",
    targetMutationId: "dl_web_1",
    groupId: null,
    isAtomicGroup: false,
    hasDependents: false,
    affectedMutationIds: ["dl_web_1"],
    totalCount: 1,
    sameGroupCount: 0,
    transitiveDependentCount: 0,
    entitySummaries: [
      {
        mutationId: "dl_web_1",
        entityType: "document",
        entityId: DOC_A,
        op: "object.patch",
        relation: "target",
        status: "dead_letter",
        groupId: null,
      },
    ],
    allowedDependentActions: ["drop"],
    ...overrides,
  };
}

async function waitForDom(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start >= timeoutMs) throw new Error("Timed out waiting for DOM condition");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
}

async function clickEl(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

let harness: WebDomHarness | null = null;
afterEach(() => {
  harness?.cleanup();
  harness = null;
});

function createMockClient() {
  return createTestInkadeClient((input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/api/v1/workspace/storage-buckets")) {
      return Promise.resolve(
        new Response(JSON.stringify({ buckets: [], quotaLimitBytes: 0, totalUsedBytes: 0 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

describe("Web SyncDeadLettersCard discard preview & confirmation", () => {
  test("isolated dead letter previews and confirms with expectedAffectedIds", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const calls: Array<{ id: string; options?: DiscardDeadLetterOptions | undefined }> = [];
    const syncProps: OfflineSyncControlProps = {
      deadLetters: [DEAD_LETTER],
      onPreviewDiscardDeadLetter: () => Promise.resolve(makePreview()),
      onDiscardDeadLetter: (id, options) => {
        calls.push({ id, options });
      },
    };
    const app = await renderWithApp(
      <SyncDeadLettersCard deadLetters={[DEAD_LETTER]} syncProps={syncProps} />,
      { client: createMockClient(), container: harness.container },
    );
    try {
      const discardBtn = Array.from(harness.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Discard"),
      );
      expect(discardBtn).toBeDefined();
      await clickEl(discardBtn!);
      await waitForDom(() =>
        Boolean(harness!.document.querySelector('[data-testid="sync-dead-letter-discard-confirm"]')),
      );
      const dialog = harness.document.querySelector('[data-testid="sync-dead-letter-discard-confirm"]')!;
      const confirmBtn = Array.from(dialog.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Discard"),
      );
      expect(confirmBtn).toBeDefined();
      await clickEl(confirmBtn!);
      await waitForDom(() => calls.length === 1);
      expect(calls[0]).toEqual({
        id: "dl_web_1",
        options: { dependentAction: "drop", expectedAffectedIds: ["dl_web_1"] },
      });
    } finally {
      await app.unmount();
    }
  });

  test("atomic group shows exact counts, allows drop only, and refreshes preview on DISCARD_PREVIEW_STALE", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const initialPreview = makePreview({
      groupId: "grp_atom",
      isAtomicGroup: true,
      hasDependents: true,
      affectedMutationIds: ["dl_web_1", "m_sib_1"],
      totalCount: 2,
      sameGroupCount: 1,
      transitiveDependentCount: 0,
      allowedDependentActions: ["drop"],
    });
    const staleUpdatedPreview = makePreview({
      groupId: "grp_atom",
      isAtomicGroup: true,
      hasDependents: true,
      affectedMutationIds: ["dl_web_1", "m_sib_1", "m_trans_2"],
      totalCount: 3,
      sameGroupCount: 1,
      transitiveDependentCount: 1,
      allowedDependentActions: ["drop"],
    });
    const calls: Array<{ id: string; options?: DiscardDeadLetterOptions | undefined }> = [];
    let attempt = 0;

    const syncProps: OfflineSyncControlProps = {
      deadLetters: [DEAD_LETTER],
      onPreviewDiscardDeadLetter: () => Promise.resolve(initialPreview),
      onDiscardDeadLetter: (id, options) => {
        attempt += 1;
        calls.push({ id, options });
        if (attempt === 1) {
          return Promise.reject(
            new SyncEngineOperationError("DISCARD_PREVIEW_STALE", "Preview changed", {
              latestPreview: staleUpdatedPreview,
            }),
          );
        }
        return Promise.resolve();
      },
    };
    const app = await renderWithApp(
      <SyncDeadLettersCard deadLetters={[DEAD_LETTER]} syncProps={syncProps} />,
      { client: createMockClient(), container: harness.container },
    );
    try {
      const discardBtn = Array.from(harness.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Discard"),
      );
      await clickEl(discardBtn!);
      await waitForDom(() =>
        Boolean(harness!.document.querySelector('[data-testid="sync-dead-letter-discard-confirm"]')),
      );
      const dialog = harness.document.querySelector('[data-testid="sync-dead-letter-discard-confirm"]')!;
      expect(dialog.textContent).toContain("2");
      expect(dialog.textContent).toContain("atomic group");
      expect(dialog.querySelector('[data-testid="dead-letter-action-keep-detached"]')).toBeNull();

      const confirmBtn = () =>
        dialog.querySelector<HTMLButtonElement>('[data-testid="discard-confirm-submit-btn"]');
      await clickEl(confirmBtn()!);
      await waitForDom(() => dialog.textContent?.includes("changed before confirmation") ?? false);
      expect(dialog.textContent).toContain("3");
      expect(calls).toHaveLength(1);

      // User explicitly confirms again with updated affected IDs
      await clickEl(confirmBtn()!);
      await waitForDom(() => calls.length === 2);
      expect(calls[1]).toEqual({
        id: "dl_web_1",
        options: {
          dependentAction: "drop",
          expectedAffectedIds: ["dl_web_1", "m_sib_1", "m_trans_2"],
        },
      });
    } finally {
      await app.unmount();
    }
  });

  test("non-atomic dependent allows selecting keep_detached and passes exact preview IDs", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const preview = makePreview({
      isAtomicGroup: false,
      hasDependents: true,
      affectedMutationIds: ["dl_web_1", "m_child_1"],
      totalCount: 2,
      sameGroupCount: 0,
      transitiveDependentCount: 1,
      allowedDependentActions: ["drop", "keep_detached"],
      entitySummaries: [
        {
          mutationId: "dl_web_1",
          entityType: "document",
          entityId: DOC_A,
          op: "object.patch",
          relation: "target",
          status: "dead_letter",
          groupId: null,
        },
        {
          mutationId: "m_child_1",
          entityType: "document",
          entityId: DOC_B,
          op: "object.patch",
          relation: "transitive_dependent",
          status: "blocked_by_dependency",
          groupId: null,
        },
      ],
    });
    const calls: Array<{ id: string; options?: DiscardDeadLetterOptions | undefined }> = [];
    const syncProps: OfflineSyncControlProps = {
      deadLetters: [DEAD_LETTER],
      onPreviewDiscardDeadLetter: () => Promise.resolve(preview),
      onDiscardDeadLetter: (id, options) => {
        calls.push({ id, options });
      },
    };
    const app = await renderWithApp(
      <SyncDeadLettersCard deadLetters={[DEAD_LETTER]} syncProps={syncProps} />,
      { client: createMockClient(), container: harness.container },
    );
    try {
      const discardBtn = Array.from(harness.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Discard"),
      );
      await clickEl(discardBtn!);
      await waitForDom(() =>
        Boolean(harness!.document.querySelector('[data-testid="sync-dead-letter-discard-confirm"]')),
      );
      const dialog = harness.document.querySelector('[data-testid="sync-dead-letter-discard-confirm"]')!;
      const detachBtn = dialog.querySelector<HTMLButtonElement>(
        '[data-testid="dead-letter-action-keep-detached"]',
      );
      expect(detachBtn).not.toBeNull();
      await clickEl(detachBtn!);
      const confirmBtn = Array.from(dialog.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("detach"),
      );
      expect(confirmBtn).toBeDefined();
      await clickEl(confirmBtn!);
      await waitForDom(() => calls.length === 1);
      expect(calls[0]).toEqual({
        id: "dl_web_1",
        options: {
          dependentAction: "keep_detached",
          expectedAffectedIds: ["dl_web_1", "m_child_1"],
        },
      });
    } finally {
      await app.unmount();
    }
  });

  test("R1 disables verbatim retry for PAYLOAD_TOO_LARGE, exports redacted JSON, and recovers blocked mutations with preview stale guard", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const oversizedDl: DeadLetterRecord = {
      ...DEAD_LETTER,
      mutationId: "dl_web_over",
      errorCode: "PAYLOAD_TOO_LARGE",
      errorMessage: "Exceeds sync payload limit",
      retryable: false,
    };
    const exportedPayload: DeadLetterExportPayload = {
      schemaVersion: 1,
      exportedAt: WEB_TEST_ISO,
      mutationId: "dl_web_over",
      groupId: null,
      partitionKey: `doc:${DOC_A}`,
      errorCode: "PAYLOAD_TOO_LARGE",
      errorMessage: "Bearer [REDACTED]",
      failedAt: WEB_TEST_ISO,
      retryable: false,
      dependsOn: [],
      derivedFromMutationId: null,
      op: oversizedDl.op,
    };
    const blockedDirect: BlockedMutationDetail = {
      mutation: {
        mutationId: "blk_web_direct",
        clientId: "cli_web",
        clientSeq: 2,
        partitionKey: `doc:${DOC_A}`,
        dependsOn: [],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: DOC_A,
          patch: { title: "Direct retry" },
        },
        status: "blocked_by_dependency",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        groupId: null,
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      },
      deadLetterBlockerIds: [],
      conflictBlockerIds: [],
      canRetryDirectly: true,
      allowedActions: ["retry", "discard"],
    };
    const blockedByDl: BlockedMutationDetail = {
      mutation: {
        ...blockedDirect.mutation,
        mutationId: "blk_web_dep",
        clientSeq: 3,
        dependsOn: ["dl_web_over"],
      },
      deadLetterBlockerIds: ["dl_web_over"],
      conflictBlockerIds: [],
      canRetryDirectly: false,
      allowedActions: ["discard"],
    };

    const exportedIds: string[] = [];
    const retriedBlockedIds: string[] = [];
    const discardBlockedCalls: Array<{ id: string; options?: DiscardBlockedMutationOptions | undefined }> = [];
    let blockedDiscardAttempt = 0;

    const initialBlockedPreview = makePreview({
      kind: "blocked_mutation",
      targetMutationId: "blk_web_dep",
      hasDependents: true,
      isAtomicGroup: false,
      affectedMutationIds: ["blk_web_dep", "blk_web_child"],
      totalCount: 2,
      sameGroupCount: 0,
      transitiveDependentCount: 1,
      allowedDependentActions: ["drop", "keep_detached"],
    });
    const refreshedBlockedPreview = makePreview({
      ...initialBlockedPreview,
      affectedMutationIds: ["blk_web_dep", "blk_web_child", "blk_web_leaf"],
      totalCount: 3,
      transitiveDependentCount: 2,
    });

    const syncProps: OfflineSyncControlProps = {
      deadLetters: [oversizedDl],
      blockedMutations: [blockedDirect, blockedByDl],
      onRetryDeadLetter: () => undefined,
      onExportDeadLetter: (id) => {
        exportedIds.push(id);
        return Promise.resolve(exportedPayload);
      },
      onRetryBlockedMutation: (id) => {
        retriedBlockedIds.push(id);
      },
      onPreviewDiscardBlockedMutation: () => Promise.resolve(initialBlockedPreview),
      onDiscardBlockedMutation: (id, options) => {
        blockedDiscardAttempt += 1;
        discardBlockedCalls.push({ id, options });
        if (blockedDiscardAttempt === 1) {
          return Promise.reject(
            new SyncEngineOperationError("DISCARD_PREVIEW_STALE", "Preview changed", {
              latestPreview: refreshedBlockedPreview,
            }),
          );
        }
        return Promise.resolve();
      },
    };

    const app = await renderWithApp(
      <>
        <SyncDeadLettersCard deadLetters={[oversizedDl]} syncProps={syncProps} />
        <SyncBlockedMutationsCard blockedMutations={[blockedDirect, blockedByDl]} syncProps={syncProps} />
      </>,
      { client: createMockClient(), container: harness.container },
    );
    try {
      const retryBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="dead-letter-retry-btn-dl_web_over"]',
      );
      expect(retryBtn?.disabled).toBe(true);
      expect(
        harness.container.querySelector('[data-testid="dead-letter-oversized-hint-dl_web_over"]'),
      ).not.toBeNull();

      const exportBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="dead-letter-export-btn-dl_web_over"]',
      );
      expect(exportBtn).not.toBeNull();
      await clickEl(exportBtn!);
      await waitForDom(() =>
        Boolean(harness!.container.querySelector('[data-testid="dead-letter-export-preview"]')),
      );
      expect(exportedIds).toEqual(["dl_web_over"]);
      expect(
        harness.container.querySelector('[data-testid="dead-letter-export-preview"]')?.textContent,
      ).toContain("Bearer [REDACTED]");

      // Blocked list shows both rows; only canRetryDirectly gets retry button
      expect(
        harness.container.querySelector('[data-testid="blocked-mutation-retry-blk_web_direct"]'),
      ).not.toBeNull();
      expect(
        harness.container.querySelector('[data-testid="blocked-mutation-retry-blk_web_dep"]'),
      ).toBeNull();
      expect(
        harness.container.querySelector('[data-testid="blocked-mutation-row-blk_web_dep"]')?.textContent,
      ).toContain("dl_web_over");

      await clickEl(
        harness.container.querySelector('[data-testid="blocked-mutation-retry-blk_web_direct"]')!,
      );
      await waitForDom(() => retriedBlockedIds.length === 1);
      expect(retriedBlockedIds).toEqual(["blk_web_direct"]);

      await clickEl(
        harness.container.querySelector('[data-testid="blocked-mutation-discard-blk_web_dep"]')!,
      );
      await waitForDom(() =>
        Boolean(harness!.document.querySelector('[data-testid="sync-dead-letter-discard-confirm"]')),
      );
      const dialog = harness.document.querySelector('[data-testid="sync-dead-letter-discard-confirm"]')!;
      expect(dialog.textContent).toContain("2");
      const confirmBtn = () =>
        dialog.querySelector<HTMLButtonElement>('[data-testid="discard-confirm-submit-btn"]');
      await clickEl(confirmBtn()!);
      await waitForDom(() => dialog.textContent?.includes("changed before confirmation") ?? false);
      expect(dialog.textContent).toContain("3");
      await clickEl(confirmBtn()!);
      await waitForDom(() => discardBlockedCalls.length === 2);
      expect(discardBlockedCalls[1]).toEqual({
        id: "blk_web_dep",
        options: {
          dependentAction: "drop",
          expectedAffectedIds: ["blk_web_dep", "blk_web_child", "blk_web_leaf"],
        },
      });
    } finally {
      await app.unmount();
    }
  });

  test("S13 shows five-state sync badge and guards replica rebuild when pending items exist", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let rebuildCalls = 0;
    let syncFirstCalls = 0;
    let exportFirstCalls = 0;
    const syncProps: OfflineSyncControlProps = {
      state: {
        phase: "idle",
        online: true,
        isLeader: true,
        namespace: "ns_guard",
        clientId: "cli_guard",
        serverInstanceId: "srv_guard",
        syncEpoch: "ep_1",
        lastSeq: 12,
        bootstrapComplete: true,
        pendingCount: 3,
        inFlightCount: 0,
        conflictCount: 0,
        deadLetterCount: 0,
        pendingBlobCount: 1,
        mergeReviewCount: 0,
        lastSyncAt: WEB_TEST_ISO,
        lastError: null,
        quotaDegradedLevel: 0,
        droppedLegacyMutationsCount: 0,
        protocolMismatchBlocked: false,
        blockedReason: null,
        protocolMismatch: null,
      },
      onSyncNow: () => {
        syncFirstCalls += 1;
      },
      onExportEscapeZip: () => {
        exportFirstCalls += 1;
      },
      onRebuildReplicaOnly: () => {
        rebuildCalls += 1;
      },
    };
    const app = await renderWithApp(<OfflineSyncSections syncProps={syncProps} />, {
      client: createMockClient(),
      container: harness.container,
    });
    try {
      const fiveStateBadge = harness.container.querySelector("[data-sync-five-state]");
      expect(fiveStateBadge?.getAttribute("data-sync-five-state")).toBe("pending_upload");

      const rebuildTrigger = Array.from(harness.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Rebuild replica now"),
      );
      expect(rebuildTrigger).toBeDefined();
      await clickEl(rebuildTrigger!);
      await waitForDom(() =>
        Boolean(harness!.document.querySelector('[data-testid="sync-rebuild-confirm"]')),
      );
      const dialog = harness.document.querySelector('[data-testid="sync-rebuild-confirm"]')!;
      expect(dialog.textContent).toContain("3 pending changes");
      expect(dialog.textContent).toContain("1 pending attachments");

      const submitBtn = () =>
        Array.from(dialog.querySelectorAll("button")).find((btn) =>
          btn.textContent?.includes("Rebuild replica"),
        );
      expect(submitBtn()?.disabled).toBe(true);

      const syncFirstBtn = Array.from(dialog.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Sync first"),
      );
      const exportFirstBtn = Array.from(dialog.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Export escape bundle first"),
      );
      expect(syncFirstBtn).toBeDefined();
      expect(exportFirstBtn).toBeDefined();
      await clickEl(syncFirstBtn!);
      await clickEl(exportFirstBtn!);
      expect(syncFirstCalls).toBe(1);
      expect(exportFirstCalls).toBe(1);

      const ack = dialog.querySelector<HTMLInputElement>('[data-testid="sync-rebuild-guard-ack"]');
      expect(ack).not.toBeNull();
      await clickEl(ack!);
      await waitForDom(() => submitBtn()?.disabled === false);
      await clickEl(submitBtn()!);
      await waitForDom(() => rebuildCalls === 1);
      expect(rebuildCalls).toBe(1);
    } finally {
      await app.unmount();
    }
  });

  test("F-P3-10 disables retry for retryable=false trash CONFLICT and shows restore hint while keeping retryable=true enabled", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const trashConflict: DeadLetterRecord = {
      ...DEAD_LETTER,
      mutationId: "dl_trash_conflict",
      errorCode: "CONFLICT",
      errorMessage: "Document is in trash; must be restored before editing",
      retryable: false,
    };
    const retryableItem: DeadLetterRecord = {
      ...DEAD_LETTER,
      mutationId: "dl_retryable_net",
      errorCode: "RATE_LIMITED",
      errorMessage: "Too many requests",
      retryable: true,
    };
    const syncProps: OfflineSyncControlProps = {
      deadLetters: [trashConflict, retryableItem],
      onRetryDeadLetter: () => undefined,
    };
    const app = await renderWithApp(
      <SyncDeadLettersCard deadLetters={[trashConflict, retryableItem]} syncProps={syncProps} />,
      { client: createMockClient(), container: harness.container },
    );
    try {
      const blockedBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="dead-letter-retry-btn-dl_trash_conflict"]',
      );
      expect(blockedBtn?.disabled).toBe(true);
      expect(blockedBtn?.getAttribute("data-allow-blind-retry")).toBe("false");
      const trashHint = harness.container.querySelector(
        '[data-testid="dead-letter-trash-hint-dl_trash_conflict"]',
      );
      expect(trashHint).not.toBeNull();
      expect(trashHint?.textContent).toContain("trash");

      const enabledBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="dead-letter-retry-btn-dl_retryable_net"]',
      );
      expect(enabledBtn?.disabled).toBe(false);
    } finally {
      await app.unmount();
    }
  });
});
