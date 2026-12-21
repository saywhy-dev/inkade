import { afterEach, describe, expect, test } from "bun:test";
import { asDocumentId, asTaskId, ENTITY_TYPE_MANIFEST_HASH, SYNC_WIRE_PROTOCOL_VERSION } from "@inkade/core";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
  type SyncTransport,
} from "@inkade/sync-engine";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { SyncEngineContext } from "../sync-provider.tsx";
import {
  useSyncBlockedMutations,
  useSyncDeadLetterRecovery,
  type UseSyncBlockedMutationsResult,
  type UseSyncDeadLetterRecoveryResult,
} from "./sync-outbox-hooks.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): unknown;
  };
  close(): void;
}
type JsdomConstructor = new (
  html: string,
  options: { readonly url: string },
) => { readonly window: JsdomWindowLike };

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../../ui/package.json"));
const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: JsdomConstructor };
const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as {
  readonly createRoot: CreateRootFn;
};

const DOM_KEYS = [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "Event",
  "CustomEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
const cleanups: Array<() => Promise<void>> = [];

function installDom(): JsdomWindowLike {
  for (const key of DOM_KEYS) {
    if (!savedDescriptors.has(key)) {
      savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }
  }
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  const win = dom.window;
  for (const key of DOM_KEYS) {
    if (key === "IS_REACT_ACT_ENVIRONMENT") {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: true });
    } else if (key === "window") {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: win });
    } else {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value: win[key],
      });
    }
  }
  cleanups.push(() => {
    win.close();
    for (const key of DOM_KEYS) {
      const desc = savedDescriptors.get(key);
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete (globalThis as Record<string, unknown>)[key];
    }
    savedDescriptors.clear();
    return Promise.resolve();
  });
  return win;
}

const DOC = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5SB1");
const NOW_ISO = "2026-12-20T01:00:00.000Z";

function makeTransport(): SyncTransport {
  return {
    push: (req) =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        syncEpoch: "ep_sdk_r1",
        serverCurrentSeq: 2,
        results: req.mutations.map((m) => ({
          mutationId: m.mutationId,
          status: "applied" as const,
          newVersion: 2,
        })),
        workspaceSchemaVersion: 1,
      }),
    pull: () =>
      Promise.resolve({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        serverInstanceId: "srv_sdk_r1",
        syncEpoch: "ep_sdk_r1",
        serverCurrentSeq: 2,
        scopeHash: "sc_sdk_r1",
        entries: [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: 2,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
      }),
    checksums: () =>
      Promise.resolve({ syncEpoch: "ep_sdk_r1", serverCurrentSeq: 2, stale: false, buckets: [] }),
    uploadBlobChunk: (sha256, chunkIndex, totalChunks, bytes) =>
      Promise.resolve({
        sha256,
        chunkIndex,
        totalChunks,
        receivedChunks: chunkIndex + 1,
        complete: chunkIndex + 1 === totalChunks,
        byteSize: bytes.byteLength,
      }),
    getOversizeEntity: () => Promise.reject(new Error("unused")),
    uploadAttachment: () => Promise.reject(new Error("unused")),
  };
}

async function waitUntil(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15));
    });
  }
  throw new Error(`Timed out waiting for ${label}`);
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("SDK dead-letter & blocked recovery hooks", () => {
  test("exposes blocked mutation details, discard preview, export, and confirmed recovery actions", async () => {
    const win = installDom();
    const outbox = new MemoryOutboxStore("ns_sdk_dl_hooks");
    const replica = new MemoryReplicaStore("ns_sdk_dl_hooks");
    const engine = new SyncEngine({
      namespace: "ns_sdk_dl_hooks",
      outboxStore: outbox,
      replicaStore: replica,
      transport: makeTransport(),
      initialOnline: false,
    });
    await outbox.putDeadLetter({
      mutationId: "dl_sdk_1",
      clientId: "cli_sdk",
      clientSeq: 1,
      partitionKey: `doc:${DOC}`,
      dependsOn: [],
      op: {
        op: "object.patch",
        entityType: "document",
        entityId: DOC,
        patch: { title: "Dead" },
      },
      errorCode: "PAYLOAD_TOO_LARGE",
      errorMessage: "Oversized",
      failedAt: NOW_ISO,
      retryable: false,
    });
    await outbox.enqueue({
      mutationId: "blk_sdk_dep",
      clientId: "cli_sdk",
      clientSeq: 2,
      partitionKey: "task:tsk_sdk_dep",
      dependsOn: ["dl_sdk_1"],
      op: {
        op: "object.patch",
        entityType: "task",
        entityId: asTaskId("tsk_sdk_dep"),
        patch: { title: "Child" },
      },
      status: "blocked_by_dependency",
      retryCount: 0,
      nextRetryAt: 0,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
      groupId: null,
      derivedFromMutationId: null,
      sentContentSnapshot: null,
      lastErrorMessage: null,
      conflictDetail: null,
    });
    await engine.start();

    let latestBlocked: UseSyncBlockedMutationsResult | null = null;
    let latestRecovery: UseSyncDeadLetterRecoveryResult | null = null;
    function Harness() {
      latestBlocked = useSyncBlockedMutations();
      latestRecovery = useSyncDeadLetterRecovery();
      return null;
    }

    const container = win.document.createElement("div");
    win.document.body.appendChild(container);
    const root = createRoot(container);
    try {
      act(() => {
        root.render(
          React.createElement(
            SyncEngineContext.Provider,
            {
              value: {
                engine,
                replicaStore: replica,
                outboxStore: outbox,
                queryClient: null,
              } as never,
            },
            React.createElement(Harness),
          ),
        );
      });

      await waitUntil(
        () => latestBlocked !== null && latestBlocked.blockedMutations.length === 1,
        "blocked mutation load",
      );
      expect(latestBlocked!.blockedMutations[0]).toMatchObject({
        deadLetterBlockerIds: ["dl_sdk_1"],
        conflictBlockerIds: [],
        canRetryDirectly: false,
        allowedActions: ["discard"],
      });

      const exported = await latestRecovery!.exportDeadLetterPayload("dl_sdk_1");
      expect(exported.mutationId).toBe("dl_sdk_1");

      const preview = await latestRecovery!.previewDiscardDeadLetter("dl_sdk_1");
      expect(preview.affectedMutationIds).toEqual(["dl_sdk_1", "blk_sdk_dep"]);

      await act(async () => {
        await latestRecovery!.discardDeadLetter("dl_sdk_1", {
          dependentAction: "keep_detached",
          expectedAffectedIds: preview.affectedMutationIds,
        });
      });

      await waitUntil(
        () => latestBlocked !== null && latestBlocked.blockedMutations.length === 0,
        "blocked mutation cleared",
      );
      expect((await outbox.getMutation("blk_sdk_dep"))?.status).toBe("pending");
    } finally {
      act(() => {
        root.unmount();
      });
      await engine.stop();
    }
  });
});
