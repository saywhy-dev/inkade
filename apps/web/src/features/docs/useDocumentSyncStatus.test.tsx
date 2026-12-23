import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, type DocumentId } from "@inkade/core";
import { SyncEngineProvider, useDocumentSyncStatus } from "@inkade/client-runtime";
import type { DeadLetterRecord, OutboxMutationRecord, SyncConflictDetail, SyncEngine, SyncEngineState } from "@inkade/sync-engine";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";

const DOC_A = asDocumentId("doc_p2_20_hook_a");
const DOC_B = asDocumentId("doc_p2_20_hook_b");

const BASE_STATE: SyncEngineState = {
  phase: "idle",
  online: true,
  isLeader: true,
  namespace: "ns_p2_20",
  clientId: "client_p2_20",
  serverInstanceId: "srv_p2_20",
  syncEpoch: "epoch_p2_20",
  lastSeq: 0,
  bootstrapComplete: true,
  pendingCount: 0,
  inFlightCount: 0,
  conflictCount: 0,
  deadLetterCount: 0,
  pendingBlobCount: 0,
  mergeReviewCount: 0,
  lastSyncAt: null,
  lastError: null,
  quotaDegradedLevel: 0,
  droppedLegacyMutationsCount: 0,
};

const CONFLICT_DETAIL: SyncConflictDetail = {
  entityId: DOC_A,
  serverVersion: 8,
  serverContentMarkdown: "server B",
  localContentMarkdown: "local A",
  baseVersion: 3,
  reason: "version_conflict",
  detectedAt: "2026-12-01T00:00:00.000Z",
};

function makeMutation(documentId: DocumentId, status: OutboxMutationRecord["status"], conflictDetail?: SyncConflictDetail): OutboxMutationRecord {
  return {
    mutationId: `mut_${documentId}_${status}`,
    clientId: "client_p2_20",
    clientSeq: 1,
    partitionKey: `doc:${documentId}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: documentId,
      baseVersion: 1,
      baseContentSha256: "b".repeat(64),
      contentMarkdown: "local",
      contentSha256: "a".repeat(64),
      referencedAttachmentIds: [],
    },
    status,
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
    ...(conflictDetail ? { conflictDetail } : {}),
  };
}

function makeHarnessStore(mutations: readonly OutboxMutationRecord[], deadLetters: readonly DeadLetterRecord[] = []) {
  let listCalls = 0;
  return {
    store: {
      listMutations: () => {
        listCalls += 1;
        return Promise.resolve([...mutations]);
      },
      listDeadLetters: () => {
        listCalls += 1;
        return Promise.resolve([...deadLetters]);
      },
    } as never,
    getListCalls: () => listCalls,
  };
}

function makeEngine(state: SyncEngineState): SyncEngine {
  return {
    getState: () => state,
    subscribe: () => () => {},
  } as never;
}

describe("P2-20 useDocumentSyncStatus document scoping", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  async function renderProbe(store: never, engine: SyncEngine) {
    harness = installWebDomHarness({ locale: "en-US" });
    let latest!: ReturnType<typeof useDocumentSyncStatus>;
    function Probe() {
      latest = useDocumentSyncStatus({ documentId: DOC_A, autosaveStatus: "saved" });
      return <span data-testid="sync-status" data-sync-status={latest.status} />;
    }
    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={store}>
        <Probe />
      </SyncEngineProvider>,
      { container: harness.container, queryClient: createTestQueryClient() },
    );
    return {
      handle,
      getStatus: () => latest,
    };
  }

  it("surfaces only the current document's outbox conflict", async () => {
    const outbox = makeHarnessStore([makeMutation(DOC_A, "conflict", CONFLICT_DETAIL)]);
    const probe = await renderProbe(outbox.store, makeEngine(BASE_STATE));
    try {
      await waitForCondition(() => outbox.getListCalls() >= 2 && probe.getStatus().status === "conflict", {
        label: "current document conflict loads",
      });
      expect(probe.getStatus().conflictMutationId).toBe(`mut_${DOC_A}_conflict`);
    } finally {
      await probe.handle.unmount();
    }
  });

  it("does not let another document's conflict change a synced current document", async () => {
    const outbox = makeHarnessStore([makeMutation(DOC_B, "conflict", { ...CONFLICT_DETAIL, entityId: DOC_B })]);
    const probe = await renderProbe(outbox.store, makeEngine(BASE_STATE));
    try {
      await waitForCondition(() => outbox.getListCalls() >= 2, { label: "unrelated outbox loads" });
      expect(probe.getStatus().status).toBe("synced");
      expect(probe.getStatus().conflictMutationId).toBeNull();
    } finally {
      await probe.handle.unmount();
    }
  });

  it("reports local_only for a queued save while the engine is offline", async () => {
    const outbox = makeHarnessStore([makeMutation(DOC_A, "pending")]);
    const probe = await renderProbe(outbox.store, makeEngine({ ...BASE_STATE, online: false }));
    try {
      await waitForCondition(() => outbox.getListCalls() >= 2 && probe.getStatus().status === "local_only", {
        label: "offline queued save loads",
      });
      expect(probe.getStatus().status).toBe("local_only");
    } finally {
      await probe.handle.unmount();
    }
  });
});
