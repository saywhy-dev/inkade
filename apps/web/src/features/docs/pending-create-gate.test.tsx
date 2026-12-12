import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, type DocumentId, type DocumentRecord } from "@inkade/core";
import { inkadeQueryKeys, InkadeApiError } from "@inkade/sdk";
import {
  clearPendingCreate,
  markPendingCreate,
  resetPendingCreateForTests,
  SyncEngineProvider,
} from "@inkade/sdk/react";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { EmbeddedDocumentBacklinks } from "./EmbeddedDocumentBacklinks.tsx";
import { useDocumentPdfStudy } from "./useDocumentPdfStudy.ts";
import { useDocumentSecondaryQueries } from "./useDocumentSecondaryQueries.ts";

const SECONDARY_KINDS = [
  "related",
  "backlinks",
  "unlinkedMentions",
  "pdfAsset",
  "threads",
  "comments",
  "revisions",
] as const;
type SecondaryKind = (typeof SECONDARY_KINDS)[number];
type CallLog = Record<SecondaryKind, string[]>;

function emptyLog(): CallLog {
  return {
    related: [], backlinks: [], unlinkedMentions: [], pdfAsset: [],
    threads: [], comments: [], revisions: [],
  };
}

function createSecondarySpyClient(log: CallLog, options: { readonly reject404?: boolean } = {}) {
  const client = createTestInkadeClient();
  const record = <T,>(kind: SecondaryKind, value: T): Promise<T> => {
    log[kind].push(new Date().toISOString());
    if (options.reject404) {
      return Promise.reject(
        new InkadeApiError(404, "NOT_FOUND", `${kind} not found`, {}),
      );
    }
    return Promise.resolve(value);
  };
  client.documents.related = () => record("related", []);
  client.documents.listBacklinks = () => record("backlinks", []);
  client.documents.unlinkedMentions = () => record("unlinkedMentions", []);
  client.documents.listRevisions = () => record("revisions", []);
  client.pdf.getByDocument = () => record("pdfAsset", { asset: null });
  client.threadBindings.list = () => record("threads", []);
  client.comments.list = () => record("comments", []);
  client.documents.get = (id) =>
    Promise.resolve(makeTestDoc({ id, spaceId: asSpaceId("spc_research") }));
  client.documents.list = () => Promise.resolve([]);
  client.attachments.list = () => Promise.resolve([]);
  return client;
}

function createSyncHarness(namespace: string) {
  const replicaStore = new MemoryReplicaStore(namespace);
  const outboxStore = new MemoryOutboxStore(namespace);
  const engine = new SyncEngine({
    namespace,
    replicaStore,
    outboxStore,
    transport: createSdkSyncTransport(createTestInkadeClient()),
    initialOnline: true,
    localDebounceMs: 250,
  });
  return { engine, replicaStore, outboxStore };
}

function createProbeRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const children = ["/docs/$docId"].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  return createRouter({
    routeTree: rootRoute.addChildren(children),
    history: createMemoryHistory({ initialEntries: ["/docs/doc_pending_701"] }),
  });
}

async function seedDocument(
  outboxStore: MemoryOutboxStore,
  replicaStore: MemoryReplicaStore,
  doc: DocumentRecord,
  syncSeq: number,
): Promise<void> {
  await outboxStore.enqueue({
    mutationId: `mut_${doc.id}`,
    clientId: "client_test",
    clientSeq: 1,
    partitionKey: "document",
    dependsOn: [],
    op: { kind: "document.create", entityId: doc.id, input: { spaceId: doc.spaceId, kind: doc.kind, title: doc.title } },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  await replicaStore.applyEntriesMonotonic([
    {
      key: `document:${doc.id}`,
      entityType: "document",
      entityId: doc.id,
      spaceId: doc.spaceId,
      scopeRootType: "document",
      scopeRootId: doc.id,
      syncSeq,
      version: 1,
      updatedAt: doc.updatedAt,
      data: doc,
    },
  ]);
}

describe("P2-22 pending-create gate keeps seven secondary remote queries at zero before confirmation", () => {
  let harness: WebDomHarness | null = null;
  let engine: SyncEngine | null = null;

  afterEach(async () => {
    if (engine) {
      await engine.stop().catch(() => undefined);
      engine = null;
    }
    resetPendingCreateForTests();
    harness?.cleanup();
    harness = null;
  });

  it("sends zero secondary requests while document.create is unconfirmed, then loads all seven after confirmation", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docId = asDocumentId("doc_pending_701");
    const doc: DocumentRecord = makeTestDoc({
      id: docId,
      spaceId: asSpaceId("spc_research"),
      title: "Pending doc",
    });
    const log = emptyLog();
    const client = createSecondarySpyClient(log);
    const { engine: testEngine, replicaStore, outboxStore } = createSyncHarness("ns_p2_22_gate");
    engine = testEngine;
    await seedDocument(outboxStore, replicaStore, doc, 0);
    markPendingCreate(docId);

    let secondary!: ReturnType<typeof useDocumentSecondaryQueries>;
    function Probe(): React.ReactElement {
      secondary = useDocumentSecondaryQueries({
        documentId: docId,
        draftDoc: doc,
        today: "2026-12-12",
        isReadOnly: false,
        viewModeOverride: "read",
        showAgentDiff: false,
        shareOpen: false,
        spacesProp: [],
        workspaceDocsProp: [],
      });
      useDocumentPdfStudy({ documentId: docId });
      return (
        <div>
          <div data-testid="probe">{secondary.doc?.title ?? "loading"}</div>
          <EmbeddedDocumentBacklinks
            doc={doc}
            isReadOnly={false}
            onNavigate={() => undefined}
            spaces={[]}
            workspaceDocs={[]}
          />
        </div>
      );
    }

    const router = createProbeRouter(<Probe />);
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(["inkade", "document", docId], doc);
    const handle = await renderWithApp(
      <SyncEngineProvider engine={testEngine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <RouterProvider router={router} />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient },
    );

    try {
      await waitForCondition(() => (harness!.container.textContent?.includes("Pending doc") ? true : null), {
        label: "local optimistic document rendered",
      });
      await new Promise((resolve) => setTimeout(resolve, 120));
      const before = SECONDARY_KINDS.map((kind) => `${kind}:${log[kind].length}`).join(", ");
      expect(before).toBe(SECONDARY_KINDS.map((kind) => `${kind}:0`).join(", "));

      // Remote confirmation: create mutation settled, replica row carries a server syncSeq.
      await outboxStore.runAtomicOutboxTx(async (tx) => {
        await tx.deleteMutation(`mut_${docId}`);
      });
      await replicaStore.applyEntriesMonotonic([
        {
          key: `document:${docId}`,
          entityType: "document",
          entityId: docId,
          spaceId: doc.spaceId,
          scopeRootType: "document",
          scopeRootId: docId,
          syncSeq: 12,
          version: 2,
          updatedAt: doc.updatedAt,
          data: doc,
        },
      ]);
      clearPendingCreate(docId);

      await waitForCondition(
        () => (["pdfAsset", "threads", "comments", "revisions"].every((kind) => log[kind as SecondaryKind].length > 0) ? true : null),
        { label: "secondary queries load after confirmation" },
      );
      // Collapsed disclosure stays on demand: open it to issue backlinks/unlinked/related.
      const trigger = await waitForCondition(
        () => harness!.container.querySelector<HTMLElement>('[data-testid="embedded-document-backlinks"] button'),
        { label: "backlinks disclosure trigger" },
      );
      act(() => {
        trigger.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      await waitForCondition(
        () => (["backlinks", "unlinkedMentions"].every((kind) => log[kind as SecondaryKind].length > 0) ? true : null),
        { label: "collapsed backlinks load on demand" },
      );
      expect(SECONDARY_KINDS.every((kind) => log[kind].length > 0)).toBe(true);
    } finally {
      clearPendingCreate(docId);
      await handle.unmount();
    }
  });


  it("drops pending document queries when the reader switches to another document", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docA = asDocumentId("doc_switch_a");
    const docB = asDocumentId("doc_switch_b");
    const log = emptyLog();
    const client = createSecondarySpyClient(log);
    const { engine: testEngine, replicaStore, outboxStore } = createSyncHarness("ns_p2_22_switch");
    engine = testEngine;
    const docARecord = makeTestDoc({ id: docA, spaceId: asSpaceId("spc_research") });
    const docBRecord = makeTestDoc({ id: docB, spaceId: asSpaceId("spc_research") });
    await seedDocument(outboxStore, replicaStore, docARecord, 0);
    markPendingCreate(docA);
    const queryClient = createTestQueryClient();

    function Probe({ docId, record }: { readonly docId: DocumentId; readonly record: DocumentRecord }): React.ReactElement {
      useDocumentSecondaryQueries({
        documentId: docId,
        draftDoc: record,
        today: "2026-12-12",
        isReadOnly: false,
        viewModeOverride: "read",
        showAgentDiff: false,
        shareOpen: false,
        spacesProp: [],
        workspaceDocsProp: [],
      });
      return <div data-testid="probe">{docId}</div>;
    }
    let switchDoc: (id: DocumentId) => void = () => undefined;
    function Host(): React.ReactElement {
      const [active, setActive] = useState<DocumentId>(docA);
      switchDoc = setActive;
      return active === docA
        ? <Probe docId={docA} record={docARecord} />
        : <Probe docId={docB} record={docBRecord} />;
    }
    const router = createProbeRouter(<Host />);
    const handle = await renderWithApp(
      <SyncEngineProvider engine={testEngine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <RouterProvider router={router} />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient },
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(log.comments.length).toBe(0);
      expect(log.revisions.length).toBe(0);

      act(() => switchDoc(docB));
      await waitForCondition(
        () => (log.comments.length > 0 && log.revisions.length > 0 ? true : null),
        { label: "confirmed document B loads secondaries" },
      );
      // Document A never loaded, and B's payloads never land in A's query keys.
      expect(queryClient.getQueryData(inkadeQueryKeys.entityComments({ targetType: "document", targetId: docA, limit: 200 }))).toBeUndefined();
      expect(queryClient.getQueryData(inkadeQueryKeys.revisions(docA))).toBeUndefined();
      expect(queryClient.getQueryData(inkadeQueryKeys.revisions(docB))).not.toBeUndefined();
    } finally {
      await handle.unmount();
    }
  });

  it("keeps real 404s visible for documents that are not pending create", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docId = asDocumentId("doc_real_404");
    const doc = makeTestDoc({ id: docId, spaceId: asSpaceId("spc_research") });
    const log = emptyLog();
    const client = createSecondarySpyClient(log, { reject404: true });
    const { engine: testEngine, replicaStore, outboxStore } = createSyncHarness("ns_p2_22_404");
    engine = testEngine;
    clearPendingCreate(docId);

    function Probe(): React.ReactElement {
      useDocumentSecondaryQueries({
        documentId: docId,
        draftDoc: doc,
        today: "2026-12-12",
        isReadOnly: false,
        viewModeOverride: "read",
        showAgentDiff: false,
        shareOpen: false,
        spacesProp: [],
        workspaceDocsProp: [],
      });
      return <div data-testid="probe">404 probe</div>;
    }
    const router = createProbeRouter(<Probe />);
    const handle = await renderWithApp(
      <SyncEngineProvider engine={testEngine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <RouterProvider router={router} />
      </SyncEngineProvider>,
      { container: harness.container, client },
    );
    try {
      await waitForCondition(
        () => (log.revisions.length > 0 && log.comments.length > 0 ? true : null),
        { label: "secondary requests issued for a non-pending document" },
      );
      expect(log.revisions.length).toBeGreaterThan(0);
      expect(log.comments.length).toBeGreaterThan(0);
    } finally {
      await handle.unmount();
    }
  });
});
