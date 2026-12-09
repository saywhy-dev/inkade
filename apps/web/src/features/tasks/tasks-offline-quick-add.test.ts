import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { QueryClient } from "@tanstack/react-query";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createQuickAddTaskOffline } from "./tasks-offline-quick-add.ts";

const DAILY_DOC_ID = asDocumentId("doc_daily_2026_12_11");
const CREATED_NODE_ID = asOutlineNodeId("nod_offline_created");

function makeCreatedNode(contentMarkdown: string): OutlineNode {
  return {
    id: CREATED_NODE_ID,
    documentId: DAILY_DOC_ID,
    parentNodeId: null,
    orderKey: "a1",
    contentMarkdown,
    contentText: contentMarkdown,
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    deletedAt: null,
    createdAt: "2026-12-10T08:00:00.000Z",
    updatedAt: "2026-12-10T08:00:00.000Z",
  };
}

function seedDailyOutline(queryClient: QueryClient, date: string): void {
  queryClient.setQueryData(inkadeQueryKeys.dailyOutline(date), {
    document: { id: DAILY_DOC_ID, title: date, dailyDate: date },
    nodes: [],
  });
}

describe("createQuickAddTaskOffline", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  test("creates the quick-added task in the cached daily outline with parsed scheduling", async () => {
    const queryClient = new QueryClient();
    // "明天" resolves to the next day, so that day's outline is the offline target.
    seedDailyOutline(queryClient, "2026-12-11");
    const batches: Array<{ documentId: string; dailyDate: string | undefined }> = [];

    const result = await createQuickAddTaskOffline({
      queryClient,
      vars: { rawText: "写周报 明天" },
      input: {
        title: "写周报 明天",
        parseQuickSyntax: true,
        referenceDate: "2026-12-10",
        scheduledDate: "2026-12-11",
        scheduledSlot: "today",
      },
      todayStr: "2026-12-10",
      unavailableMessage: "offline unavailable",
      createBatch: (batch) => {
        batches.push({ documentId: batch.documentId, dailyDate: batch.dailyDate });
        expect(batch.operations).toHaveLength(1);
        const operation = batch.operations[0] as {
          op: string;
          contentMarkdown: string;
          scheduledDate: string | null;
          scheduledSlot?: string;
        };
        expect(operation.op).toBe("create");
        // Quick syntax is stripped from the persisted title.
        expect(operation.contentMarkdown).toBe("写周报");
        expect(operation.scheduledDate).toBe("2026-12-11");
        expect(operation.scheduledSlot).toBe("today");
        return Promise.resolve({ nodes: [makeCreatedNode("写周报")], tempIdMap: {} });
      },
    });

    expect(batches).toEqual([{ documentId: DAILY_DOC_ID, dailyDate: "2026-12-11" }]);
    expect(result.node.id).toBe(CREATED_NODE_ID);
  });

  test("uses an explicit document id when quick add happens inside a document", async () => {
    const queryClient = new QueryClient();
    const explicitDocId = asDocumentId("doc_space_tasks");
    const seen: string[] = [];

    await createQuickAddTaskOffline({
      queryClient,
      vars: { rawText: "Review PR", documentId: explicitDocId },
      input: { title: "Review PR", parseQuickSyntax: true, scheduledDate: null },
      todayStr: "2026-12-10",
      unavailableMessage: "offline unavailable",
      createBatch: (batch) => {
        seen.push(batch.documentId);
        return Promise.resolve({
          nodes: [makeCreatedNode("Review PR")],
          tempIdMap: {},
        });
      },
    });

    expect(seen).toEqual([explicitDocId]);
  });

  test("refuses to invent a destination when no daily outline is cached offline", async () => {
    const queryClient = new QueryClient();

    const attempt = createQuickAddTaskOffline({
        queryClient,
        vars: { rawText: "Volume 2" },
        input: { title: "Volume 2", parseQuickSyntax: true, scheduledDate: "2026-12-11" },
        todayStr: "2026-12-10",
        unavailableMessage: "offline unavailable",
      createBatch: () => Promise.resolve({ nodes: [], tempIdMap: {} }),
    });

    let failure: unknown = null;
    try {
      await attempt;
    } catch (err) {
      failure = err;
    }
    expect(failure instanceof Error ? failure.message : "").toBe("offline unavailable");
  });
});
