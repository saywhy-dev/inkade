import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  asDocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type SavedViewFilter,
  type UpdateDocumentInput,
} from "@inkade/core";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import { act } from "react";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { useLibraryMutations } from "./useLibraryMutations.ts";

const DOC_ID = asDocumentId("doc_inline_edit");

/** `gcTime: 0` would evict the seeded row before the mutation observes it. */
function createSeededQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
      mutations: { retry: false },
    },
  });
}
const DOC_SPACE = "spc_research";

function makeSummary(overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  const { contentMarkdown: _markdown, contentText: _text, ...summary } = makeTestDoc({
    id: DOC_ID,
    properties: { fieldA: "old-a", fieldB: "old-b" },
    tags: ["alpha"],
    ...overrides,
  });
  return summary as DocumentSummary;
}

type DocumentsUpdate = (id: string, input: UpdateDocumentInput) => Promise<DocumentRecord>;

function installRecordingClient(): {
  readonly client: InkadeClient;
  readonly calls: Array<{ readonly id: string; readonly input: UpdateDocumentInput }>;
} {
  const calls: Array<{ id: string; input: UpdateDocumentInput }> = [];
  const client = createTestInkadeClient();
  const update: DocumentsUpdate = (id, input) => {
    calls.push({ id, input });
    return Promise.resolve(
      makeTestDoc({
        id: asDocumentId(id),
        properties: (input.properties ?? null) as Record<string, unknown> | null,
        tags: input.tags ?? [],
      }),
    );
  };
  Object.defineProperty(client.documents, "update", {
    configurable: true,
    value: mock(update),
  });
  return { client, calls };
}

function createHarness(t: (key: string, values?: Record<string, unknown>) => string) {
  return {
    t,
    activeSavedView: null,
    currentViewFilterSnapshot: {} as SavedViewFilter,
    selectedDocs: [],
    selectedDocId: null,
    studioDocId: null,
    onClearSelection: () => undefined,
    onClearSelectedDoc: () => undefined,
    onClearStudioDoc: () => undefined,
    onClearPriorityEditor: () => undefined,
    onBulkTagApplied: () => undefined,
  };
}

const tStub = ((key: string) => key) as unknown as ReturnType<
  typeof import("@inkade/i18n").useInkadeTranslation
>["t"];

describe("Library inline property/tag edits", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  test("two rapid property edits compose instead of the second reverting the first", async () => {
    const queryClient = createSeededQueryClient();
    const summary = makeSummary();
    queryClient.setQueryData<InfiniteData<{ documents: readonly DocumentSummary[] }, number>>(
      inkadeQueryKeys.infiniteDocuments({}),
      {
        pages: [{ documents: [summary], total: 1, hasMore: false }],
        pageParams: [0],
      } as never,
    );
    const { client, calls } = installRecordingClient();
    let releaseFirst: (() => void) | null = null;
    const deferred = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstCall = true;
    (client.documents.update as unknown as { mockImplementation: (fn: unknown) => void }).mockImplementation(
      (id: string, input: UpdateDocumentInput) => {
        calls.push({ id, input });
        if (firstCall) {
          firstCall = false;
          return deferred.then(() =>
            makeTestDoc({
              id: asDocumentId(id),
              properties: (input.properties ?? null) as Record<string, unknown> | null,
            }),
          );
        }
        return Promise.resolve(
          makeTestDoc({
            id: asDocumentId(id),
            properties: (input.properties ?? null) as Record<string, unknown> | null,
          }),
        );
      },
    );

    const actions: {
      current: ReturnType<typeof useLibraryMutations> | null;
    } = { current: null };
    function Probe(): null {
      actions.current = useLibraryMutations(createHarness(tStub));
      return null;
    }
    const rendered = await renderWithApp(<Probe />, { client, queryClient });

    await act(async () => {
      actions.current!.quickUpdatePropertiesMutation.mutate({
        docId: DOC_ID,
        changes: { fieldA: "next-a" },
      });
      actions.current!.quickUpdatePropertiesMutation.mutate({
        docId: DOC_ID,
        changes: { fieldB: "next-b" },
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    // The second whole-map write must wait for the first one, so it can rebase on its result.
    expect(calls).toHaveLength(1);

    // The cached row already reflects both edits (optimistic merge).
    const cached = queryClient.getQueryData<InfiniteData<{ documents: readonly DocumentSummary[] }>>(
      inkadeQueryKeys.infiniteDocuments({}),
    );
    expect(cached?.pages[0]?.documents[0]?.properties).toEqual({
      fieldA: "next-a",
      fieldB: "next-b",
    });

    await act(async () => {
      releaseFirst?.();
      await deferred;
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitForCondition(() => calls.length >= 2);

    expect(calls[1]?.input.properties).toEqual({ fieldA: "next-a", fieldB: "next-b" });

    await rendered.unmount();
    expect(DOC_SPACE).toBe("spc_research");
  });

  test("two rapid tag additions compose instead of the second dropping the first", async () => {
    const queryClient = createSeededQueryClient();
    const summary = makeSummary({ tags: ["alpha"] });
    queryClient.setQueryData<InfiniteData<{ documents: readonly DocumentSummary[] }, number>>(
      inkadeQueryKeys.infiniteDocuments({}),
      { pages: [{ documents: [summary], total: 1, hasMore: false }], pageParams: [0] } as never,
    );
    const { client, calls } = installRecordingClient();

    const actions: { current: ReturnType<typeof useLibraryMutations> | null } = { current: null };
    function Probe(): null {
      actions.current = useLibraryMutations(createHarness(tStub));
      return null;
    }
    const rendered = await renderWithApp(<Probe />, { client, queryClient });

    await act(async () => {
      actions.current!.quickUpdateTagsMutation.mutate({ docId: DOC_ID, addTags: ["beta"] });
      actions.current!.quickUpdateTagsMutation.mutate({ docId: DOC_ID, addTags: ["gamma"] });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitForCondition(() => calls.length >= 2);

    expect(calls.at(-1)?.input.tags).toEqual(["alpha", "beta", "gamma"]);

    await rendered.unmount();
  });

  test("board moves only send the grouped field so sibling properties survive", async () => {
    const queryClient = createSeededQueryClient();
    const summary = makeSummary({ properties: { fieldA: "old-a", fieldB: "old-b" } });
    queryClient.setQueryData<InfiniteData<{ documents: readonly DocumentSummary[] }, number>>(
      inkadeQueryKeys.infiniteDocuments({}),
      { pages: [{ documents: [summary], total: 1, hasMore: false }], pageParams: [0] } as never,
    );
    const { client, calls } = installRecordingClient();

    const actions: { current: ReturnType<typeof useLibraryMutations> | null } = { current: null };
    function Probe(): null {
      actions.current = useLibraryMutations(createHarness(tStub));
      return null;
    }
    const rendered = await renderWithApp(<Probe />, { client, queryClient });

    await act(async () => {
      actions.current!.quickUpdatePropertiesMutation.mutate({
        docId: DOC_ID,
        changes: { fieldB: null },
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitForCondition(() => calls.length >= 1);

    expect(calls[0]?.input.properties).toEqual({ fieldA: "old-a" });

    await rendered.unmount();
  });
});
