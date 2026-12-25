import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { computeRevisionDiff, asDocumentId, SYNC_WIRE_PROTOCOL_VERSION, type DocumentRecord, type DocumentAutosaveStatus } from "@inkade/core";
import { enUS, useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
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
import { DocumentReviewPanels } from "./DocumentReviewPanels.tsx";
import {
  clearConflictedEmergencyDraftMarker,
  readConflictedEmergencyDraftMarker,
  writeConflictedEmergencyDraftMarker,
} from "./emergency-draft-markers.ts";
import { useDocumentReviewState } from "./useDocumentReviewState.ts";
import type { DocumentConflictState } from "./useDocumentSaveAndOutlineMutations.ts";
import { saveDocumentContentWithConflictHeal } from "./document-mutation-helpers.ts";
import { useDocumentSaveAndOutlineMutations } from "./useDocumentSaveAndOutlineMutations.ts";
import { useDocumentSingleFlightAutosave } from "./useDocumentSingleFlightAutosave.ts";
import { useDocumentSyncAndConflictActions } from "./useDocumentSyncAndConflictActions.ts";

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
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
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
    const { SyncEngineProvider } = await import("@inkade/client-runtime");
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
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_1",
            serverInstanceId: "srv_1",
            serverCurrentSeq: 1,
            workspaceSchemaVersion: 1,
            results: [],
          }),
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        checksums: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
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

  it("keeps a newer mid-flight emergency draft and conflict marker when an older snapshot save succeeds", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_saved_conflict", locale: "en-US" });
    let resolvePatch!: () => void;
    const savedDoc = makeTestDoc({
      id: DOCUMENT_ID,
      version: 2,
      contentMarkdown: "v1-edit",
      contentText: "v1-edit",
    });
    const client = createTestInkadeClient(
      () =>
        new Promise<Response>((resolve) => {
          resolvePatch = () =>
            resolve(
              new Response(JSON.stringify({ document: savedDoc }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
        }),
    );

    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      cleanMarkdown: "base",
      contentMarkdown: "v1-edit",
      updatedAt: "2026-12-19T02:00:00.000Z",
    });
    writeConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      serverDoc: savedDoc,
      updatedAt: "2026-12-19T02:00:00.000Z",
    });

    function Probe() {
      const { t } = useInkadeTranslation();
      const latestDraftRef = useRef("v1-edit");
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(true);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("unsaved");
      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t,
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
          "data-testid": "save-midflight",
          onClick: () =>
            saveMutation.mutate({
              targetDocId: DOCUMENT_ID,
              markdown: "v1-edit",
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
      queryClient: createTestQueryClient(),
    });
    try {
      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="save-midflight"]')!.click();
        await Promise.resolve();
      });
      await waitForCondition(() => typeof resolvePatch === "function", {
        label: "save PATCH in flight",
      });

      // Even with identical content text, a newer snapshotId written mid-flight must survive.
      writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
        documentId: DOCUMENT_ID,
        baseVersion: 1,
        cleanMarkdown: "base",
        contentMarkdown: "v1-edit",
        updatedAt: "2026-12-19T02:00:00.000Z",
      });
      const newerSnapshotId = readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID)?.snapshotId;

      await act(async () => {
        resolvePatch();
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID)?.snapshotId).toBe(
        newerSnapshotId,
      );
      expect(readConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID)).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("when no draft existed at save-start, keeps a differing mid-flight draft and clears a matching one", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_saved_conflict", locale: "en-US" });
    let resolvePatch: (() => void) | null = null;
    const savedDoc = makeTestDoc({
      id: DOCUMENT_ID,
      version: 2,
      contentMarkdown: "v1",
      contentText: "v1",
    });
    const client = createTestInkadeClient(
      () =>
        new Promise<Response>((resolve) => {
          resolvePatch = () =>
            resolve(
              new Response(JSON.stringify({ document: savedDoc }), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
        }),
    );

    const latestDraftHolder = { current: "v1" };
    function Probe() {
      const { t } = useInkadeTranslation();
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(true);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("unsaved");
      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t,
        documentId: DOCUMENT_ID,
        doc: savedDoc,
        splitDocId: null,
        latestDraftRef: latestDraftHolder,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
      });
      return createElement(
        "button",
        {
          "data-testid": "save-null-start",
          onClick: () =>
            saveMutation.mutate({
              targetDocId: DOCUMENT_ID,
              markdown: "v1",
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
      queryClient: createTestQueryClient(),
    });
    try {
      // Subcase A: differing draft written mid-flight survives
      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="save-null-start"]')!.click();
        await Promise.resolve();
      });
      await waitForCondition(() => resolvePatch !== null, { label: "first save in flight" });
      latestDraftHolder.current = "v2";
      writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
        documentId: DOCUMENT_ID,
        baseVersion: 1,
        cleanMarkdown: "base",
        contentMarkdown: "v2",
        updatedAt: "2026-12-19T02:01:00.000Z",
      });
      await act(async () => {
        resolvePatch?.();
        resolvePatch = null;
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID)?.contentMarkdown).toBe("v2");

      // Subcase B: matching draft written mid-flight while stillSameDraft holds is cleared
      clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID);
      latestDraftHolder.current = "v1";
      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="save-null-start"]')!.click();
        await Promise.resolve();
      });
      await waitForCondition(() => resolvePatch !== null, { label: "second save in flight" });
      writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
        documentId: DOCUMENT_ID,
        baseVersion: 1,
        cleanMarkdown: "base",
        contentMarkdown: "v1",
        updatedAt: "2026-12-19T02:02:00.000Z",
      });
      await act(async () => {
        resolvePatch?.();
        resolvePatch = null;
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID)).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("never clears persisted emergency draft or conflict marker on an offline-queued save", async () => {
    const { ENTITY_TYPE_MANIFEST_HASH } = await import("@inkade/core");
    const { SyncEngineProvider } = await import("@inkade/client-runtime");
    const { MemoryOutboxStore, MemoryReplicaStore, SyncEngine } = await import("@inkade/sync-engine");

    harness = installWebDomHarness({ url: "http://localhost/docs/doc_saved_conflict", locale: "en-US" });
    const outboxStore = new MemoryOutboxStore("ns_offline_save_keep_draft");
    const replicaStore = new MemoryReplicaStore("ns_offline_save_keep_draft");
    const engine = new SyncEngine({
      namespace: "ns_offline_save_keep_draft",
      initialOnline: false,
      outboxStore,
      replicaStore,
      transport: {
        push: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_1",
            serverInstanceId: "srv_1",
            serverCurrentSeq: 1,
            workspaceSchemaVersion: 1,
            results: [],
          }),
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        checksums: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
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
    const doc = makeTestDoc({
      id: DOCUMENT_ID,
      version: 1,
      contentMarkdown: "base",
      contentText: "base",
    });
    await replicaStore.applyEntriesMonotonic([
      {
        key: `document:${DOCUMENT_ID}`,
        entityType: "document",
        entityId: DOCUMENT_ID,
        spaceId: doc.spaceId,
        scopeRootType: "document",
        scopeRootId: DOCUMENT_ID,
        syncSeq: 1,
        version: doc.version,
        updatedAt: doc.updatedAt,
        data: doc,
      },
    ]);
    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      cleanMarkdown: "base",
      contentMarkdown: "offline local edit",
      updatedAt: "2026-12-19T03:00:00.000Z",
    });
    writeConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      serverDoc: doc,
      updatedAt: "2026-12-19T03:00:00.000Z",
    });

    const client = createTestInkadeClient();
    function Probe() {
      const { t } = useInkadeTranslation();
      const latestDraftRef = useRef("offline local edit");
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(true);
      const [autosaveStatus, setAutosaveStatus] = useState<DocumentAutosaveStatus>("unsaved");
      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t,
        documentId: DOCUMENT_ID,
        doc,
        splitDocId: null,
        latestDraftRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
      });
      return createElement(
        "button",
        {
          "data-autosave": autosaveStatus,
          "data-testid": "save-offline",
          onClick: () =>
            saveMutation.mutate({
              targetDocId: DOCUMENT_ID,
              markdown: "offline local edit",
              expectedVersion: 1,
              silent: true,
            }),
        },
        "save-offline",
      );
    }

    const handle = await renderWithApp(
      createElement(SyncEngineProvider, {
        engine,
        outboxStore,
        replicaStore,
        children: createElement(Probe),
      }),
      { client, container: harness.container, queryClient: createTestQueryClient() },
    );
    try {
      await engine.start();
      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="save-offline"]')!.click();
        await Promise.resolve();
      });
      await waitForCondition(async () => (await outboxStore.listMutations()).length === 1, {
        label: "offline save queued into outbox",
      });
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID)?.contentMarkdown).toBe(
        "offline local edit",
      );
      expect(readConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID)).not.toBeNull();
    } finally {
      await engine.stop();
      await handle.unmount();
    }
  });
});

describe("ADV-04 overwrite save session resolution and isolation", () => {
  let harness: WebDomHarness | null = null;
  const OTHER_WORKSPACE_SCOPE = "https://other-workspace.test";
  const OTHER_DOC_ID = asDocumentId("doc_adv04_other");

  afterEach(() => {
    clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID);
    clearStoredEmergencyArticleDraft(WORKSPACE_SCOPE, OTHER_DOC_ID);
    clearStoredEmergencyArticleDraft(OTHER_WORKSPACE_SCOPE, DOCUMENT_ID);
    clearConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID);
    clearConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, OTHER_DOC_ID);
    clearConflictedEmergencyDraftMarker(OTHER_WORKSPACE_SCOPE, DOCUMENT_ID);
    if (typeof window !== "undefined") {
      window.localStorage.removeItem("inkade:auth-token");
    }
    harness?.cleanup();
    harness = null;
  });

  it("ADV-04 overwrite save clears conflict, banner, and same emergency backup while preserving concurrent new drafts", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_saved_conflict", locale: "en-US" });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    const serverV2 = makeTestDoc({
      id: DOCUMENT_ID,
      version: 2,
      contentMarkdown: "remote-v2",
      contentText: "remote-v2",
    });
    const serverV3 = makeTestDoc({
      id: DOCUMENT_ID,
      version: 3,
      contentMarkdown: "local-overwrite-v1",
      contentText: "local-overwrite-v1",
    });
    queryClient.setQueryData(inkadeQueryKeys.document(DOCUMENT_ID), serverV2);

    let mode: "normal_v3" | "same_version_heal" | "deferred_v3" | "follow_up_v5" = "normal_v3";
    let releaseDeferred: (() => void) | null = null;
    let lastUpdateExpectedVersion: number | undefined;
    const updateRequests: Array<{ readonly expectedVersion: number | undefined; readonly contentMarkdown: string | undefined }> = [];
    const savedVersions: number[] = [];
    const client = createTestInkadeClient();
    client.documents.update = (_id, payload) => {
      lastUpdateExpectedVersion = payload.expectedVersion;
      updateRequests.push({
        expectedVersion: payload.expectedVersion,
        contentMarkdown: payload.contentMarkdown,
      });
      if (mode === "same_version_heal") {
        return Promise.reject(new InkadeApiError(409, "VERSION_CONFLICT", "Already at target body"));
      }
      if (mode === "follow_up_v5") {
        return Promise.resolve(
          makeTestDoc({
            id: DOCUMENT_ID,
            version: 5,
            contentMarkdown: payload.contentMarkdown ?? "",
            contentText: payload.contentMarkdown ?? "",
          }),
        );
      }
      if (mode === "deferred_v3") {
        return new Promise<DocumentRecord>((resolve) => {
          releaseDeferred = () =>
            resolve(
              makeTestDoc({
                id: DOCUMENT_ID,
                version: 4,
                contentMarkdown: payload.contentMarkdown ?? "",
                contentText: payload.contentMarkdown ?? "",
              }),
            );
        });
      }
      return Promise.resolve(serverV3);
    };
    client.documents.get = () =>
      Promise.resolve(
        makeTestDoc({
          id: DOCUMENT_ID,
          version: serverV2.version,
          contentMarkdown: "local-same-content",
          contentText: "local-same-content",
        }),
      );

    // Seed unrelated document & workspace backups that must remain untouched.
    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId: OTHER_DOC_ID,
      baseVersion: 1,
      cleanMarkdown: "other-base",
      contentMarkdown: "other-doc-draft",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    writeStoredEmergencyArticleDraft(OTHER_WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      cleanMarkdown: "ws-base",
      contentMarkdown: "other-ws-draft",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    // Seed conflicted emergency backup for the target document.
    writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      cleanMarkdown: "base",
      contentMarkdown: "local-overwrite-v1",
      updatedAt: "2026-12-20T00:00:01.000Z",
    });
    writeConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      serverDoc: serverV2,
      updatedAt: "2026-12-20T00:00:01.000Z",
    });

    let api: {
      triggerConflict: (nextServerDoc: DocumentRecord, body: string) => void;
      typeDraft: (body: string) => void;
      enableShortDebounce: () => void;
      getState: () => {
        readonly conflict: DocumentConflictState | null;
        readonly isDirty: boolean;
        readonly status: string;
        readonly draft: string;
        readonly docVersion: number;
        readonly syncStatus: string;
      };
    } | null = null;

    function Adv04Probe() {
      const { t } = useInkadeTranslation();
      const reviewState = useDocumentReviewState();
      const [doc, setDoc] = useState<DocumentRecord>(serverV2);
      const [draftMarkdown, setDraftMarkdown] = useState("local-overwrite-v1");
      const [isDirty, setIsDirty] = useState(true);
      const [debounceMs, setDebounceMs] = useState(60_000);
      const [autosaveStatus, setAutosaveStatus] = useState<DocumentAutosaveStatus>("unsaved");
      const latestDraftRef = useRef("local-overwrite-v1");
      const lastCleanServerBodyRef = useRef<string | null>("remote-v2");
      const editorRef = useRef(null);

      const syncActions = useDocumentSyncAndConflictActions({
        documentId: DOCUMENT_ID,
        isDirty,
        autosaveStatus,
        hasConflict: Boolean(reviewState.conflict),
      });

      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t,
        documentId: DOCUMENT_ID,
        doc,
        splitDocId: null,
        conflictRef: reviewState.conflictRef,
        hasSyncConflictRef: syncActions.hasSyncConflictRef,
        mutationAck: syncActions.mutationAck,
        latestDraftRef,
        setConflict: reviewState.setConflict,
        setIsDirty,
        setAutosaveStatus,
        onSaveSuccess: (updated) => {
          savedVersions.push(updated.version);
          setDoc(updated);
        },
      });

      const { handleImmediateSave } = useDocumentSingleFlightAutosave({
        documentId: DOCUMENT_ID,
        doc,
        editing: true,
        isReadOnly: false,
        draftMarkdown,
        canonicalEditorBody: doc.contentMarkdown,
        setDraftMarkdown,
        latestDraftRef,
        lastCleanServerBodyRef,
        isDirty,
        setIsDirty,
        setAutosaveStatus,
        conflict: reviewState.conflict,
        setConflict: reviewState.setConflict,
        editorRef,
        saveMutation,
        autosaveDebounceMs: debounceMs,
      });

      api = {
        triggerConflict: (nextServerDoc, body) => {
          latestDraftRef.current = body;
          setDraftMarkdown(body);
          setDoc(nextServerDoc);
          setIsDirty(true);
          setAutosaveStatus("unsaved");
          reviewState.setConflict({ serverDoc: nextServerDoc });
        },
        typeDraft: (body) => {
          latestDraftRef.current = body;
          setDraftMarkdown(body);
          setIsDirty(true);
          setAutosaveStatus("unsaved");
        },
        enableShortDebounce: () => {
          setDebounceMs(20);
        },
        getState: () => ({
          conflict: reviewState.conflict,
          isDirty,
          status: autosaveStatus,
          draft: draftMarkdown,
          docVersion: doc.version,
          syncStatus: syncActions.documentSync.status,
        }),
      };

      const conflictDiff = reviewState.conflict?.serverDoc
        ? computeRevisionDiff(draftMarkdown, reviewState.conflict.serverDoc.contentMarkdown)
        : null;

      return createElement(DocumentReviewPanels, {
        doc,
        isReadOnly: false,
        conflict: {
          active: Boolean(reviewState.conflict),
          serverDoc: reviewState.conflict?.serverDoc ?? null,
          diff: conflictDiff,
          savePending: saveMutation.isPending,
          onKeepMine: () => {
            if (!reviewState.conflict?.serverDoc) return;
            handleImmediateSave(latestDraftRef.current, reviewState.conflict.serverDoc.version);
          },
          onAcceptServer: () => undefined,
        },
        agentDiff: { open: false, latestRevision: null, onOpenHistoryReview: () => undefined },
        quietNotice: {
          visible: false,
          latestRevision: null,
          undoPending: false,
          undoConflict: null,
          onToggleDiff: () => undefined,
          onUndoBatch: () => undefined,
          onForceUndoBatch: () => undefined,
          onDismissUndoConflict: () => undefined,
          onMarkRead: () => undefined,
        },
      });
    }

    const handle = await renderWithApp(createElement(Adv04Probe), {
      client,
      container: harness.container,
      queryClient,
    });
    try {
      // Subcase (a): real UI conflict banner + useDocumentSyncAndConflictActions -> Keep mine overwrites to v3.
      act(() => {
        api!.triggerConflict(serverV2, "local-overwrite-v1");
      });
      const keepMineBtn = await waitForCondition(() => {
        const banner = harness!.container.querySelector('[data-testid="document-conflict-banner"]');
        return banner
          ? ([...banner.querySelectorAll("button")].find((b) =>
              b.textContent?.includes(enUS.editor.conflictKeepMine),
            ) ?? null)
          : null;
      }, { label: "conflict banner rendered with keep mine action" });
      await act(async () => {
        await Promise.resolve();
      });
      expect(api!.getState().syncStatus).toBe("conflict");

      await act(async () => {
        keepMineBtn.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () =>
          api!.getState().conflict === null &&
          api!.getState().status === "saved" &&
          harness!.container.querySelector('[data-testid="document-conflict-banner"]') === null,
        { label: "overwrite save cleared conflict, banner, and flipped to saved" },
      );
      expect(lastUpdateExpectedVersion).toBe(2);
      expect(queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOCUMENT_ID))?.version).toBe(3);
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID)).toBeNull();
      expect(readConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID)).toBeNull();
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, OTHER_DOC_ID)?.contentMarkdown).toBe("other-doc-draft");
      expect(readStoredEmergencyArticleDraft(OTHER_WORKSPACE_SCOPE, DOCUMENT_ID)?.contentMarkdown).toBe("other-ws-draft");

      // Subcase (b): same-version conflict heal still clears conflict without requiring version > serverDoc.version.
      mode = "same_version_heal";
      writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
        documentId: DOCUMENT_ID,
        baseVersion: 2,
        cleanMarkdown: "remote-v2",
        contentMarkdown: "local-same-content",
        updatedAt: "2026-12-20T00:00:02.000Z",
      });
      writeConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, {
        documentId: DOCUMENT_ID,
        baseVersion: 2,
        serverDoc: serverV2,
        updatedAt: "2026-12-20T00:00:02.000Z",
      });
      act(() => {
        api!.triggerConflict(serverV2, "local-same-content");
      });
      const healKeepMine = await waitForCondition(() => {
        const banner = harness!.container.querySelector('[data-testid="document-conflict-banner"]');
        return banner
          ? ([...banner.querySelectorAll("button")].find((b) =>
              b.textContent?.includes(enUS.editor.conflictKeepMine),
            ) ?? null)
          : null;
      }, { label: "same-version conflict banner rendered" });
      await act(async () => {
        healKeepMine.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () => api!.getState().conflict === null && api!.getState().status === "saved",
        { label: "same-version heal resolved conflict without version bump" },
      );
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID)).toBeNull();
      expect(readConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID)).toBeNull();

      // Subcase (c): concurrent new draft typed while overwrite save is in flight survives ACK.
      mode = "deferred_v3";
      writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
        documentId: DOCUMENT_ID,
        baseVersion: 2,
        cleanMarkdown: "remote-v2",
        contentMarkdown: "overwrite-in-flight",
        updatedAt: "2026-12-20T00:00:03.000Z",
      });
      writeConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, {
        documentId: DOCUMENT_ID,
        baseVersion: 2,
        serverDoc: serverV2,
        updatedAt: "2026-12-20T00:00:03.000Z",
      });
      act(() => {
        api!.triggerConflict(serverV2, "overwrite-in-flight");
      });
      const deferredKeepMine = await waitForCondition(() => {
        const banner = harness!.container.querySelector('[data-testid="document-conflict-banner"]');
        return banner
          ? ([...banner.querySelectorAll("button")].find((b) =>
              b.textContent?.includes(enUS.editor.conflictKeepMine),
            ) ?? null)
          : null;
      }, { label: "deferred overwrite banner rendered" });
      await act(async () => {
        deferredKeepMine.click();
        await Promise.resolve();
      });
      await waitForCondition(() => releaseDeferred !== null, { label: "overwrite save in flight" });

      act(() => {
        api!.typeDraft("concurrent-new-draft");
      });
      writeStoredEmergencyArticleDraft(WORKSPACE_SCOPE, {
        documentId: DOCUMENT_ID,
        baseVersion: 2,
        cleanMarkdown: "remote-v2",
        contentMarkdown: "concurrent-new-draft",
        updatedAt: "2026-12-20T00:00:04.000Z",
      });
      await act(async () => {
        releaseDeferred?.();
        releaseDeferred = null;
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      expect(api!.getState().conflict).toBeNull();
      expect(harness.container.querySelector('[data-testid="document-conflict-banner"]')).toBeNull();
      expect(savedVersions).toContain(4);
      expect(api!.getState().docVersion).toBe(4);
      expect(api!.getState().draft).toBe("concurrent-new-draft");
      expect(api!.getState().isDirty).toBe(true);
      expect(api!.getState().status).toBe("unsaved");
      expect(readStoredEmergencyArticleDraft(WORKSPACE_SCOPE, DOCUMENT_ID)?.contentMarkdown).toBe(
        "concurrent-new-draft",
      );
      expect(readConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID)).not.toBeNull();

      // Subsequent autosave MUST no longer be blocked by the resolved conflict.
      mode = "follow_up_v5";
      const reqCountBeforeFollowUp = updateRequests.length;
      await act(async () => {
        api!.enableShortDebounce();
        await Promise.resolve();
      });
      act(() => {
        api!.typeDraft("concurrent-new-draft-followup");
      });
      await waitForCondition(
        () => updateRequests.length > reqCountBeforeFollowUp,
        { label: "subsequent autosave request sent after resolved conflict cleared" },
      );
      await waitForCondition(
        () => api!.getState().isDirty === false && api!.getState().status === "saved",
        { label: "subsequent autosave settled cleanly" },
      );
      expect(updateRequests.at(-1)).toEqual({
        expectedVersion: 4,
        contentMarkdown: "concurrent-new-draft-followup",
      });
    } finally {
      await handle.unmount();
    }
  });

  it("never lets an older pre-conflict save clear a newer conflict even if its returned version is higher", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_saved_conflict", locale: "en-US" });
    let releaseSave!: () => void;
    const serverV6 = makeTestDoc({ id: DOCUMENT_ID, version: 6, contentMarkdown: "older-save-v6" });
    const conflictV5 = makeTestDoc({ id: DOCUMENT_ID, version: 5, contentMarkdown: "newer-conflict-v5" });
    const client = createTestInkadeClient();
    client.documents.update = () =>
      new Promise<DocumentRecord>((resolve) => {
        releaseSave = () => resolve(serverV6);
      });

    let setConflictFromTest!: (next: DocumentConflictState | null) => void;
    const observed: { conflict: DocumentConflictState | null; status: string } = {
      conflict: null,
      status: "idle",
    };

    function HigherVersionRaceProbe() {
      const { t } = useInkadeTranslation();
      const reviewState = useDocumentReviewState();
      const [status, setStatus] = useState<DocumentAutosaveStatus>("idle");
      const latestDraftRef = useRef("draft-a");
      setConflictFromTest = reviewState.setConflict;
      observed.conflict = reviewState.conflict;
      observed.status = status;

      const { saveMutation } = useDocumentSaveAndOutlineMutations({
        t,
        documentId: DOCUMENT_ID,
        doc: makeTestDoc({ id: DOCUMENT_ID, version: 1, contentMarkdown: "base" }),
        splitDocId: null,
        conflictRef: reviewState.conflictRef,
        latestDraftRef,
        setConflict: reviewState.setConflict,
        setIsDirty: () => undefined,
        setAutosaveStatus: setStatus,
      });

      return createElement(
        "button",
        {
          "data-testid": "start-old-save",
          onClick: () =>
            saveMutation.mutate({
              targetDocId: DOCUMENT_ID,
              markdown: "draft-a",
              expectedVersion: 1,
              silent: true,
            }),
        },
        "save",
      );
    }

    const handle = await renderWithApp(createElement(HigherVersionRaceProbe), {
      client,
      container: harness.container,
      queryClient: createTestQueryClient(),
    });
    try {
      await act(async () => {
        harness!.container.querySelector<HTMLButtonElement>('[data-testid="start-old-save"]')!.click();
        await Promise.resolve();
      });
      await waitForCondition(() => typeof releaseSave === "function", { label: "old save in flight" });

      act(() => {
        setConflictFromTest({ serverDoc: conflictV5 });
      });
      await act(async () => {
        releaseSave();
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
      expect(observed.conflict).not.toBeNull();
      expect(observed.conflict?.serverDoc?.version).toBe(5);
      expect(observed.status).not.toBe("saved");
    } finally {
      await handle.unmount();
    }
  });

  it("preserves another owner's conflicted emergency draft marker when clearing", () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_saved_conflict", locale: "en-US" });
    const doc = makeTestDoc({ id: DOCUMENT_ID, version: 2 });
    writeConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      serverDoc: doc,
      updatedAt: "2026-12-20T00:00:00.000Z",
      ownerKey: "tok:owner-a",
    });

    clearConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID, "tok:owner-b");
    window.localStorage.setItem("inkade:auth-token", "owner-a-secret");
    // Read under owner-a context: verify marker is still present after owner-b attempted clear.
    const raw = window.localStorage.getItem(
      `inkade:doc-emergency-conflict:v1:${WORKSPACE_SCOPE}:${DOCUMENT_ID}`,
    );
    expect(raw).not.toBeNull();
    const parsedMarker: unknown = JSON.parse(raw ?? "{}");
    expect(parsedMarker).toMatchObject({ ownerKey: "tok:owner-a" });

    clearConflictedEmergencyDraftMarker(WORKSPACE_SCOPE, DOCUMENT_ID, "tok:owner-a");
    expect(
      window.localStorage.getItem(
        `inkade:doc-emergency-conflict:v1:${WORKSPACE_SCOPE}:${DOCUMENT_ID}`,
      ),
    ).toBeNull();
  });

  it("F-P2-18: isolates emergency article drafts across two workspaces on the same baseUrl", () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_saved_conflict", locale: "en-US" });
    const scopeA = `${WORKSPACE_SCOPE}@@ws=ws_alpha`;
    const scopeB = `${WORKSPACE_SCOPE}@@ws=ws_beta`;
    writeStoredEmergencyArticleDraft(scopeA, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      cleanMarkdown: "base",
      contentMarkdown: "alpha-body",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    writeStoredEmergencyArticleDraft(scopeB, {
      documentId: DOCUMENT_ID,
      baseVersion: 1,
      cleanMarkdown: "base",
      contentMarkdown: "beta-body",
      updatedAt: "2026-12-20T00:00:00.000Z",
    });
    expect(readStoredEmergencyArticleDraft(scopeA, DOCUMENT_ID)?.contentMarkdown).toBe("alpha-body");
    expect(readStoredEmergencyArticleDraft(scopeB, DOCUMENT_ID)?.contentMarkdown).toBe("beta-body");
  });

  it("C-P1-26: waits for in-flight SyncEngine push before REST PATCH and heals equivalent self-409 without throwing", async () => {
    const events: string[] = [];
    let listeners: Array<(state: { inFlightCount: number; phase: string }) => void> = [];
    let engineState = { inFlightCount: 1, phase: "syncing" };
    const fakeEngine = {
      getState: () => engineState,
      subscribe: (listener: (state: { inFlightCount: number; phase: string }) => void) => {
        listeners.push(listener);
        return () => {
          listeners = listeners.filter((l) => l !== listener);
        };
      },
    } as Parameters<typeof saveDocumentContentWithConflictHeal>[0]["engine"];

    const serverV2 = makeTestDoc({
      id: DOCUMENT_ID,
      version: 2,
      contentMarkdown: "# Saved\n\nself-pushed-body",
    });
    const client = createTestInkadeClient((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (method === "PATCH" && url.includes(`/api/v1/documents/${DOCUMENT_ID}`)) {
        events.push("patch");
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: "VERSION_CONFLICT",
                message: "version conflict",
              },
            }),
            { status: 409, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (method === "GET" && url.includes(`/api/v1/documents/${DOCUMENT_ID}`)) {
        events.push("get");
        return Promise.resolve(
          new Response(JSON.stringify({ document: serverV2 }), {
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

    const healPromise = saveDocumentContentWithConflictHeal({
      client,
      engine: fakeEngine,
      payload: {
        targetDocId: DOCUMENT_ID,
        markdown: "# Saved\n\nself-pushed-body",
        expectedVersion: 1,
        baseCleanMarkdown: "# Saved\n\nold-body",
      },
      runLocalFirst: () => Promise.resolve(null),
      conflictLatestDocMap: new WeakMap(),
    });

    await Promise.resolve();
    expect(events).toEqual([]);
    engineState = { inFlightCount: 0, phase: "idle" };
    events.push("push-settled");
    for (const listener of [...listeners]) listener(engineState);

    const resolved = await healPromise;
    expect(events).toEqual(["push-settled", "patch", "get"]);
    expect(resolved.version).toBe(2);
  });
});
