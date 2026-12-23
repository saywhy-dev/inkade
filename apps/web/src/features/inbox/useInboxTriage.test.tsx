import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asApiTokenId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS,
  ENTITY_TYPE_MANIFEST_HASH,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type BatchRollbackResult,
  type DocumentRecord,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { t } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { createActiveEditorRebaseRegistry, SyncEngineProvider } from "@inkade/client-runtime";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import { toastManager } from "@inkade/ui";
import { act, useRef } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import { inkadeNotifier } from "../shell/notifier.ts";
import {
  executeBatchArchiveDocs,
  executeBatchRestoreDocs,
  PartialBatchTriageError,
} from "./useArchiveClipsMutation.ts";
import { InboxQueuePane } from "./InboxQueuePane.tsx";
import { InboxView } from "./InboxView.tsx";
import { useBriefingJobs } from "./useBriefingJobs.ts";
import { useInboxSources } from "./useInboxSources.ts";
import { resolveDefaultInboxTab, useInboxTriage } from "./useInboxTriage.ts";

function makeClip(id: string, title: string, snoozedUntil: string | null = null): DocumentRecord {
  return makeTestDoc({
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    title,
    slug: id,
    contentMarkdown: title,
    contentText: title,
    excerpt: title,
    properties: null,
    triage: snoozedUntil ? { archived: false, snoozedUntil, markedUnread: false, noteMarkdown: null } : null,
    createdAt: "2026-12-04T08:00:00.000Z",
    updatedAt: "2026-12-04T09:00:00.000Z",
  });
}

function makeInboxSpace(id = "spc_inbox", name = "Inbox", slug = "inbox"): Space {
  return makeTestSpace({
    id: asSpaceId(id),
    workspaceId: asWorkspaceId("ws_1"),
    name,
    slug,
    icon: "inbox",
    color: "slate",
    defaultKind: "clip",
  });
}

function createInboxMockFetch(overrides?: {
  readonly docsById?: Readonly<Record<string, DocumentRecord>>;
  readonly failQueue?: () => boolean;
  readonly spaces?: readonly Space[];
}): (input: RequestInfo | URL) => Promise<Response> {
  return (input) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("/whoami")) {
      return Promise.resolve(
        new Response(JSON.stringify({ scope: { permission: "admin", spaceIds: "*" } }), {
          status: 200,
        }),
      );
    }
    if (url.includes("/spaces") && overrides?.spaces) {
      return Promise.resolve(
        new Response(JSON.stringify({ spaces: overrides.spaces }), { status: 200 }),
      );
    }
    if (overrides?.docsById) {
      for (const [docId, doc] of Object.entries(overrides.docsById)) {
        if (url.includes(`/documents/${docId}`)) {
          return Promise.resolve(new Response(JSON.stringify({ document: doc }), { status: 200 }));
        }
      }
    }
    if (
      overrides?.failQueue?.() &&
      (url.includes("/api/v1/documents") ||
        url.includes("/thread-bindings") ||
        url.includes("/briefings/runs"))
    ) {
      return Promise.resolve(
        new Response(JSON.stringify({ error: "Internal Server Error" }), { status: 500 }),
      );
    }
    if (url.includes("/api/v1/documents")) {
      return Promise.resolve(
        new Response(JSON.stringify({ documents: [], total: 0, hasMore: false }), { status: 200 }),
      );
    }
    if (url.includes("/briefings/jobs")) {
      return Promise.resolve(
        new Response(JSON.stringify({ jobs: [], presets: [] }), { status: 200 }),
      );
    }
    if (url.includes("/briefings/runs")) {
      return Promise.resolve(new Response(JSON.stringify({ runs: [] }), { status: 200 }));
    }
    if (url.includes("/audit-logs/batches")) {
      return Promise.resolve(new Response(JSON.stringify({ batches: [] }), { status: 200 }));
    }
    if (url.includes("/thread-bindings")) {
      return Promise.resolve(new Response(JSON.stringify({ bindings: [] }), { status: 200 }));
    }
    if (url.includes("/tokens")) {
      return Promise.resolve(new Response(JSON.stringify({ tokens: [] }), { status: 200 }));
    }
    if (url.includes("/workspace/summary")) {
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    }
    return Promise.resolve(new Response("[]", { status: 200 }));
  };
}

describe("useInboxTriage selection race & snooze clock", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("removes vars.itemId instead of newly selected item when archive resolves after switching selection", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeInboxSpace();
    const researchSpace = makeInboxSpace("spc_research", "Research", "research");
    const doc1 = makeClip("doc_clip_1", "Clip One");
    const doc2 = makeClip("doc_clip_2", "Clip Two");

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: {
        permission: "admin",
        spaceIds: "*",
        tagAllowlist: "*",
        denyHardDelete: false,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace, researchSpace]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc1, doc2]);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
    queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

    let resolveArchive!: (doc: DocumentRecord) => void;
    const client = createTestInkadeClient(
      createInboxMockFetch({ docsById: { doc_clip_1: doc1, doc_clip_2: doc2 } }),
    );
    client.documents.update = () =>
      new Promise<DocumentRecord>((resolve) => {
        resolveArchive = resolve;
      });

    let latestTriage!: ReturnType<typeof useInboxTriage>;

    function Harness() {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      latestTriage = useInboxTriage({
        initialTab: "clips",
        initialItemId: "clip:doc_clip_1",
        scrollToIndexRef,
      });
      return <div />;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      expect(latestTriage.selectedItemId).toBe("clip:doc_clip_1");

      // Start archiving clip 1
      await act(async () => {
        latestTriage.archiveOutMutation.mutate(doc1);
        await Promise.resolve();
      });

      // Before archive resolves, user switches selection to clip 2
      act(() => {
        latestTriage.setSelectedItemId("clip:doc_clip_2");
      });
      expect(latestTriage.selectedItemId).toBe("clip:doc_clip_2");

      // Archive for doc_clip_1 finishes
      await act(async () => {
        resolveArchive({
          ...doc1,
          spaceId: researchSpace.id,
          triage: { archived: true, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      // Must animate-exit clip:doc_clip_1 (NOT clip:doc_clip_2) and keep clip:doc_clip_2 selected!
      expect(latestTriage.exitingItemIds.has("clip:doc_clip_1")).toBe(true);
      expect(latestTriage.exitingItemIds.has("clip:doc_clip_2")).toBe(false);
      expect(latestTriage.selectedItemId).toBe("clip:doc_clip_2");
    } finally {
      await handle.unmount();
    }
  });

  it("resurfaces snoozed documents automatically when the snooze clock ticks past snoozedUntil", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let currentNow = Date.parse("2026-12-04T10:00:00.000Z");
    const clockNow = () => currentNow;

    const inboxSpace = makeInboxSpace();
    const snoozedClip = makeClip("doc_snoozed", "Snoozed Clip", "2026-12-04T10:00:30.000Z");

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: {
        permission: "admin",
        spaceIds: "*",
        tagAllowlist: "*",
        denyHardDelete: false,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [snoozedClip]);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
    queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

    const client = createTestInkadeClient(createInboxMockFetch());

    let latestTriage!: ReturnType<typeof useInboxTriage>;
    function Harness() {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      latestTriage = useInboxTriage({
        initialTab: "clips",
        scrollToIndexRef,
        clockNow,
        snoozeCheckIntervalMs: 5,
      });
      return <div />;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      expect(latestTriage.snoozedItems.length).toBe(1);
      expect(latestTriage.unifiedItems.length).toBe(0);

      // Advance clock past snoozedUntil and wait for scheduled interval tick
      currentNow = Date.parse("2026-12-04T10:01:00.000Z");
      await waitForCondition(
        () =>
          latestTriage.snoozedItems.length === 0 &&
          latestTriage.unifiedItems.some((item) => item.id === "clip:doc_snoozed"),
        { label: "snoozed clip resurfaced after clock tick" },
      );

      expect(latestTriage.snoozedItems.length).toBe(0);
      expect(latestTriage.unifiedItems.some((item) => item.id === "clip:doc_snoozed")).toBe(true);
    } finally {
      await handle.unmount();
    }
  });
});

describe("Inbox & Briefings rollback, error states & mutation compensation", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("never shows success toast when briefing/inbox batch rollback has conflicts or 0 rolledBackCount", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toastCalls: Array<{ type?: string | undefined; title?: unknown }> = [];
    const origAdd = toastManager.add.bind(toastManager);
    toastManager.add = ((opts: Parameters<typeof toastManager.add>[0]) => {
      toastCalls.push({ type: opts.type, title: opts.title });
      return origAdd(opts);
    }) as typeof toastManager.add;

    const batchId = asAuditBatchId("bat_test_1");
    let nextRollbackResult: BatchRollbackResult = {
      batchId,
      rolledBackCount: 0,
      skippedAlreadyReversedCount: 0,
      conflicts: [
        {
          target: { entityType: "document", entityId: "doc_c1" },
          targetTitle: "Edited Note",
          conflictReason: "Human edited after batch",
          conflictingAuditIds: [asAuditLogId("aud_1")],
          latestHumanEditAt: "2026-12-04T11:00:00.000Z",
        },
      ],
      items: [],
    };

    const client = createTestInkadeClient(createInboxMockFetch());
    client.auditLogs.rollbackBatch = () => Promise.resolve(nextRollbackResult);

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: {
        permission: "admin",
        spaceIds: "*",
        tagAllowlist: "*",
        denyHardDelete: false,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), []);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
    queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingJobs(), { jobs: [], presets: [] });
    queryClient.setQueryData(inkadeQueryKeys.contextPacks(), []);

    let briefingsState!: ReturnType<typeof useBriefingJobs>;
    let triageState!: ReturnType<typeof useInboxTriage>;

    function Harness() {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      briefingsState = useBriefingJobs();
      triageState = useInboxTriage({ scrollToIndexRef });
      return <div />;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // 1. rolledBackCount === 0 && conflicts.length > 0 -> error toast, never success
      await act(async () => {
        await briefingsState.handleUndoBatch(batchId);
      });
      expect(toastCalls[0]?.type).toBe("error");
      expect(toastCalls.some((c) => c.type === "success")).toBe(false);

      // 2. rolledBackCount > 0 && conflicts.length > 0 -> warning toast, never success
      toastCalls.length = 0;
      nextRollbackResult = { ...nextRollbackResult, rolledBackCount: 2 };
      await act(async () => {
        await briefingsState.handleUndoBatch(batchId);
      });
      expect(toastCalls[0]?.type).toBe("warning");
      expect(toastCalls.some((c) => c.type === "success")).toBe(false);

      // 3. rolledBackCount === 0 && conflicts.length === 0 -> info toast, never success
      toastCalls.length = 0;
      nextRollbackResult = {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount: 3,
        conflicts: [],
        items: [],
      };
      await act(async () => {
        await briefingsState.handleUndoBatch(batchId);
      });
      expect(toastCalls[0]?.type).toBe("info");
      expect(toastCalls.some((c) => c.type === "success")).toBe(false);

      // 4. force: true on Inbox undoBatchMutation with 0 rolled back and conflicts -> error toast
      toastCalls.length = 0;
      nextRollbackResult = {
        batchId,
        rolledBackCount: 0,
        skippedAlreadyReversedCount: 0,
        conflicts: [
          {
            target: { entityType: "document", entityId: "doc_c1" },
            targetTitle: "Edited Note",
            conflictReason: "Locked",
            conflictingAuditIds: [asAuditLogId("aud_2")],
            latestHumanEditAt: "2026-12-04T11:00:00.000Z",
          },
        ],
        items: [],
      };
      await act(async () => {
        await triageState.undoBatchMutation.mutateAsync({ batchId, force: true });
      });
      expect(toastCalls[0]?.type).toBe("error");
      expect(toastCalls.some((c) => c.type === "success")).toBe(false);

      // 5. Clean rollback (conflicts === 0 && rolledBackCount > 0) -> success toast
      toastCalls.length = 0;
      nextRollbackResult = {
        batchId,
        rolledBackCount: 2,
        skippedAlreadyReversedCount: 0,
        conflicts: [],
        items: [],
      };
      await act(async () => {
        await briefingsState.handleUndoBatch(batchId);
      });
      expect(toastCalls[0]?.type).toBe("success");
    } finally {
      toastManager.add = origAdd;
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("blocks false Inbox Zero when docs/threadBindings/briefingRuns return HTTP 500 and renders retry alert", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeInboxSpace();

    let failQueueEndpoint = true;
    const client = createTestInkadeClient(
      createInboxMockFetch({
        spaces: [inboxSpace],
        failQueue: () => failQueueEndpoint,
      }),
    );

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: {
        permission: "admin",
        spaceIds: "*",
        tagAllowlist: "*",
        denyHardDelete: false,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace]);

    let latestTriage!: ReturnType<typeof useInboxTriage>;
    function TriageProbe() {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      latestTriage = useInboxTriage({ scrollToIndexRef });
      return null;
    }

    const handle = await renderWithApp(
      <>
        <TriageProbe />
        <InboxView />
      </>,
      { container: harness.container, client, queryClient },
    );

    try {
      const container = harness.container;
      await waitForCondition(() => latestTriage.isQueueSourcesError, {
        label: "inbox queue sources error state",
      });

      expect(latestTriage.isQueueSourcesError).toBe(true);
      expect(latestTriage.isEmptyInboxZero).toBe(false);
      expect(container.textContent).not.toContain("Inbox Zero");
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Failed to load Inbox",
      );

      // Clicking Retry in InboxView refetches failed queries and recovers when server returns 200
      failQueueEndpoint = false;
      const viewRetryBtn = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Retry"),
      );
      expect(viewRetryBtn).toBeDefined();
      act(() => {
        viewRetryBtn!.click();
      });
      await waitForCondition(() => !latestTriage.isQueueSourcesError, {
        label: "inbox recovered after retry",
      });

      expect(latestTriage.isQueueSourcesError).toBe(false);
      expect(latestTriage.isEmptyInboxZero).toBe(true);
      expect(container.textContent).toContain("Inbox Zero");

      // Also verify standalone InboxQueuePane blocks Inbox Zero when isError is true
      let retriedStandalone = false;
      const paneScrollRef = { current: null };
      await handle.rerender(
        <InboxQueuePane
          activeTab="exceptions"
          exitingItemIds={new Set()}
          filterText=""
          filteredItems={[]}
          isError
          isLoading={false}
          onChangeFilterText={() => {}}
          onChangeTab={() => {}}
          onRetry={() => {
            retriedStandalone = true;
          }}
          onSelectItem={() => {}}
          scrollToIndexRef={paneScrollRef}
          selectedItemId={null}
          snoozedCount={0}
          tabCounts={{ all: 0, exceptions: 0, digest: 0, clips: 0, snoozed: 0 }}
        />,
      );

      expect(container.textContent).not.toContain("Inbox Zero");
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        "Failed to load Inbox",
      );
      const retryBtn = Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Retry"),
      );
      expect(retryBtn).toBeDefined();
      act(() => {
        retryBtn!.click();
      });
      expect(retriedStandalone).toBe(true);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("compensates committed updates in clearReadMutation and orphan article in convertToArticleMutation", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeInboxSpace();
    const researchSpace = makeInboxSpace("spc_research", "Research", "research");
    const doc1 = makeClip("doc_read_1", "Read Clip One");
    const doc2 = makeClip("doc_read_2", "Read Clip Two");

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: {
        permission: "admin",
        spaceIds: "*",
        tagAllowlist: "*",
        denyHardDelete: false,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace, researchSpace]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc1, doc2]);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
    queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

    const batchTriageCalls: Array<unknown> = [];
    const deleteCalls: Array<{ id: string; hard?: boolean | undefined }> = [];
    const trashCalls: string[] = [];
    let invalidateSpyCount = 0;

    const client = createTestInkadeClient(createInboxMockFetch());
    client.documents.batchTriage = (input) => {
      batchTriageCalls.push(input);
      return Promise.reject(new Error("Atomic batch triage rejected"));
    };
    client.documents.create = (input) =>
      Promise.resolve({
        ...doc1,
        id: asDocumentId("doc_orphan_article"),
        kind: "article",
        spaceId: input.spaceId,
        title: input.title ?? "",
      });
    client.documents.trash = (id) => {
      trashCalls.push(id);
      if (id === doc1.id) return Promise.reject(new Error("Trash source clip failed"));
      return Promise.resolve({ ...doc1, id, trashedAt: "2026-12-04T12:00:00.000Z" });
    };
    client.documents.delete = (id, opts) => {
      deleteCalls.push({ id, hard: opts?.hard });
      return Promise.resolve({ deleted: true, id });
    };

    const origInvalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (...args: Parameters<typeof origInvalidate>) => {
      invalidateSpyCount += 1;
      return origInvalidate(...args);
    };

    let latestTriage!: ReturnType<typeof useInboxTriage>;
    function Harness() {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      latestTriage = useInboxTriage({ initialTab: "clips", scrollToIndexRef });
      return null;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      // 1. clearReadMutation submits a single atomic batchTriage request without touching spaceId or markedUnread
      let clearReadRejected = false;
      await act(async () => {
        try {
          await latestTriage.clearReadMutation.mutateAsync();
        } catch {
          clearReadRejected = true;
        }
      });
      expect(clearReadRejected).toBe(true);
      expect(batchTriageCalls).toEqual([
        {
          documentIds: [doc1.id, doc2.id],
          expectedVersions: { [doc1.id]: doc1.version, [doc2.id]: doc2.version },
          triage: { archived: true },
        },
      ]);

      // 2. convertToArticleMutation fails on trash(doc1) -> compensates orphan article via reversible trash only (no hard delete)
      const invBeforeConvert = invalidateSpyCount;
      let convertRejected = false;
      await act(async () => {
        try {
          await latestTriage.convertToArticleMutation.mutateAsync(doc1);
        } catch {
          convertRejected = true;
        }
      });
      expect(convertRejected).toBe(true);
      expect(deleteCalls).toEqual([]);
      expect(trashCalls).toEqual([doc1.id, "doc_orphan_article"]);
      expect(invalidateSpyCount).toBeGreaterThan(invBeforeConvert);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("restores clearReadMutation online in one batchTriage call instead of per-document patches", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeInboxSpace();
    const doc1 = makeClip("doc_clear_1", "Read Clip One");
    const doc2 = makeClip("doc_clear_2", "Read Clip Two");

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: {
        permission: "admin",
        spaceIds: "*",
        tagAllowlist: "*",
        denyHardDelete: false,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc1, doc2]);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
    queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

    const batchTriageCalls: Array<unknown> = [];
    const updateCalls: string[] = [];
    const baseFetch = createInboxMockFetch();
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/inbox/feed")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [],
              nextCursor: null,
              counts: { total: 0, unread: 0, triage: 0, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
            }),
            { status: 200 },
          ),
        );
      }
      return baseFetch(input);
    });
    client.documents.batchTriage = (input) => {
      batchTriageCalls.push(input);
      const archived = input.triage?.archived ?? false;
      const documents = [doc1, doc2]
        .filter((doc) => input.documentIds.includes(doc.id))
        .map((doc) => ({
          ...doc,
          triage: {
            archived,
            snoozedUntil: doc.triage?.snoozedUntil ?? null,
            markedUnread: doc.triage?.markedUnread ?? false,
            noteMarkdown: null,
          },
        }));
      return Promise.resolve({ documents, updatedCount: documents.length });
    };
    client.documents.update = (id) => {
      updateCalls.push(id);
      return Promise.reject(new Error("Undo must not issue per-document PATCH calls"));
    };

    const undoCalls: Array<{
      readonly title: string;
      readonly onUndo: () => Promise<void> | void;
    }> = [];
    const undoSpy = spyOn(inkadeNotifier, "withUndo").mockImplementation((options) => {
      undoCalls.push({ title: options.title, onUndo: options.onUndo });
    });

    let latestTriage!: ReturnType<typeof useInboxTriage>;
    function Harness() {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      latestTriage = useInboxTriage({ initialTab: "clips", scrollToIndexRef });
      return null;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await act(async () => {
        await latestTriage.clearReadMutation.mutateAsync();
      });
      expect(batchTriageCalls).toEqual([
        {
          documentIds: [doc1.id, doc2.id],
          expectedVersions: { [doc1.id]: doc1.version, [doc2.id]: doc2.version },
          triage: { archived: true },
        },
      ]);
      expect(undoCalls).toHaveLength(1);

      await act(async () => {
        await undoCalls[0]?.onUndo();
      });
      expect(batchTriageCalls).toEqual([
        {
          documentIds: [doc1.id, doc2.id],
          expectedVersions: { [doc1.id]: doc1.version, [doc2.id]: doc2.version },
          triage: { archived: true },
        },
        {
          documentIds: [doc1.id, doc2.id],
          expectedVersions: { [doc1.id]: doc1.version, [doc2.id]: doc2.version },
          triage: { archived: false },
        },
      ]);
      expect(updateCalls).toEqual([]);
    } finally {
      undoSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("lands on the first non-empty actionable bucket when exceptions are empty", () => {
    expect(
      resolveDefaultInboxTab("exceptions", { all: 1, exceptions: 0, digest: 0, clips: 1, snoozed: 0 }),
    ).toBe("clips");
    expect(
      resolveDefaultInboxTab("exceptions", { all: 1, exceptions: 0, digest: 1, clips: 0, snoozed: 0 }),
    ).toBe("digest");
    expect(
      resolveDefaultInboxTab("exceptions", { all: 2, exceptions: 1, digest: 0, clips: 1, snoozed: 0 }),
    ).toBe("exceptions");
    expect(
      resolveDefaultInboxTab("digest", { all: 2, exceptions: 0, digest: 1, clips: 1, snoozed: 0 }),
    ).toBe("digest");
    expect(
      resolveDefaultInboxTab("exceptions", { all: 0, exceptions: 0, digest: 0, clips: 0, snoozed: 0 }),
    ).toBe("exceptions");
  });

  it("syncs infinite inbox-feed cache immediately on toggleUnread/snooze/clearRead in SyncEngine mode with zero premature inbox-feed refetches", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeInboxSpace();
    const researchSpace = makeInboxSpace("spc_research", "Research", "research");
    const clipOne = makeClip("doc_inb_lf_1", "Snooze Clip One");
    const clipTwo = makeClip("doc_inb_lf_2", "Clear Read Clip Two");

    const replicaStore = new MemoryReplicaStore("ns_inbox_lf_reg");
    const outboxStore = new MemoryOutboxStore("ns_inbox_lf_reg");
    const nowIso = clipOne.updatedAt;
    await replicaStore.applyEntriesMonotonic([
      {
        key: `space:${inboxSpace.id}`,
        entityType: "space",
        entityId: inboxSpace.id,
        spaceId: inboxSpace.id,
        scopeRootType: "space",
        scopeRootId: inboxSpace.id,
        syncSeq: 1,
        version: 1,
        updatedAt: nowIso,
        data: inboxSpace,
      },
      {
        key: `document:${clipOne.id}`,
        entityType: "document",
        entityId: clipOne.id,
        spaceId: clipOne.spaceId,
        scopeRootType: "document",
        scopeRootId: clipOne.id,
        syncSeq: 2,
        version: 1,
        updatedAt: nowIso,
        data: clipOne,
      },
      {
        key: `document:${clipTwo.id}`,
        entityType: "document",
        entityId: clipTwo.id,
        spaceId: clipTwo.spaceId,
        scopeRootType: "document",
        scopeRootId: clipTwo.id,
        syncSeq: 3,
        version: 1,
        updatedAt: nowIso,
        data: clipTwo,
      },
    ]);

    const feedGetCalls: string[] = [];
    const baseFetch = createInboxMockFetch({ spaces: [inboxSpace, researchSpace] });
    const feedItem = (doc: DocumentRecord) => ({
      kind: "triage" as const,
      id: `triage:${doc.id}`,
      documentId: doc.id,
      spaceId: doc.spaceId,
      documentKind: doc.kind,
      title: doc.title,
      updatedAt: doc.updatedAt,
      isRead: false,
      document: doc,
    });
    const client = createTestInkadeClient((input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/documents/batch-triage")) {
        const rawBody = typeof init?.body === "string" ? init.body : "{}";
        const parsed = JSON.parse(rawBody) as {
          documentIds?: string[];
          triage?: { archived?: boolean };
        };
        const updated = [clipOne, clipTwo]
          .filter((doc) => parsed.documentIds?.includes(doc.id))
          .map((doc) => ({
            ...doc,
            triage: {
              archived: parsed.triage?.archived ?? false,
              snoozedUntil: doc.triage?.snoozedUntil ?? null,
              markedUnread: doc.triage?.markedUnread ?? false,
              noteMarkdown: null,
            },
          }));
        return Promise.resolve(
          new Response(JSON.stringify({ documents: updated, updatedCount: updated.length }), {
            status: 200,
          }),
        );
      }
      if (url.includes("/api/v1/inbox/feed")) {
        feedGetCalls.push(url);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [feedItem(clipOne), feedItem(clipTwo)],
              nextCursor: null,
              counts: { total: 2, unread: 0, triage: 2, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
            }),
            { status: 200 },
          ),
        );
      }
      return baseFetch(input);
    });
    const engine = new SyncEngine({
      namespace: "ns_inbox_lf_reg",
      replicaStore,
      outboxStore,
      transport: createSdkSyncTransport(client),
      initialOnline: true,
      localDebounceMs: 5000,
    });

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: { permission: "admin", spaceIds: "*", tagAllowlist: "*", denyHardDelete: false },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace, researchSpace]);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
    queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

    let latestTriage!: ReturnType<typeof useInboxTriage>;
    function Harness() {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      latestTriage = useInboxTriage({ initialTab: "clips", scrollToIndexRef });
      return null;
    }

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <Harness />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient },
    );

    try {
      await waitForCondition(() => latestTriage.unifiedItems.length === 2, {
        label: "initial two clips loaded from inbox-feed",
      });
      const feedCountAfterLoad = feedGetCalls.length;

      // 1. Mark clipOne unread -> stays unread in cache immediately with 0 premature inbox-feed GETs.
      const clipOneEntry = latestTriage.unifiedItems.find((e) => e.id === `clip:${clipOne.id}`)!;
      await act(async () => {
        await latestTriage.toggleUnreadMutation.mutateAsync(clipOneEntry);
      });
      expect(latestTriage.unifiedItems.find((e) => e.id === `clip:${clipOne.id}`)?.unread).toBe(true);
      expect(feedGetCalls).toHaveLength(feedCountAfterLoad);

      // 2. Snooze clipOne -> moves to snoozedItems; wait past animateTriageExit timer (180ms) -> still 0 premature GETs.
      const unreadEntry = latestTriage.unifiedItems.find((e) => e.id === `clip:${clipOne.id}`)!;
      await act(async () => {
        await latestTriage.snoozeItemMutation.mutateAsync({
          item: unreadEntry,
          untilIso: "2027-01-01T09:00:00.000Z",
        });
      });
      await new Promise((r) => setTimeout(r, 180));
      expect(latestTriage.snoozedItems.some((e) => e.id === `clip:${clipOne.id}`)).toBe(true);
      expect(feedGetCalls).toHaveLength(feedCountAfterLoad);

      // 3. Wake clipOne -> returns to active clips tab immediately preserving unread: true.
      const snoozedEntry = latestTriage.snoozedItems.find((e) => e.id === `clip:${clipOne.id}`)!;
      await act(async () => {
        await latestTriage.snoozeItemMutation.mutateAsync({ item: snoozedEntry, untilIso: null });
      });
      expect(latestTriage.unifiedItems.find((e) => e.id === `clip:${clipOne.id}`)?.unread).toBe(true);

      // 4. Clear Read -> archives clipTwo immediately while clipOne remains, with 0 premature inbox-feed GETs!
      await act(async () => {
        await latestTriage.clearReadMutation.mutateAsync();
      });
      expect(latestTriage.unifiedItems.map((e) => e.id)).toEqual([`clip:${clipOne.id}`]);
      expect(feedGetCalls).toHaveLength(feedCountAfterLoad);
    } finally {
      await engine.stop();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("archives in place without mutating spaceId or markedUnread, and rejects archived target spaces on explicit move", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeInboxSpace();
    const researchSpace = makeInboxSpace("spc_research", "Research", "research");
    const archivedSpace = makeTestSpace({
      id: asSpaceId("spc_archived"),
      workspaceId: asWorkspaceId("ws_1"),
      name: "Archived",
      slug: "archived",
      archivedAt: "2026-12-01T00:00:00.000Z",
    });
    const unreadClip: DocumentRecord = {
      ...makeClip("doc_unread_inplace", "Unread Inbox Clip"),
      triage: { archived: false, snoozedUntil: null, markedUnread: true , noteMarkdown: null },
    };

    const updatePayloads: Array<{ id: string; input: unknown }> = [];
    const client = createTestInkadeClient(createInboxMockFetch());
    client.documents.update = (id, input) => {
      updatePayloads.push({ id, input });
      return Promise.resolve({
        ...unreadClip,
        spaceId: input.spaceId ?? unreadClip.spaceId,
        triage: {
          archived: input.triage?.archived ?? unreadClip.triage?.archived ?? false,
          snoozedUntil: input.triage?.snoozedUntil ?? unreadClip.triage?.snoozedUntil ?? null,
          markedUnread: input.triage?.markedUnread ?? unreadClip.triage?.markedUnread ?? false,
          noteMarkdown: null,
        },
      });
    };

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: { permission: "admin", spaceIds: "*", tagAllowlist: "*", denyHardDelete: false },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace, researchSpace, archivedSpace]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [unreadClip]);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
    queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

    let latestTriage!: ReturnType<typeof useInboxTriage>;
    function Harness() {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      latestTriage = useInboxTriage({ initialTab: "clips", scrollToIndexRef });
      return null;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await act(async () => {
        await latestTriage.archiveOutMutation.mutateAsync(unreadClip);
      });
      // Must NOT rewrite spaceId to researchSpace and must NOT clear markedUnread
      expect(updatePayloads).toEqual([
        { id: unreadClip.id, input: { triage: { archived: true }, expectedVersion: unreadClip.version } },
      ]);

      // Reject archived target space on explicit move-and-archive without issuing API write
      let moveRejected = false;
      await act(async () => {
        try {
          await latestTriage.moveToSpaceMutation.mutateAsync({
            doc: unreadClip,
            spaceId: archivedSpace.id,
          });
        } catch {
          moveRejected = true;
        }
      });
      expect(moveRejected).toBe(true);
      expect(updatePayloads).toHaveLength(1);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("chunks online bulkArchiveClipsMutation and Undo restore at BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS without per-document PATCH", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeInboxSpace();
    const total = BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS + 5;
    const docs = Array.from({ length: total }, (_, index) =>
      makeClip(`doc_chunk_${index}`, `Chunk Clip ${index}`),
    );
    const docsById = new Map(docs.map((doc) => [doc.id, doc]));

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: {
        permission: "admin",
        spaceIds: "*",
        tagAllowlist: "*",
        denyHardDelete: false,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), docs);
    for (const doc of docs) {
      queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
    }
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
    queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

    const batchCalls: Array<{
      readonly documentIds: readonly string[];
      readonly archived: boolean | undefined;
    }> = [];
    const patchCalls: string[] = [];
    const baseFetch = createInboxMockFetch();
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/inbox/feed")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [],
              nextCursor: null,
              counts: { total: 0, unread: 0, triage: 0, agent_update: 0, thread_waiting: 0, comment_reply: 0 },
            }),
            { status: 200 },
          ),
        );
      }
      return baseFetch(input);
    });
    client.documents.batchTriage = (input) => {
      batchCalls.push({ documentIds: input.documentIds, archived: input.triage?.archived });
      const archived = input.triage?.archived ?? false;
      const updated = input.documentIds.map((id) => {
        const base = docsById.get(id)!;
        return {
          ...base,
          triage: {
            archived,
            snoozedUntil: base.triage?.snoozedUntil ?? null,
            markedUnread: base.triage?.markedUnread ?? false,
            noteMarkdown: null,
          },
        };
      });
      return Promise.resolve({ documents: updated, updatedCount: updated.length });
    };
    client.documents.update = (id) => {
      patchCalls.push(id);
      return Promise.reject(new Error("Undo must not issue per-document PATCH calls"));
    };

    const undoCallbacks: Array<() => Promise<void> | void> = [];
    const undoSpy = spyOn(inkadeNotifier, "withUndo").mockImplementation((options) => {
      undoCallbacks.push(options.onUndo);
    });

    let latestTriage!: ReturnType<typeof useInboxTriage>;
    function Harness() {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      latestTriage = useInboxTriage({ initialTab: "clips", scrollToIndexRef });
      return null;
    }

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await act(async () => {
        await latestTriage.bulkArchiveClipsMutation.mutateAsync({ docs });
      });

      expect(batchCalls.map((call) => [call.documentIds.length, call.archived])).toEqual([
        [BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS, true],
        [5, true],
      ]);
      expect(
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docs[104]!.id))?.triage
          ?.archived,
      ).toBe(true);
      expect(undoCallbacks).toHaveLength(1);

      await act(async () => {
        await undoCallbacks[0]?.();
      });

      expect(batchCalls.map((call) => [call.documentIds.length, call.archived])).toEqual([
        [BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS, true],
        [5, true],
        [BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS, false],
        [5, false],
      ]);
      expect(patchCalls).toEqual([]);
      expect(
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docs[104]!.id))?.triage
          ?.archived,
      ).toBe(false);
    } finally {
      undoSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("keeps partial chunk commits and exposes Undo for the committed subset when a later batch chunk fails", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeInboxSpace();
    const total = BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS + 5;
    const docs = Array.from({ length: total }, (_, index) =>
      makeClip(`doc_partial_${index}`, `Partial Clip ${index}`),
    );
    const docsById = new Map(docs.map((doc) => [doc.id, doc]));

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: { permission: "admin", spaceIds: "*", tagAllowlist: "*", denyHardDelete: false },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), docs);
    for (const doc of docs) queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
    queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

    let archiveChunks = 0;
    const batchCalls: string[][] = [];
    const client = createTestInkadeClient(createInboxMockFetch());
    client.documents.batchTriage = (input) => {
      batchCalls.push([...input.documentIds]);
      const archived = input.triage?.archived ?? false;
      if (archived) {
        archiveChunks += 1;
        if (archiveChunks > 1) return Promise.reject(new Error("second archive chunk failed"));
      }
      const documents = input.documentIds.map((id) => {
        const base = docsById.get(id)!;
        return {
          ...base,
          triage: {
            archived,
            snoozedUntil: base.triage?.snoozedUntil ?? null,
            markedUnread: base.triage?.markedUnread ?? false,
            noteMarkdown: null,
          },
        };
      });
      return Promise.resolve({ documents, updatedCount: documents.length });
    };
    client.documents.update = () =>
      Promise.reject(new Error("Undo must use batchTriage, never per-document PATCH"));

    const undoCallbacks: Array<{ readonly title: string; readonly onUndo: () => Promise<void> | void }> = [];
    const undoSpy = spyOn(inkadeNotifier, "withUndo").mockImplementation((options) => {
      undoCallbacks.push({ title: options.title, onUndo: options.onUndo });
    });

    let latestTriage!: ReturnType<typeof useInboxTriage>;
    function Harness() {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      latestTriage = useInboxTriage({ initialTab: "clips", scrollToIndexRef });
      return null;
    }
    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      let failure: unknown = null;
      await act(async () => {
        try {
          await latestTriage.bulkArchiveClipsMutation.mutateAsync({ docs });
        } catch (err) {
          failure = err;
        }
      });
      expect(failure).toBeInstanceOf(PartialBatchTriageError);
      expect(batchCalls).toEqual([
        docs.slice(0, BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS).map((doc) => doc.id),
        docs.slice(BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS).map((doc) => doc.id),
      ]);
      // Successfully committed chunk remains archived in caches; the failed chunk stays untouched.
      expect(
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docs[0]!.id))?.triage
          ?.archived,
      ).toBe(true);
      expect(
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docs[total - 1]!.id))
          ?.triage?.archived ?? false,
      ).toBe(false);
      expect(undoCallbacks).toHaveLength(1);
      expect(undoCallbacks[0]!.title).toContain(String(BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS));

      await act(async () => {
        await undoCallbacks[0]!.onUndo();
      });
      expect(batchCalls).toHaveLength(3);
      expect(batchCalls[2]).toHaveLength(BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS);
      expect(
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docs[0]!.id))?.triage
          ?.archived,
      ).toBe(false);
    } finally {
      undoSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("uses server-bumped versions during Undo restore after partial batchTriage failure (rejects stale versions with 409)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeInboxSpace();
    const total = BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS + 3;
    const docs = Array.from({ length: total }, (_, index) => ({
      ...makeClip(`doc_partial_ver_${index}`, `Partial Version Clip ${index}`),
      version: index + 1,
    }));
    const serverStateById = new Map(docs.map((doc) => [doc.id, { ...doc }]));

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalId: "usr_1",
      scope: { permission: "admin", spaceIds: "*", tagAllowlist: "*", denyHardDelete: false },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), docs);
    for (const doc of docs) queryClient.setQueryData(inkadeQueryKeys.document(doc.id), doc);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
    queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

    let archiveChunks = 0;
    const restoreExpectedVersions: Array<Record<string, number> | undefined> = [];
    const client = createTestInkadeClient(createInboxMockFetch());
    client.documents.batchTriage = (input) => {
      const archived = input.triage?.archived ?? false;
      if (archived) {
        archiveChunks += 1;
        if (archiveChunks > 1) return Promise.reject(new Error("second archive chunk failed"));
      } else {
        restoreExpectedVersions.push(input.expectedVersions);
      }
      for (const id of input.documentIds) {
        const current = serverStateById.get(id)!;
        const expectedVersion = input.expectedVersions?.[id];
        if (expectedVersion !== current.version) {
          return Promise.reject(
            new InkadeApiError(
              409,
              "VERSION_CONFLICT",
              `Stale expectedVersion ${String(expectedVersion)} for ${id} (server ${current.version})`,
            ),
          );
        }
      }
      const documents = input.documentIds.map((id) => {
        const current = serverStateById.get(id)!;
        const nextDoc: DocumentRecord = {
          ...current,
          version: current.version + 1,
          triage: {
            archived,
            snoozedUntil: current.triage?.snoozedUntil ?? null,
            markedUnread: current.triage?.markedUnread ?? false,
            noteMarkdown: null,
          },
        };
        serverStateById.set(id, nextDoc);
        return nextDoc;
      });
      return Promise.resolve({ documents, updatedCount: documents.length });
    };

    const undoCallbacks: Array<{ readonly title: string; readonly onUndo: () => Promise<void> | void }> = [];
    const undoSpy = spyOn(inkadeNotifier, "withUndo").mockImplementation((options) => {
      undoCallbacks.push({ title: options.title, onUndo: options.onUndo });
    });

    let latestTriage!: ReturnType<typeof useInboxTriage>;
    function Harness() {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      latestTriage = useInboxTriage({ initialTab: "clips", scrollToIndexRef });
      return null;
    }
    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      let failure: unknown = null;
      await act(async () => {
        try {
          await latestTriage.bulkArchiveClipsMutation.mutateAsync({ docs });
        } catch (err) {
          failure = err;
        }
      });
      expect(failure).toBeInstanceOf(PartialBatchTriageError);
      const partialErr = failure as PartialBatchTriageError;
      expect(partialErr.committedDocs).toHaveLength(BATCH_TRIAGE_DOCUMENTS_MAX_ITEMS);
      // Committed subset carries server-bumped versions while retaining pre-archive archived=false target
      expect(partialErr.committedDocs[0]?.version).toBe(2);
      expect(partialErr.committedDocs[0]?.triage?.archived ?? false).toBe(false);

      await act(async () => {
        await undoCallbacks[0]!.onUndo();
      });

      expect(restoreExpectedVersions).toHaveLength(1);
      expect(restoreExpectedVersions[0]?.[docs[0]!.id]).toBe(2);
      expect(serverStateById.get(docs[0]!.id)?.version).toBe(3);
      expect(serverStateById.get(docs[0]!.id)?.triage?.archived).toBe(false);
      expect(
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(docs[0]!.id))?.triage
          ?.archived,
      ).toBe(false);
    } finally {
      undoSpy.mockRestore();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("online batchTriage routes independent ops through enqueueMutationGroupWithProjection and triggers SyncEngine alignment", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeClip("doc_sync_align", "Sync Align Clip");
    const client = createTestInkadeClient(createInboxMockFetch());
    let restBatchCalls = 0;
    client.documents.batchTriage = () => {
      restBatchCalls += 1;
      return Promise.reject(new Error("SyncEngine mode must not call REST batchTriage"));
    };
    const queryClient = createTestQueryClient();
    const enqueueGroups: Array<{
      readonly ops: readonly unknown[];
      readonly atomicity?: string | undefined;
    }> = [];

    let syncNowCalls = 0;
    const params = {
      client,
      docs: [doc],
      syncCtx: {
        engine: {
          getState: () => ({ online: true }),
          enqueueMutationGroupWithProjection: (input: {
            readonly ops: readonly unknown[];
            readonly atomicity?: string | undefined;
          }) => {
            enqueueGroups.push(input);
            return Promise.resolve({ records: [], appliedEntities: [], deletedEntities: [] });
          },
          syncNow: () => {
            syncNowCalls += 1;
            return Promise.resolve();
          },
        },
      },
      queryClient,
    } as unknown as Parameters<typeof executeBatchArchiveDocs>[0];
    const result = await executeBatchArchiveDocs(params);

    expect(result.queuedOffline).toBe(false);
    expect(restBatchCalls).toBe(0);
    expect(enqueueGroups).toHaveLength(1);
    expect(enqueueGroups[0]?.ops).toHaveLength(1);
    expect(enqueueGroups[0]?.atomicity).toBe("independent");
    expect(syncNowCalls).toBe(1);
  });

  it("blocks audit batch queries for space-restricted admin tokens in useInboxSources", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const requestedPaths: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedPaths.push(new URL(url).pathname);
      return createInboxMockFetch()(input);
    });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 } });
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "token",
      userId: null,
      tokenId: asApiTokenId("tok_restricted_inbox"),
      workspaceId: asWorkspaceId("ws_1"),
      scope: {
        permission: "admin",
        spaceIds: [asSpaceId("spc_inbox")],
        includeDescendants: true,
        denyHardDelete: true,
        allowGovernanceMutation: false,
      },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [makeInboxSpace()]);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);

    let capturedSources!: ReturnType<typeof useInboxSources>;
    function SourcesProbe() {
      capturedSources = useInboxSources(t);
      return null;
    }

    const handle = await renderWithApp(<SourcesProbe />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      expect(capturedSources.isUnrestrictedAdmin).toBe(false);
      expect(requestedPaths.some((p) => p.includes("/audit-logs/batches"))).toBe(false);
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("enforces isOperatorReadOnly === true in useInboxTriage for viewer, read token, and append token", async () => {
    const cases: ReadonlyArray<Record<string, unknown>> = [
      {
        principalKind: "user",
        userId: asUserId("usr_viewer"),
        workspaceId: asWorkspaceId("ws_1"),
        workspaceRole: "viewer",
        scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      },
      {
        principalKind: "token",
        userId: null,
        tokenId: asApiTokenId("tok_read"),
        workspaceId: asWorkspaceId("ws_1"),
        scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      },
      {
        principalKind: "token",
        userId: null,
        tokenId: asApiTokenId("tok_append"),
        workspaceId: asWorkspaceId("ws_1"),
        scope: { permission: "append", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      },
    ];

    for (const whoamiPayload of cases) {
      harness = installWebDomHarness({ locale: "en-US" });
      const client = createTestInkadeClient(createInboxMockFetch());
      const queryClient = createTestQueryClient();
      queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 } });
      queryClient.setQueryData(inkadeQueryKeys.whoami(), whoamiPayload);
      queryClient.setQueryData(inkadeQueryKeys.spaces(false), [makeInboxSpace()]);
      queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), []);
      queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
      queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);

      let triageState!: ReturnType<typeof useInboxTriage>;
      function TriageProbe() {
        const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
        triageState = useInboxTriage({ scrollToIndexRef });
        return null;
      }

      const handle = await renderWithApp(<TriageProbe />, {
        container: harness.container,
        client,
        queryClient,
      });
      try {
        expect(triageState.isOperatorReadOnly).toBe(true);
        expect(triageState.isReadOnly).toBe(true);
      } finally {
        await queryClient.cancelQueries();
        await handle.unmount();
        harness.cleanup();
        harness = null;
      }
    }
  });

  it("chunks >100 items atomically into <=100 enqueueMutationGroupWithProjection batches in SyncEngine mode with zero REST batchTriage bypass", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const inboxSpace = makeInboxSpace();
    const docs = Array.from({ length: 150 }, (_, i) =>
      makeClip(`doc_brk_${String(i).padStart(3, "0")}`, `Clip ${i}`),
    );
    const replicaStore = new MemoryReplicaStore("ns_brk_150");
    const outboxStore = new MemoryOutboxStore("ns_brk_150");
    const nowIso = docs[0]!.updatedAt;
    await replicaStore.putMeta({
      key: "primary",
      syncEpoch: "ep_brk_150",
      lastSeq: 1,
      scopeHash: "scope_brk_150",
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 1,
      bootstrapCursor: null,
      lastChecksumAt: Date.now(),
      lastPullAt: Date.now(),
      lastPushAt: null,
      serverInstanceId: "srv_brk_150",
      protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      workspaceSchemaVersion: 1,
    });
    await replicaStore.applyEntriesMonotonic(
      docs.map((doc, idx) => ({
        key: `document:${doc.id}`,
        entityType: "document" as const,
        entityId: doc.id,
        spaceId: doc.spaceId,
        scopeRootType: "document" as const,
        scopeRootId: doc.id,
        syncSeq: idx + 1,
        version: doc.version,
        updatedAt: nowIso,
        data: doc,
      })),
    );

    const pushChunkSizes: number[] = [];
    const pushDocIds: string[] = [];
    let restBatchCalls = 0;
    const baseFetch = createInboxMockFetch({ spaces: [inboxSpace] });
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/sync/pull")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              syncEpoch: "ep_brk_150",
              serverCurrentSeq: 1,
              scopeHash: "scope_brk_150",
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 1,
            }),
            { status: 200 },
          ),
        );
      }
      return baseFetch(input);
    });
    client.documents.batchTriage = () => {
      restBatchCalls += 1;
      return Promise.reject(new Error("SyncEngine mode must not call REST batchTriage"));
    };

    const transport = createSdkSyncTransport(client);
    const wrappedTransport: typeof transport = {
      ...transport,
      push: (req) => {
        pushChunkSizes.push(req.mutations.length);
        for (const m of req.mutations) {
          if (m.op.op === "object.patch") pushDocIds.push(m.op.entityId);
        }
        return Promise.resolve({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
          syncEpoch: "ep_brk_150",
          serverCurrentSeq: 2,
          workspaceSchemaVersion: 1,
          results: req.mutations.map((m) => ({
            mutationId: m.mutationId,
            status: "applied" as const,
            canonicalEntityId: m.op.op === "object.patch" ? m.op.entityId : undefined,
            newVersion: 2,
            syncSeq: 2,
          })),
        });
      },
    };
    const engine = new SyncEngine({
      namespace: "ns_brk_150",
      replicaStore,
      outboxStore,
      transport: wrappedTransport,
      initialOnline: false,
      localDebounceMs: 5000,
      checksumCooldownMs: 600_000,
    });
    const groupSizes: number[] = [];
    const origGroup = engine.enqueueMutationGroupWithProjection.bind(engine);
    engine.enqueueMutationGroupWithProjection = (input) => {
      groupSizes.push(input.ops.length);
      return origGroup(input);
    };

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.whoami(), {
      principalKind: "user",
      userId: asUserId("usr_brk"),
      workspaceId: asWorkspaceId("ws_1"),
      scope: { permission: "admin", spaceIds: "*", tagAllowlist: "*", denyHardDelete: false },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [inboxSpace]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), docs);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.briefingRuns({ limit: 50 }), []);
    queryClient.setQueryData(inkadeQueryKeys.auditBatches(20), []);

    let latestTriage!: ReturnType<typeof useInboxTriage>;
    function Probe(): null {
      const scrollToIndexRef = useRef<((idx: number) => void) | null>(null);
      latestTriage = useInboxTriage({ scrollToIndexRef });
      return null;
    }

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <Probe />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient },
    );

    try {
      await engine.start();
      let outcome!: Awaited<ReturnType<typeof latestTriage.bulkArchiveClipsMutation.mutateAsync>>;
      await act(async () => {
        outcome = await latestTriage.bulkArchiveClipsMutation.mutateAsync({ docs });
      });

      expect(outcome.queuedOffline).toBe(true);
      expect(restBatchCalls).toBe(0);
      expect(groupSizes).toEqual([100, 50]);

      const queued = await outboxStore.listMutations();
      expect(queued).toHaveLength(150);
      expect(queued.every((m) => m.groupId === null)).toBe(true);
      expect(queued.map((m) => (m.op.op === "object.patch" ? m.op.entityId : ""))).toEqual(
        docs.map((d) => d.id),
      );
      expect(
        queued.every((m) => m.op.op === "object.patch" && m.op.expectedVersion === 1),
      ).toBe(true);

      engine.setOnline(true);
      await engine.syncNow();
      expect(await outboxStore.listMutations()).toEqual([]);
      expect(pushChunkSizes).toEqual([100, 50]);
      expect(pushDocIds).toEqual(docs.map((d) => d.id));
    } finally {
      await engine.stop();
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("online batch archive -> syncNow (v1->v2) -> batch restore -> syncNow restores cleanly with zero conflicts and never poisons detail cache with empty contentMarkdown", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docId = asDocumentId("doc_batch_undo_e2e");
    const inboxSpace = makeInboxSpace();
    let serverVersion = 1;
    let serverArchived = false;
    const summaryDoc: DocumentSummary = {
      ...makeClip(docId, "Undo E2E Clip"),
      spaceId: inboxSpace.id,
      version: 1,
      triage: { archived: false, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
    };

    const outboxStore = new MemoryOutboxStore("ns_batch_undo_e2e");
    const replicaStore = new MemoryReplicaStore("ns_batch_undo_e2e");
    await replicaStore.putMeta({
      key: "primary",
      syncEpoch: "ep_undo",
      lastSeq: 1,
      scopeHash: null,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      serverInstanceId: "srv_undo",
      lastPullAt: null,
      lastPushAt: null,
      lastChecksumAt: null,
    });

    const client = createTestInkadeClient(createInboxMockFetch());
    const baseTransport = createSdkSyncTransport(client);
    const engine = new SyncEngine({
      namespace: "ns_batch_undo_e2e",
      clientId: "cli_undo",
      initialOnline: true,
      outboxStore,
      replicaStore,
      checksumCooldownMs: 600_000,
      transport: {
        ...baseTransport,
        whoami: () =>
          Promise.resolve({
            workspaceId: asWorkspaceId("ws_1"),
            actorKey: "usr_1",
            serverInstanceId: "srv_undo",
          }),
        push: (req) => {
          const results = req.mutations.map((m) => {
            if (m.op.op === "object.patch" && m.op.entityType === "document" && m.op.entityId === docId) {
              if (m.op.expectedVersion !== undefined && m.op.expectedVersion !== serverVersion) {
                return {
                  mutationId: m.mutationId,
                  status: "conflict" as const,
                  serverVersion,
                  reason: "VERSION_CONFLICT",
                  serverEntity: {
                    entityType: "document" as const,
                    entityId: docId,
                    spaceId: inboxSpace.id,
                    scopeRootType: "document" as const,
                    scopeRootId: docId,
                    syncSeq: serverVersion,
                    version: serverVersion,
                    updatedAt: "2026-12-01T00:00:02.000Z",
                    data: {
                      ...summaryDoc,
                      version: serverVersion,
                      contentMarkdown: "# Real body",
                      contentText: "Real body",
                      triage: { archived: serverArchived, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
                    },
                  },
                };
              }
              const triagePatch =
                typeof m.op.patch === "object" && m.op.patch !== null && "triagePatch" in m.op.patch
                  ? m.op.patch.triagePatch
                  : undefined;
              const nextArchived = triagePatch?.archived;
              if (typeof nextArchived === "boolean") serverArchived = nextArchived;
              serverVersion += 1;
              return {
                mutationId: m.mutationId,
                status: "applied" as const,
                canonicalEntityId: docId,
                newVersion: serverVersion,
                syncSeq: serverVersion,
              };
            }
            return {
              mutationId: m.mutationId,
              status: "applied" as const,
              newVersion: serverVersion,
              syncSeq: serverVersion,
            };
          });
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_undo",
            serverInstanceId: "srv_undo",
            serverCurrentSeq: serverVersion,
            workspaceSchemaVersion: 1,
            results,
          });
        },
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_undo",
            serverInstanceId: "srv_undo",
            mode: "delta" as const,
            scopeHash: "scope_undo",
            serverCurrentSeq: serverVersion,
            nextSeq: serverVersion,
            appliedSeq: serverVersion,
            nextCursor: null,
            hasMore: false,
            workspaceSchemaVersion: 1,
            entries: [
              {
                op: "put" as const,
                entityType: "document" as const,
                entityId: docId,
                spaceId: inboxSpace.id,
                scopeRootType: "document" as const,
                scopeRootId: docId,
                syncSeq: serverVersion,
                data: {
                  ...summaryDoc,
                  version: serverVersion,
                  contentMarkdown: "# Real body",
                  contentText: "Real body",
                  triage: { archived: serverArchived, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
                },
              },
            ],
            deletes: [],
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        checksums: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_undo",
            serverCurrentSeq: serverVersion,
            workspaceSchemaVersion: 1,
            stale: false,
            buckets: [],
          }),
      },
    });

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [summaryDoc]);

    try {
      await engine.start();
      const syncCtx: Parameters<typeof executeBatchArchiveDocs>[0]["syncCtx"] = {
        engine,
        outboxStore,
        replicaStore,
        rebaseRegistry: createActiveEditorRebaseRegistry(),
        recheckProtocolCompatibility: () => engine.recheckProtocolCompatibility(),
        confirmDiscardProtocolMismatchAndResetReplica: (input) =>
          engine.confirmDiscardProtocolMismatchAndResetReplica(input),
        exportAllNamespaceEscapeBundles: () => engine.exportAllNamespaceEscapeBundles(),
      };
      // 1. Archive online (no replica entity and no detail cache entry yet)
      const archived = await executeBatchArchiveDocs({
        client,
        docs: [summaryDoc],
        syncCtx,
        queryClient,
      });

      // Detail cache MUST NOT be poisoned with contentMarkdown: ""
      expect(queryClient.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();

      await engine.syncNow();
      expect({
        serverArchived,
        serverVersion,
        pending: await outboxStore.getPendingCount(),
        lastError: engine.getState().lastError,
        phase: engine.getState().phase,
        isLeader: engine.getState().isLeader,
        online: engine.getState().online,
      }).toMatchObject({ serverArchived: true, serverVersion: 2 });

      // 2. Undo restore using archived.archivedDocs (which still carries v1)
      await executeBatchRestoreDocs({
        client,
        docs: archived.archivedDocs,
        syncCtx,
        queryClient,
      });
      await engine.syncNow();

      expect(serverArchived).toBe(false);
      expect(engine.getState().conflictCount).toBe(0);
    } finally {
      await engine.stop();
    }
  });

  it("online fast Undo (archive -> immediate restore before first syncNow) reaches conflictCount === 0 and serverArchived === false, while keeping baseVersion when archive is conflicted", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docId = asDocumentId("doc_batch_fast_undo");
    const inboxSpace = makeInboxSpace();
    let serverVersion = 1;
    let serverArchived = false;
    const summaryDoc: DocumentSummary = {
      ...makeClip(docId, "Fast Undo Clip"),
      spaceId: inboxSpace.id,
      version: 1,
      triage: { archived: false, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
    };

    const outboxStore = new MemoryOutboxStore("ns_batch_fast_undo");
    const replicaStore = new MemoryReplicaStore("ns_batch_fast_undo");
    await replicaStore.putMeta({
      key: "primary",
      syncEpoch: "ep_fast_undo",
      lastSeq: 1,
      scopeHash: null,
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: null,
      bootstrapCursor: null,
      serverInstanceId: "srv_fast_undo",
      lastPullAt: null,
      lastPushAt: null,
      lastChecksumAt: null,
    });

    const client = createTestInkadeClient(createInboxMockFetch());
    const baseTransport = createSdkSyncTransport(client);
    const engine = new SyncEngine({
      namespace: "ns_batch_fast_undo",
      clientId: "cli_fast_undo",
      initialOnline: false,
      outboxStore,
      replicaStore,
      checksumCooldownMs: 600_000,
      transport: {
        ...baseTransport,
        whoami: () =>
          Promise.resolve({
            workspaceId: asWorkspaceId("ws_1"),
            actorKey: "usr_1",
            serverInstanceId: "srv_fast_undo",
          }),
        push: (req) => {
          const results = req.mutations.map((m) => {
            if (m.op.op === "object.patch" && m.op.entityType === "document" && m.op.entityId === docId) {
              if (m.op.expectedVersion !== undefined && m.op.expectedVersion !== serverVersion) {
                return {
                  mutationId: m.mutationId,
                  status: "conflict" as const,
                  serverVersion,
                  reason: "metadata_version_conflict",
                  serverEntity: {
                    entityType: "document" as const,
                    entityId: docId,
                    spaceId: inboxSpace.id,
                    scopeRootType: "document" as const,
                    scopeRootId: docId,
                    syncSeq: serverVersion,
                    version: serverVersion,
                    updatedAt: "2026-12-01T00:00:02.000Z",
                    data: {
                      ...summaryDoc,
                      version: serverVersion,
                      contentMarkdown: "# Real body",
                      contentText: "Real body",
                      triage: { archived: serverArchived, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
                    },
                  },
                };
              }
              const nextArchived = m.op.patch.triagePatch?.archived;
              if (typeof nextArchived === "boolean") serverArchived = nextArchived;
              serverVersion += 1;
              return {
                mutationId: m.mutationId,
                status: "applied" as const,
                canonicalEntityId: docId,
                newVersion: serverVersion,
                syncSeq: serverVersion,
              };
            }
            return {
              mutationId: m.mutationId,
              status: "applied" as const,
              newVersion: serverVersion,
              syncSeq: serverVersion,
            };
          });
          return Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_fast_undo",
            serverInstanceId: "srv_fast_undo",
            serverCurrentSeq: serverVersion,
            workspaceSchemaVersion: 1,
            results,
          });
        },
        pull: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_fast_undo",
            serverInstanceId: "srv_fast_undo",
            mode: "delta" as const,
            scopeHash: "scope_fast_undo",
            serverCurrentSeq: serverVersion,
            nextSeq: serverVersion,
            appliedSeq: serverVersion,
            nextCursor: null,
            hasMore: false,
            workspaceSchemaVersion: 1,
            entries: [
              {
                op: "put" as const,
                entityType: "document" as const,
                entityId: docId,
                spaceId: inboxSpace.id,
                scopeRootType: "document" as const,
                scopeRootId: docId,
                syncSeq: serverVersion,
                data: {
                  ...summaryDoc,
                  version: serverVersion,
                  contentMarkdown: "# Real body",
                  contentText: "Real body",
                  triage: { archived: serverArchived, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
                },
              },
            ],
            deletes: [],
            bootstrapStartSeq: null,
            rebootstrapRequired: false,
            rebootstrapReason: null,
          }),
        checksums: () =>
          Promise.resolve({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
            syncEpoch: "ep_fast_undo",
            serverCurrentSeq: serverVersion,
            workspaceSchemaVersion: 1,
            stale: false,
            buckets: [],
          }),
      },
    });

    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [summaryDoc]);

    try {
      await engine.start();
      const syncCtx: Parameters<typeof executeBatchArchiveDocs>[0]["syncCtx"] = {
        engine,
        outboxStore,
        replicaStore,
        rebaseRegistry: createActiveEditorRebaseRegistry(),
        recheckProtocolCompatibility: () => engine.recheckProtocolCompatibility(),
        confirmDiscardProtocolMismatchAndResetReplica: (input) =>
          engine.confirmDiscardProtocolMismatchAndResetReplica(input),
        exportAllNamespaceEscapeBundles: () => engine.exportAllNamespaceEscapeBundles(),
      };

      // 1. Archive and immediately Undo before the first syncNow() runs
      const archived = await executeBatchArchiveDocs({
        client,
        docs: [summaryDoc],
        syncCtx,
        queryClient,
      });
      await executeBatchRestoreDocs({
        client,
        docs: archived.archivedDocs,
        followUpMutationIds: archived.followUpMutationIds,
        syncCtx,
        queryClient,
      });

      const pendingOps = await outboxStore.listMutations();
      expect(pendingOps).toHaveLength(2);
      expect(
        pendingOps[0]?.op.op === "object.patch" ? pendingOps[0].op.expectedVersion : undefined,
      ).toBe(1);
      expect(
        pendingOps[1]?.op.op === "object.patch" ? pendingOps[1].op.expectedVersion : undefined,
      ).toBe(2);

      // Push both grouped ops together
      engine.setOnline(true);
      await engine.syncNow();
      expect(engine.getState().conflictCount).toBe(0);
      expect(serverArchived).toBe(false);
      expect(serverVersion).toBe(3);
      expect(queryClient.getQueryData(inkadeQueryKeys.document(docId))).toBeUndefined();

      // 2. Boundary check: if archive op is already in conflict, restore keeps baseVersion (does not jump to +1)
      const conflictDocId = asDocumentId("doc_batch_conflict_undo");
      const conflictDoc: DocumentSummary = {
        ...makeClip(conflictDocId, "Conflict Undo Clip"),
        spaceId: inboxSpace.id,
        version: 1,
        triage: { archived: false, snoozedUntil: null, markedUnread: false , noteMarkdown: null },
      };
      await outboxStore.enqueue({
        mutationId: "mut_archive_conflict",
        clientId: "cli_fast_undo",
        clientSeq: 99,
        partitionKey: `doc:${conflictDocId}`,
        groupId: "grp_conflict_1",
        dependsOn: [],
        op: {
          op: "object.patch",
          entityType: "document",
          entityId: conflictDocId,
          expectedVersion: 1,
          patch: { triagePatch: { archived: true } },
        },
        status: "conflict",
        retryCount: 0,
        nextRetryAt: 0,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:01.000Z",
        derivedFromMutationId: null,
        sentContentSnapshot: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        conflictDetail: null,
      });
      await executeBatchRestoreDocs({
        client,
        docs: [conflictDoc],
        followUpMutationIds: { [conflictDocId]: "mut_archive_conflict" },
        syncCtx,
        queryClient,
      });
      const conflictOps = await outboxStore.listMutations({ partitionKey: `doc:${conflictDocId}` });
      const restoreOp = conflictOps.find((m) => m.mutationId !== "mut_archive_conflict");
      expect(restoreOp?.op.op === "object.patch" ? restoreOp.op.expectedVersion : undefined).toBe(1);
    } finally {
      await engine.stop();
    }
  });
});
