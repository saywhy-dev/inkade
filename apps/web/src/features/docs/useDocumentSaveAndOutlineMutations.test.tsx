import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { act, createElement, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  clearStoredEmergencyArticleDraft,
  readStoredEmergencyArticleDraft,
  writeStoredEmergencyArticleDraft,
} from "../shell/unload-draft-persistence.ts";
import {
  readConflictedEmergencyDraftMarker,
  writeConflictedEmergencyDraftMarker,
} from "./emergency-draft-markers.ts";
import type { DocumentConflictState } from "./useDocumentSaveAndOutlineMutations.ts";
import { useDocumentSaveAndOutlineMutations } from "./useDocumentSaveAndOutlineMutations.ts";

const WORKSPACE_SCOPE = "http://localhost:3456";
const DOCUMENT_ID = asDocumentId("doc_saved_conflict");
const REMOTE_BODY = "# Saved\n\nremote";

describe("successful save clears conflicted emergency draft storage", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID);
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(`inkade:doc-emergency-conflict:v1:${WORKSPACE_SCOPE}:${DOCUMENT_ID}`);
    }
    harness?.cleanup();
    harness = null;
  });

  it("clears the conflict marker together with the emergency draft", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_saved_conflict", locale: "en-US" });
    const savedDoc = makeTestDoc({
      id: DOCUMENT_ID,
      version: 2,
      contentMarkdown: REMOTE_BODY,
      contentText: REMOTE_BODY,
    });
    const client = createTestInkadeClient(() =>
      Promise.resolve(new Response(JSON.stringify({ document: savedDoc }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })),
    );
    const queryClient = createTestQueryClient();
    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      cleanMarkdown: "base",
      contentMarkdown: "local",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    writeConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      serverDoc: savedDoc,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    function Probe() {
      const latestDraftRef = useRef("local");
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t: ((key: string) => key) as never,
        documentId: DOCUMENT_ID,
        doc: savedDoc,
        splitDocId: null,
        latestDraftRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
      });
      return createElement(
        "button",
        {
          "data-testid": "save",
          onClick: () => saveMutation.mutate({
            targetDocId: DOCUMENT_ID,
            markdown: "local",
            expectedVersion: 1,
            silent: true,
          }),
        },
        "save",
      );
    }

    const handle = await renderWithApp(createElement(Probe), {
      client,
      container: harness.container,
      queryClient,
    });
    try {
      expect(readConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID)).not.toBeNull();
      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="save"]')!.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID) === null &&
          readConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID) === null,
        { label: "successful save clears both persisted conflict halves" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("routes keepalive title and outline batch mutations single-track through SyncEngine and reads sessionConnectivityStore in isSyncOfflineNow", async () => {
    const { ENTITY_TYPE_MANIFEST_HASH } = await import("@inkade/core");
    const { SyncEngineProvider } = await import("@inkade/sdk/react");
    const { MemoryOutboxStore, MemoryReplicaStore, SyncEngine } = await import("@inkade/sync-engine");
    const { sessionConnectivityStore } = await import("../../lib/session-connectivity-store.ts");
    const { isSyncOfflineNow } = await import("../shared/mutation-helpers.ts");

    // isSyncOfflineNow reads sessionConnectivityStore rather than bare navigator.onLine
    sessionConnectivityStore.setNavigatorOnline(false);
    expect(isSyncOfflineNow(null)).toBe(true);
    sessionConnectivityStore.setNavigatorOnline(true);
    expect(isSyncOfflineNow(null)).toBe(false);

    harness = installWebDomHarness({ url: "http://localhost/docs/doc_saved_conflict", locale: "en-US" });
    const outboxStore = new MemoryOutboxStore("ns_docs_single_track");
    const replicaStore = new MemoryReplicaStore("ns_docs_single_track");
    const engine = new SyncEngine({
      namespace: "ns_docs_single_track",
      initialOnline: true,
      outboxStore,
      replicaStore,
      transport: {
        push: () =>
          Promise.resolve({
            protocolVersion: 3,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_1",
            serverInstanceId: "srv_1",
            serverCurrentSeq: 1,
            workspaceSchemaVersion: 1,
            results: [],
          }),
        pull: () =>
          Promise.resolve({
            protocolVersion: 3,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_1",
            serverInstanceId: "srv_1",
            mode: "delta" as const,
            scopeHash: "scope_1",
            serverCurrentSeq: 1,
            nextSeq: 1,
            appliedSeq: 1,
            hasMore: false,
            nextCursor: null,
            workspaceSchemaVersion: 1,
            entries: [],
            deletes: [],
          }),
        checksums: () =>
          Promise.resolve({
            protocolVersion: 3,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_1",
            serverCurrentSeq: 1,
            workspaceSchemaVersion: 1,
            stale: false,
            buckets: [],
          }),
        uploadBlobChunk: () => Promise.reject(new Error("unused")),
        getOversizeEntity: () => Promise.reject(new Error("unused")),
        uploadAttachment: () => Promise.reject(new Error("unused")),
      },
    });
    const doc = makeTestDoc({ id: DOCUMENT_ID, kind: "outline", version: 1, title: "Init" });
    let restUpdateCalls = 0;
    let restOutlineCalls = 0;
    const client = createTestInkadeClient(() => Promise.resolve(new Response("{}", { status: 200 })));
    client.documents.update = () => {
      restUpdateCalls += 1;
      return Promise.reject(new Error("must not call REST update directly when SyncEngine is mounted"));
    };
    client.outlineNodes.batch = () => {
      restOutlineCalls += 1;
      return Promise.reject(new Error("must not call REST outlineNodes.batch directly when SyncEngine is mounted"));
    };
    const queryClient = createTestQueryClient();

    function Probe() {
      const latestDraftRef = useRef("");
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
      const { commitTitle, handlePrimaryOutlineBatch } = useDocumentSaveAndOutlineMutations({
        t: ((key: string) => key) as never,
        documentId: DOCUMENT_ID,
        doc,
        splitDocId: null,
        latestDraftRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
      });
      return createElement(
        "div",
        null,
        createElement(
          "button",
          {
            "data-testid": "title-keepalive",
            onClick: () => commitTitle({ title: "Keepalive Local Title", keepalive: true }),
          },
          "title",
        ),
        createElement(
          "button",
          {
            "data-testid": "outline-batch",
            onClick: () =>
              void handlePrimaryOutlineBatch([
                { op: "create", tempId: "tmp_1", contentMarkdown: "- local node", orderKey: "a0" },
              ]),
          },
          "outline",
        ),
      );
    }

    const handle = await renderWithApp(
      createElement(SyncEngineProvider, {
        engine,
        outboxStore,
        replicaStore,
        children: createElement(Probe),
      }),
      { client, container: harness.container, queryClient },
    );
    try {
      await engine.start();
      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="title-keepalive"]')!.click();
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="outline-batch"]')!.click();
        await Promise.resolve();
      });
      await waitForCondition(async () => (await outboxStore.listMutations()).length >= 2, {
        label: "both keepalive title and outline batch queued in outbox",
      });
      expect(restUpdateCalls).toBe(0);
      expect(restOutlineCalls).toBe(0);
    } finally {
      sessionConnectivityStore.resetForTests();
      await engine.stop();
      await handle.unmount();
    }
  });
});
