import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { t } from "@inkade/i18n";
import type { OutboxMutationRecord } from "@inkade/sync-engine";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useConflictResolutionHandlers } from "./WorkspaceSyncOverlays.tsx";
import {
  useOptionalWebSyncContext,
  WebSyncContext,
  type WebSyncContextValue,
} from "./web-sync-context.ts";

const SPC_A = asSpaceId("spc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5FA1");
const CONFLICT_MUT = "mut_conflict_dup_web_01";

function makeConflict(): OutboxMutationRecord {
  return {
    mutationId: CONFLICT_MUT,
    clientId: "cli_test_1",
    clientSeq: 1,
    partitionKey: `doc:${DOC_ID}`,
    dependsOn: [],
    op: {
      kind: "document.update_content",
      entityId: DOC_ID,
      baseVersion: 2,
      contentMarkdown: "local draft",
      contentSha256: "sha_local",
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
  };
}

interface StubWebSync {
  readonly value: WebSyncContextValue;
  readonly setConflictDrawerOpenCalls: boolean[];
  readonly duplicateCalls: string[];
}

function createStubWebSync(
  resolveDuplicate: () => Promise<void>,
): StubWebSync {
  const setConflictDrawerOpenCalls: boolean[] = [];
  const duplicateCalls: string[] = [];
  const value = {
    runtime: {
      engine: {
        resolveConflictDuplicateAsNew: (mutationId: string) => {
          duplicateCalls.push(mutationId);
          return resolveDuplicate();
        },
      },
      replicaStore: {
        getEntity: () =>
          Promise.resolve({
            data: { spaceId: SPC_A, title: "Original Doc", kind: "article" },
          }),
      },
    },
    setConflictDrawerOpen: (open: boolean) => {
      setConflictDrawerOpenCalls.push(open);
    },
    conflictDrawerOpen: true,
  } as unknown as WebSyncContextValue;
  return { value, setConflictDrawerOpenCalls, duplicateCalls };
}

function ConflictDuplicateProbe(): React.ReactElement {
  const webSync = useOptionalWebSyncContext();
  const handlers = useConflictResolutionHandlers(webSync, [makeConflict()], SPC_A);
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
      <WebSyncContext.Provider value={stub.value}>
        <ConflictDuplicateProbe />
      </WebSyncContext.Provider>,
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
      <WebSyncContext.Provider value={stub.value}>
        <ConflictDuplicateProbe />
      </WebSyncContext.Provider>,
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
});
