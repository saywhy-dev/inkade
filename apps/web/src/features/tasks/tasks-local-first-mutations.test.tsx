import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asDocumentTaskId,
  asOutlineNodeId,
  asSpaceId,
  extractMarkdownTasks,
  type DocumentRecord,
  type PaginatedTaskListResponse,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { SyncEngineProvider } from "@inkade/sdk/react";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import type { InfiniteData } from "@tanstack/react-query";
import type React from "react";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestNode,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import { useTasksMutations } from "./useTasksMutations.ts";

const NOOP_NAV: AppNavigationAdapter = {
  openDocument: () => {},
  openDaily: () => {},
  openSpace: () => {},
  openLibrary: () => {},
  openTasks: () => {},
  openInbox: () => {},
  openThreads: () => {},
  openGraph: () => {},
  openTrash: () => {},
  openAsk: () => {},
  openConnect: () => {},
  openSettings: () => {},
};

function createTestSyncHarness(online: boolean) {
  const replicaStore = new MemoryReplicaStore("ns_tasks_lf_test");
  const outboxStore = new MemoryOutboxStore("ns_tasks_lf_test");
  const engine = new SyncEngine({
    namespace: "ns_tasks_lf_test",
    replicaStore,
    outboxStore,
    transport: createSdkSyncTransport(createTestInkadeClient()),
    initialOnline: online,
    localDebounceMs: 250,
  });
  return { engine, replicaStore, outboxStore };
}

function makeMarkdownTaskFixture() {
  const docId = asDocumentId("doc_md_offline_1");
  const spaceId = asSpaceId("spc_research");
  const markdown = "# Release Plan\n\n- [ ] Verify offline markdown toggle\n\nKeep prose intact.\n";
  const extracted = extractMarkdownTasks(markdown)[0]!;
  const taskId = asDocumentTaskId(`tsk_${docId}_${extracted.blockKey}`);
  const doc: DocumentRecord = makeTestDoc({
    id: docId,
    spaceId,
    kind: "article",
    title: "Release Plan",
    contentMarkdown: markdown,
  });
  const item: WorkspaceTaskItem = {
    taskId,
    sourceEngine: "markdown",
    blockKey: extracted.blockKey,
    lineIndex: extracted.lineIndex,
    node: makeTestNode({
      id: asOutlineNodeId(taskId),
      documentId: docId,
      contentMarkdown: extracted.title,
      contentText: extracted.title,
      checked: false,
    }),
    document: {
      id: docId,
      title: doc.title,
      kind: "article",
      spaceId,
      dailyDate: null,
      tags: [],
    },
    bindings: [],
  };
  return { doc, item, extracted };
}

describe("useTasksMutations local-first offline Markdown & Outline write path", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("routes offline Markdown checkbox toggle and schedule/priority patches through useLocalFirstMarkdownTaskPatch into SyncEngine Outbox", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const { engine, replicaStore, outboxStore } = createTestSyncHarness(false);
    const { doc, item, extracted } = makeMarkdownTaskFixture();

    await replicaStore.applyEntriesMonotonic([
      {
        key: `document:${doc.id}`,
        entityType: "document",
        entityId: doc.id,
        spaceId: doc.spaceId,
        documentId: doc.id,
        version: doc.version,
        updatedAt: doc.updatedAt,
        syncSeq: 1,
        data: doc,
      },
    ]);

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, gcTime: Number.POSITIVE_INFINITY },
    });
    const infiniteKey = [...inkadeQueryKeys.tasks({ status: "all" }), "infinite"] as const;
    queryClient.setQueryData<InfiniteData<PaginatedTaskListResponse, number>>(infiniteKey, {
      pages: [{ tasks: [item], total: 1, hasMore: false }],
      pageParams: [0],
    });

    let networkCalls = 0;
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:0",
      fetch: () => {
        networkCalls += 1;
        return Promise.reject(new TypeError("Failed to fetch"));
      },
    });

    let capturedMutations: ReturnType<typeof useTasksMutations> | null = null;
    const Harness: React.FC = () => {
      const { t } = useInkadeTranslation();
      capturedMutations = useTasksMutations({
        t,
        isReadOnly: false,
        todayStr: "2026-12-08",
        tomorrowStr: "2026-12-09",
        quickAddPreset: "today",
        spaceFilter: null,
        spaces: [makeTestSpace({ id: doc.spaceId })],
        navigation: NOOP_NAV,
        onCreatedNode: () => {},
        onClearBatchSelection: () => {},
      });
      return null;
    };

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <Harness />
      </SyncEngineProvider>,
      { container: harness.container, client: offlineClient, queryClient },
    );

    try {
      expect(capturedMutations).not.toBeNull();

      // 1. Offline Markdown checkbox toggle
      await act(async () => {
        await capturedMutations!.toggleTodoMutation.mutateAsync({
          node: item.node,
          item,
          nextChecked: true,
        });
      });

      expect(networkCalls).toBe(0);
      const outboxAfterToggle = await outboxStore.listMutations();
      expect(outboxAfterToggle).toHaveLength(1);
      expect(outboxAfterToggle[0]?.op.kind).toBe("markdown_task.patch");
      if (outboxAfterToggle[0]?.op.kind === "markdown_task.patch") {
        expect(outboxAfterToggle[0].op.entityId).toBe(doc.id);
        expect(outboxAfterToggle[0].op.selector.blockKey).toBe(extracted.blockKey);
        expect(outboxAfterToggle[0].op.patch.checked).toBe(true);
      }

      const replicaDocAfterToggle = await replicaStore.getEntity<DocumentRecord>("document", doc.id);
      expect(replicaDocAfterToggle?.data.contentMarkdown).toContain("- [x] Verify offline markdown toggle");
      expect(replicaDocAfterToggle?.data.contentMarkdown).toContain("Keep prose intact.");

      const cachedPages = queryClient.getQueryData<InfiniteData<PaginatedTaskListResponse, number>>(infiniteKey);
      expect(cachedPages?.pages[0]?.tasks[0]?.node.checked).toBe(true);

      // 2. Offline Markdown schedule + priority patch
      await act(async () => {
        await capturedMutations!.updateScheduleMutation.mutateAsync({
          item,
          patch: { scheduledDate: "2026-12-09", priority: "p1", dueDate: "2026-12-12" },
        });
      });

      expect(networkCalls).toBe(0);
      const outboxAfterSchedule = await outboxStore.listMutations();
      expect(outboxAfterSchedule.filter((r) => r.op.kind === "markdown_task.patch")).toHaveLength(2);
      const replicaDocAfterPatch = await replicaStore.getEntity<DocumentRecord>("document", doc.id);
      expect(replicaDocAfterPatch?.data.contentMarkdown).toContain("2026-12-09");
      expect(replicaDocAfterPatch?.data.contentMarkdown).toContain("!p1");
    } finally {
      await handle.unmount();
    }
  });

  it("falls back to useLocalFirstMarkdownTaskPatch when online fetch throws a network error, and routes offline outline delete to useLocalFirstOutlineBatch", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const { engine, replicaStore, outboxStore } = createTestSyncHarness(true);
    const { doc, item } = makeMarkdownTaskFixture();
    const outlineDocId = asDocumentId("doc_outline_1");
    const outlineNode = makeTestNode({
      id: asOutlineNodeId("nod_outline_task_1"),
      documentId: outlineDocId,
      contentMarkdown: "Outline task",
      contentText: "Outline task",
      checked: false,
    });
    const outlineItem: WorkspaceTaskItem = {
      taskId: outlineNode.id,
      sourceEngine: "outline",
      node: outlineNode,
      document: {
        id: outlineDocId,
        title: "Daily",
        kind: "outline",
        spaceId: doc.spaceId,
        dailyDate: "2026-12-08",
        tags: [],
      },
      bindings: [],
    };

    await replicaStore.applyEntriesMonotonic([
      {
        key: `document:${doc.id}`,
        entityType: "document",
        entityId: doc.id,
        spaceId: doc.spaceId,
        documentId: doc.id,
        version: doc.version,
        updatedAt: doc.updatedAt,
        syncSeq: 1,
        data: doc,
      },
      {
        key: `outline_node:${outlineNode.id}`,
        entityType: "outline_node",
        entityId: outlineNode.id,
        spaceId: doc.spaceId,
        documentId: outlineDocId,
        version: null,
        updatedAt: outlineNode.updatedAt,
        syncSeq: 2,
        data: outlineNode,
      },
    ]);

    const queryClient = createTestQueryClient();
    const failingClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:0",
      fetch: () => Promise.reject(new TypeError("Failed to fetch")),
    });

    let capturedMutations: ReturnType<typeof useTasksMutations> | null = null;
    const Harness: React.FC = () => {
      const { t } = useInkadeTranslation();
      capturedMutations = useTasksMutations({
        t,
        isReadOnly: false,
        todayStr: "2026-12-08",
        tomorrowStr: "2026-12-09",
        quickAddPreset: "today",
        spaceFilter: null,
        spaces: [makeTestSpace({ id: doc.spaceId })],
        navigation: NOOP_NAV,
        onCreatedNode: () => {},
        onClearBatchSelection: () => {},
      });
      return null;
    };

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <Harness />
      </SyncEngineProvider>,
      { container: harness.container, client: failingClient, queryClient },
    );

    try {
      // Network failure on Markdown detail patch falls back to markdown_task.patch Outbox
      await act(async () => {
        await capturedMutations!.updateDetailMutation.mutateAsync({
          item,
          patch: { priority: "p2" },
        });
      });

      // Network failure on Outline delete falls back to outline.batch Outbox
      await act(async () => {
        await capturedMutations!.deleteTaskMutation.mutateAsync(outlineItem);
      });

      const records = await outboxStore.listMutations();
      expect(records.some((r) => r.op.kind === "markdown_task.patch")).toBe(true);
      expect(records.some((r) => r.op.kind === "outline.batch")).toBe(true);
    } finally {
      await handle.unmount();
    }
  });
});
