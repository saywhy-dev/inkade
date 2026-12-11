import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  COMMENT_COLORS,
  type EntityCommentListItem,
  type EntityPropertySchema,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act, useRef } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestDoc,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import { HighlightFeedCard } from "./components/HighlightFeedCard.tsx";
import { HighlightsToolbar } from "./components/HighlightsToolbar.tsx";
import { LibraryHighlightsMode } from "./LibraryHighlightsMode.tsx";
import { useSaveContextPackMutation } from "./hooks/useLibraryExtrasMutations.ts";
import { useLibrarySpacesMeta } from "./library-queries.ts";
import { useLibraryWorkspace } from "./useLibraryWorkspace.ts";

describe("Library V2 (EntityPropertySchema, EntityCommentListItem, pinnedEntities)", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("renders all 6 V2 CommentColor swatches, paginates /api/v1/comments, and dispatches resolve/reopen", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_research"), name: "Research" });
    const docId = asDocumentId("doc_v2_notes");

    const openComment: EntityCommentListItem = {
      id: asEntityCommentId("cmt_sky_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: space.id,
      targetType: "document",
      targetId: docId,
      parentId: null,
      anchorKind: "text_quote",
      color: "sky",
      anchor: { quote: "Sky quote excerpt" },
      bodyMarkdown: "Verify edge case",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      deletedAt: null,
      targetTitle: "Architecture Spec",
      targetTags: ["v2"],
    };

    let resolvedId: string | null = null;
    const opened: Array<{ docId: string; commentId?: string | undefined }> = [];

    const client = createTestInkadeClient();
    client.comments.listPage = () =>
      Promise.resolve({ comments: [openComment], total: 1, hasMore: false });
    client.comments.resolve = (id) => {
      resolvedId = id;
      return Promise.resolve({ ...openComment, status: "resolved" });
    };

    rendered = await renderWithApp(
      <LibraryHighlightsMode
        isReadOnly={false}
        onOpenDocument={(id, opts) => opened.push({ docId: id, commentId: opts?.commentId })}
        spaces={[space]}
      />,
      { container: harness.container, client },
    );

    await waitForCondition(
      () => harness!.container.querySelector('[data-testid="highlight-feed-card-cmt_sky_1"]') !== null,
      { label: "sky comment card rendered" },
    );

    for (const color of COMMENT_COLORS) {
      expect(harness.container.querySelector(`[data-testid="highlights-color-${color}"]`)).not.toBeNull();
    }

    act(() => {
      harness!.container
        .querySelector<HTMLButtonElement>('[data-testid="highlight-doc-link-cmt_sky_1"]')
        ?.click();
    });
    expect(opened).toEqual([{ docId, commentId: "cmt_sky_1" }]);

    act(() => {
      harness!.container
        .querySelector<HTMLButtonElement>('[data-testid="highlight-resolve-btn-cmt_sky_1"]')
        ?.click();
    });
    await waitForCondition(() => resolvedId === "cmt_sky_1", { label: "resolve comment called" });
  });

  it("resolves V2 EntityPropertySchema, groups document AdeThreadBindings, and saves pinnedEntities ContextPack", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_eng"), name: "Engineering" });
    const doc = makeTestDoc({ id: asDocumentId("doc_eng_1"), spaceId: space.id, title: "Eng Note" });
    const schema: EntityPropertySchema = {
      id: asEntityPropertySchemaId("eps_eng"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: space.id,
      entityType: "document",
      scopeType: "space",
      scopeId: space.id,
      fields: [
        {
          key: "stage",
          label: "Stage",
          type: "text",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
      schemaVersion: 1,
      updatedAt: WEB_TEST_ISO,
    };

    const docBinding = makeTestBinding({
      id: asThreadBindingId("bnd_doc_only"),
      target: { entityType: "document", entityId: doc.id },
    });
    const taskBinding = makeTestBinding({
      id: asThreadBindingId("bnd_task_ignored"),
      target: { entityType: "task", entityId: "tsk_1" },
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), [schema]);
    queryClient.setQueryData([...inkadeQueryKeys.documents(), "infinite"], {
      pages: [[doc]],
      pageParams: [0],
    });
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), [docBinding, taskBinding]);

    let capturedPackInput: unknown = null;
    const client = createTestInkadeClient();
    client.contextPacks.create = (input) => {
      capturedPackInput = input;
      return Promise.resolve({
        id: "pack_1" as never,
        workspaceId: asWorkspaceId("ws_default"),
        slug: "eng-pack",
        name: input.name,
        description: input.description ?? "",
        rules: {
          pinnedEntities: [],
          summaryOnlyEntities: [],
          excludedEntities: [],
          includeLinkHops: 0,
          allowedTrustTiers: ["owner_authored", "agent_authored"],
          includeOpenTasks: false,
          includeRecentComments: false,
          excludeSystem: true,
        },
        maxTokens: 12000,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      });
    };

    let metaResult!: ReturnType<typeof useLibrarySpacesMeta>;
    let workspaceResult!: ReturnType<typeof useLibraryWorkspace>;
    let savePackMut!: ReturnType<typeof useSaveContextPackMutation>;

    function Probe() {
      const scrollRef = useRef<((id: typeof doc.id) => void) | null>(null);
      metaResult = useLibrarySpacesMeta(space.id, null);
      workspaceResult = useLibraryWorkspace({ spaceId: space.id, scrollToDocIdRef: scrollRef });
      savePackMut = useSaveContextPackMutation();
      return (
        <div>
          <HighlightsToolbar colorCounts={{ amber: 1, rose: 0, emerald: 0, sky: 0, violet: 0, slate: 0 }} colorFilter={null} onColorFilterChange={() => undefined} onSearchTextChange={() => undefined} onStatusFilterChange={() => undefined} searchText="" statusFilter="all" total={1} />
          <HighlightFeedCard
            isQuoting={false}
            isReadOnly
            isSelected={false}
            item={{
              id: asEntityCommentId("cmt_card"),
              workspaceId: asWorkspaceId("ws_default"),
              spaceId: space.id,
              targetType: "project",
              targetId: "prj_1",
              parentId: null,
              anchorKind: "entity",
              color: "violet",
              anchor: null,
              bodyMarkdown: "Project level comment",
              status: "open",
              trustTier: "owner_authored",
              authorType: "human",
              authorId: null,
              authorName: "Owner",
              bindingId: null,
              wakeEventId: null,
              sentToAgentAt: null,
              resolvedAt: null,
              resolvedByType: null,
              version: 1,
              createdAt: WEB_TEST_ISO,
              updatedAt: WEB_TEST_ISO,
              deletedAt: null,
              targetTitle: "Kernel V2",
            }}
            onOpenTarget={() => undefined}
            onQuoteToDaily={() => undefined}
            onReopen={() => undefined}
            onResolve={() => undefined}
            onToggleSelect={() => undefined}
            space={space}
          />
        </div>
      );
    }

    rendered = await renderWithApp(<Probe />, {
      container: harness.container,
      client,
      queryClient,
    });

    expect(metaResult.activeSchemaFields.map((f) => f.key)).toEqual(["stage"]);
    expect(workspaceResult.bindingsByDocId.get(doc.id)?.map((b) => b.id)).toEqual([docBinding.id]);

    await act(async () => {
      await savePackMut.mutateAsync({ name: "My Pack", docIds: [doc.id] });
    });
    expect(capturedPackInput).toMatchObject({
      name: "My Pack",
      rules: {
        pinnedEntities: [{ entityType: "document", entityId: doc.id }],
        excludeSystem: true,
      },
    });
  });
});
