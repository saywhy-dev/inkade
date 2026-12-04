import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type OutlineNode,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n, useInkadeTranslation } from "@inkade/i18n";
import { createInkadeClient, type DailyOutlineResponse, inkadeQueryKeys } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider } from "@inkade/ui";
import { useDailyMutations } from "./useDailyMutations.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
  });
  const keys = [
    "window",
    "document",
    "navigator",
    "Node",
    "Element",
    "HTMLElement",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const prev: Record<string, unknown> = {};
  for (const k of keys) prev[k] = (globalThis as Record<string, unknown>)[k];
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    Node: dom.window.Node,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  return {
    dom,
    cleanup: () => {
      for (const k of keys) (globalThis as Record<string, unknown>)[k] = prev[k];
      dom.window.close();
    },
  };
}

function makeDailyDoc(id: string, date: string): DocumentRecord {
  return {
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_daily"),
    kind: "outline",
    title: date,
    slug: date,
    dailyDate: date,
    contentMarkdown: "",
    contentText: "",
    excerpt: "",
    tags: [],
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: `${date}T00:00:00.000Z`,
    updatedAt: `${date}T00:00:00.000Z`,
  };
}

function makeNode(id: string, documentId: string, text: string): OutlineNode {
  return {
    id: asOutlineNodeId(id),
    documentId: asDocumentId(documentId),
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: text,
    contentText: text,
    checked: false,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
    deletedAt: null,
  };
}

describe("useDailyMutations cross-day cache isolation", () => {
  it("rolls back day 1 cache slot on error without touching day 2 cache after switching date", async () => {
    const { dom, cleanup } = setupDom();
    const container = dom.window.document.getElementById("root")!;
    const root = createRoot(container);

    try {
      const day1 = "2026-12-03";
      const day2 = "2026-12-04";
      const doc1 = makeDailyDoc("doc_day1", day1);
      const doc2 = makeDailyDoc("doc_day2", day2);
      const node1 = makeNode("node_day1", doc1.id, "Day 1 task");
      const node2 = makeNode("node_day2", doc2.id, "Day 2 task");

      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
      });
      queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(day1), {
        document: doc1,
        nodes: [node1],
        created: false,
      });
      queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(day2), {
        document: doc2,
        nodes: [node2],
        created: false,
      });

      let rejectUpdate!: (err: Error) => void;
      const client = createInkadeClient({
        baseUrl: "http://127.0.0.1:0",
        fetch: () => Promise.resolve(new Response("{}", { status: 200 })),
      });
      client.tasks.update = () =>
        new Promise((_, reject) => {
          rejectUpdate = reject;
        });

      let currentMutate!: ReturnType<typeof useDailyMutations>["updateNodeMutation"]["mutate"];

      function Harness({ activeDate, dailyDoc }: { activeDate: string; dailyDoc: DocumentRecord }) {
        const { t } = useInkadeTranslation();
        const mutations = useDailyMutations({
          t,
          activeDate,
          dailyDoc,
          docsById: new Map(),
          prevOutlineDocId: null,
          rolloverTodos: [],
          dismissRollover: () => {},
          quotingDocId: null,
          setQuotingDocId: () => {},
          setExtraRolloverDatesById: () => {},
          setSchedulePopoverTaskId: () => {},
          setRecentApprovalIds: () => {},
          setSteeringDraftById: () => {},
        });
        currentMutate = mutations.updateNodeMutation.mutate;
        return <div />;
      }

      const renderHarness = (activeDate: string, dailyDoc: DocumentRecord) => {
        act(() => {
          root.render(
            <InkadeI18nProvider>
              <QueryClientProvider client={queryClient}>
                <ToastProvider>
                  <InkadeSdkProvider client={client}>
                    <Harness activeDate={activeDate} dailyDoc={dailyDoc} />
                  </InkadeSdkProvider>
                </ToastProvider>
              </QueryClientProvider>
            </InkadeI18nProvider>,
          );
        });
      };

      renderHarness(day1, doc1);

      // Start optimistic mutation on day 1
      await act(async () => {
        currentMutate({ nodeId: node1.id, patch: { checked: true } });
        await Promise.resolve();
      });

      // Switch activeDate to day 2 before request completes
      renderHarness(day2, doc2);

      // Fail day 1 mutation
      await act(async () => {
        rejectUpdate(new Error("Network error"));
        await Promise.resolve();
        await Promise.resolve();
      });

      const day1Cache = queryClient.getQueryData<DailyOutlineResponse>(
        inkadeQueryKeys.dailyOutline(day1),
      );
      const day2Cache = queryClient.getQueryData<DailyOutlineResponse>(
        inkadeQueryKeys.dailyOutline(day2),
      );

      expect(day1Cache?.nodes[0]?.checked).toBe(false);
      expect(day2Cache?.document.id).toBe(doc2.id);
      expect(day2Cache?.nodes[0]?.id).toBe(node2.id);
    } finally {
      await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
        root.unmount();
      });
      cleanup();
    }
  });
});
