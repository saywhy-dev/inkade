import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  sha256Hex,
  type OutlineNode,
} from "@inkade/core";
import { t } from "@inkade/i18n";
import { ObjectReplicaController } from "@inkade/client-runtime/controllers";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useConflictResolutionHandlers } from "./WorkspaceSyncOverlays.tsx";
import {
  useWebSyncActions,
  WebSyncActionsContext,
  type WebSyncActionsValue,
} from "./web-sync-context.ts";

const SPC_A = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const NODE_ID = asOutlineNodeId("nod_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const CONFLICT_MUT = "mut_conflict_dup_web_01";
const CREATED_AT = "2026-01-01T00:00:00.000Z";

function makeConflict(): OutboxMutationRecord {
  return {
    mutationId: CONFLICT_MUT,
    clientId: "cli_test_1",
    clientSeq: 1,
    partitionKey: `doc:${DOC_ID}`,
    dependsOn: [],
    op: {
      op: "prose.patch",
      documentId: DOC_ID,
      baseVersion: 2,
      baseContentSha256: sha256Hex("base"),
      contentMarkdown: "local draft",
      contentSha256: sha256Hex("local draft"),
      referencedAttachmentIds: [],
    },
    status: "conflict",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    conflictDetail: {
      entityId: DOC_ID,
      serverVersion: 3,
      serverContentMarkdown: "server body",
      localContentMarkdown: "local draft",
      baseVersion: 2,
      reason: "overlapping_changes",
      detectedAt: "2026-01-01T00:00:00.000Z",
    },
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
  };
}

function makeOutlineConflict(): OutboxMutationRecord {
  const serverNode: OutlineNode = {
    id: NODE_ID,
    documentId: DOC_ID,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "server outline",
    contentText: "server outline",
    checked: false,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    deletedAt: null,
    noteMarkdown: "",
    noteText: "",
    mirrorOfNodeId: null,
    mirrorCount: null,
    rolledOverToDocId: null,
    embeddedEntity: null,
  };
  return {
    mutationId: CONFLICT_MUT,
    clientId: "cli_test_1",
    clientSeq: 1,
    partitionKey: `doc:${DOC_ID}`,
    dependsOn: [],
    op: {
      op: "outline.batch",
      entityId: DOC_ID,
      operations: [
        {
          op: "update",
          nodeId: NODE_ID,
          contentMarkdown: "local outline draft",
          baseFields: { contentMarkdown: "base outline" },
          baseUpdatedAt: CREATED_AT,
          baseDeletedAt: null,
        },
      ],
    },
    status: "conflict",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    conflictDetail: {
      entityId: DOC_ID,
      nodeId: NODE_ID,
      serverVersion: 3,
      serverContentMarkdown: serverNode.contentMarkdown,
      localContentMarkdown: "local outline draft",
      baseVersion: 2,
      reason: "outline_field_diverged",
      detectedAt: CREATED_AT,
      outline: {
        documentId: DOC_ID,
        nodeId: NODE_ID,
        kind: "field_diverged",
        fields: [
          {
            field: "contentMarkdown",
            baseValue: "base outline",
            serverValue: serverNode.contentMarkdown,
            localValue: "local outline draft",
          },
        ],
        baseVersion: 2,
        serverVersion: 3,
        serverUpdatedAt: serverNode.updatedAt,
        serverNode,
        baseContentMarkdown: "base outline",
        serverContentMarkdown: serverNode.contentMarkdown,
        localContentMarkdown: "local outline draft",
      },
    },
    groupId: null,
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
  };
}

interface StubWebSync {
  readonly value: WebSyncActionsValue;
  readonly setConflictDrawerOpenCalls: boolean[];
  readonly duplicateCalls: string[];
}

function createStubWebSync(
  resolveDuplicate: () => Promise<void>,
): StubWebSync {
  const setConflictDrawerOpenCalls: boolean[] = [];
  const duplicateCalls: string[] = [];
  const objectReplica = new ObjectReplicaController();
  const value = {
    runtime: {
      engine: {
        resolveConflictDuplicateAsNew: (mutationId: string) => {
          duplicateCalls.push(mutationId);
          return resolveDuplicate();
        },
      },
      objectReplica,
      replicaStore: {
        getEntity: () =>
          Promise.resolve({
            data: { spaceId: SPC_A, title: "Original Doc", kind: "article" },
          }),
      },
    },
    isLocalStorageDegraded: false,
    setConflictDrawerOpen: (open: boolean) => {
      setConflictDrawerOpenCalls.push(open);
    },
  } as unknown as WebSyncActionsValue;
  return { value, setConflictDrawerOpenCalls, duplicateCalls };
}

function ConflictDuplicateProbe({
  conflict = makeConflict(),
}: {
  readonly conflict?: OutboxMutationRecord | undefined;
}): React.ReactElement {
  const webSync = useWebSyncActions();
  const handlers = useConflictResolutionHandlers(webSync, [conflict], SPC_A);
  return (
    <button
      data-testid="duplicate-as-new"
      disabled={handlers.busyMutationId !== null}
      onClick={() => void handlers.handleDuplicateAsNew(CONFLICT_MUT)}
      type="button"
    >
      duplicate
    </button>
  );
}

describe("WorkspaceSyncOverlays duplicate-as-new failure path", () => {
  let harness: WebDomHarness;
  let mounted: RenderedAppHandle | null = null;

  beforeAll(() => {
    // One JSDOM environment for the file: React's deferred act queue may flush between tests,
    // and removing its `window` global mid-file would surface as an unhandled scheduler error.
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterAll(() => {
    harness.cleanup();
  });

  beforeEach(() => {
    harness.reset();
  });

  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  async function flushUi(rounds = 4): Promise<void> {
    for (let i = 0; i < rounds; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
  }

  it("reports the storage failure with the draft-preserved message, keeps the conflict, and stays retryable", async () => {
    const successSpy = spyOn(inkadeNotifier, "success");
    const errorSpy = spyOn(inkadeNotifier, "error");
    const quotaError = new Error("The quota has been exceeded.");
    quotaError.name = "QuotaExceededError";
    const stub = createStubWebSync(() => Promise.reject(quotaError));

    mounted = await renderWithApp(
      <WebSyncActionsContext.Provider value={stub.value}>
        <ConflictDuplicateProbe />
      </WebSyncActionsContext.Provider>,
      { container: harness.container },
    );
    await flushUi();

    const button = harness.document.querySelector<HTMLButtonElement>(
      '[data-testid="duplicate-as-new"]',
    );
    expect(button).not.toBeNull();

    await act(async () => {
      button!.click();
      await Promise.resolve();
    });
    await flushUi();

    expect(stub.duplicateCalls).toEqual([CONFLICT_MUT]);
    expect(successSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[0]).toBe(t("sync.conflictDuplicateFailed"));
    expect(errorSpy.mock.calls[0]?.[1]).toBe(quotaError);
    // The drawer is never force-closed on failure, so the conflict stays visible.
    expect(stub.setConflictDrawerOpenCalls).toEqual([]);
    // The action is retryable immediately after the failure.
    expect(button!.disabled).toBe(false);

    await act(async () => {
      button!.click();
      await Promise.resolve();
    });
    await flushUi();
    expect(stub.duplicateCalls).toEqual([CONFLICT_MUT, CONFLICT_MUT]);
    expect(errorSpy).toHaveBeenCalledTimes(2);

    successSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("reports success with the duplicate-saved message once the copy is committed", async () => {
    const successSpy = spyOn(inkadeNotifier, "success");
    const errorSpy = spyOn(inkadeNotifier, "error");
    const stub = createStubWebSync(() => Promise.resolve());

    mounted = await renderWithApp(
      <WebSyncActionsContext.Provider value={stub.value}>
        <ConflictDuplicateProbe />
      </WebSyncActionsContext.Provider>,
      { container: harness.container },
    );
    await flushUi();

    const button = harness.document.querySelector<HTMLButtonElement>(
      '[data-testid="duplicate-as-new"]',
    );
    await act(async () => {
      button!.click();
      await Promise.resolve();
    });
    await flushUi();

    expect(errorSpy).not.toHaveBeenCalled();
    expect(successSpy).toHaveBeenCalledTimes(1);
    expect(successSpy.mock.calls[0]?.[0]).toBe(t("sync.conflictDuplicateSaved"));

    successSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("refuses duplicate-as-new for outline conflicts without calling the resolver or reporting success", async () => {
    const successSpy = spyOn(inkadeNotifier, "success");
    const errorSpy = spyOn(inkadeNotifier, "error");
    const stub = createStubWebSync(() => Promise.resolve());

    mounted = await renderWithApp(
      <WebSyncActionsContext.Provider value={stub.value}>
        <ConflictDuplicateProbe conflict={makeOutlineConflict()} />
      </WebSyncActionsContext.Provider>,
      { container: harness.container },
    );
    await flushUi();

    const button = harness.document.querySelector<HTMLButtonElement>(
      '[data-testid="duplicate-as-new"]',
    );
    expect(button).not.toBeNull();

    await act(async () => {
      button!.click();
      await Promise.resolve();
    });
    await flushUi();

    expect(stub.duplicateCalls).toEqual([]);
    expect(successSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[0]).toBe(t("sync.conflictDuplicateFailed"));
    // The conflict record and the drawer stay exactly as they were.
    expect(stub.setConflictDrawerOpenCalls).toEqual([]);
    expect(button!.disabled).toBe(false);

    successSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
