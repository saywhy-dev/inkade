import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asAuditBatchId,
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  type AuditBatchDigestSummary,
  type InboxFeedItem,
} from "@inkade/core";
import { t } from "@inkade/i18n";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { makeTestBinding, makeTestDoc, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { InboxBindingContextList } from "./InboxBindingContextList.tsx";
import { InboxConflictView } from "./InboxConflictView.tsx";
import {
  getBindingAnchorNodeId,
  getBindingAnchorSelection,
  getBindingDocumentId,
  getConflictDocumentId,
  resolveBindingTargetTitle,
} from "./inbox-binding-helpers.ts";
import {
  extractDocsAndCommentRepliesFromFeed,
  filterCommentReplyEntries,
} from "./inbox-engine.ts";
import { buildDocLatestBatchMap } from "./useInboxAgentControl.ts";

describe("Inbox V2 polymorphic target & comment_reply contracts", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("extracts V2 target, anchor, and doc titles from polymorphic AdeThreadBinding & ThreadConflictItem", () => {
    const docBinding = makeTestBinding({
      target: { entityType: "document", entityId: "doc_arch_1" },
      targetTitle: "Architecture V2",
      anchor: { nodeId: "nod_abc123", selectionAnchor: { quote: "Key invariant", headingSlug: "invariants" } },
    });
    const taskBinding = makeTestBinding({
      id: asThreadBindingId("bnd_task_1"),
      target: { entityType: "task", entityId: "tsk_99" },
      targetTitle: "Ship M6",
      anchor: null,
    });

    expect(getBindingDocumentId(docBinding)).toBe(asDocumentId("doc_arch_1"));
    expect(getBindingDocumentId(taskBinding)).toBeNull();
    expect(getBindingAnchorNodeId(docBinding)).toBe(asOutlineNodeId("nod_abc123"));
    expect(getBindingAnchorSelection(docBinding)).toEqual({
      quote: "Key invariant",
      headingSlug: "invariants",
    });
    expect(resolveBindingTargetTitle(taskBinding)).toBe("Ship M6");

    const docsById = new Map([[asDocumentId("doc_arch_1"), makeTestDoc({ id: asDocumentId("doc_arch_1"), title: "Live Title" })]]);
    expect(resolveBindingTargetTitle(docBinding, docsById)).toBe("Live Title");
    expect(
      getConflictDocumentId({ target: { entityType: "task", entityId: "tsk_99" } }),
    ).toBeNull();
    expect(
      getConflictDocumentId({ target: { entityType: "document", entityId: "doc_arch_1" } }),
    ).toBe(asDocumentId("doc_arch_1"));
  });

  it("extracts and filters V2 comment_reply items and builds batch map from EntityRef targets", () => {
    const doc = makeTestDoc({ id: asDocumentId("doc_feed_1"), kind: "article" });
    const feedItems: InboxFeedItem[] = [
      {
        kind: "triage",
        id: "triage:doc_feed_1",
        documentId: doc.id,
        spaceId: doc.spaceId,
        documentKind: doc.kind,
        title: doc.title,
        updatedAt: WEB_TEST_ISO,
        isRead: false,
        document: doc,
      },
      {
        kind: "comment_reply",
        id: "cmr_doc_1",
        commentId: asEntityCommentId("cmt_1"),
        parentId: null,
        targetType: "document",
        targetId: doc.id,
        targetTitle: "Design Doc",
        spaceId: asSpaceId("spc_research"),
        anchorKind: "text_quote",
        quote: "Scope boundary",
        authorType: "agent",
        authorName: "Reviewer",
        bodyMarkdown: "Verified SQL pushdown",
        commentStatus: "open",
        updatedAt: "2026-12-05T10:00:00.000Z",
        isRead: false,
      },
      {
        kind: "comment_reply",
        id: "cmr_task_1",
        commentId: asEntityCommentId("cmt_2"),
        parentId: null,
        targetType: "task",
        targetId: "tsk_1",
        targetTitle: "Migrate Inbox",
        spaceId: asSpaceId("spc_ops"),
        anchorKind: "entity",
        quote: "",
        authorType: "human",
        authorName: "Euan",
        bodyMarkdown: "Looks solid",
        commentStatus: "resolved",
        updatedAt: "2026-12-06T10:00:00.000Z",
        isRead: true,
      },
    ];

    const extracted = extractDocsAndCommentRepliesFromFeed(feedItems);
    expect(extracted.docs).toHaveLength(1);
    expect(extracted.commentReplies).toHaveLength(2);

    const unreadOnly = filterCommentReplyEntries(extracted.commentReplies, { unreadOnly: true });
    expect(unreadOnly.map((r) => r.id)).toEqual(["cmr_doc_1"]);

    const articleFiltered = filterCommentReplyEntries(extracted.commentReplies, {
      docKinds: ["article"],
      docsById: new Map([[doc.id, doc]]),
    });
    expect(articleFiltered.map((r) => r.id)).toEqual(["cmr_doc_1"]);

    const batchId = asAuditBatchId("bat_v2_1");
    const batches: AuditBatchDigestSummary[] = [
      {
        batchId,
        executionMode: "autonomous",
        tokenId: null,
        tokenName: "Codex",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        targets: [
          { entityType: "document", entityId: doc.id },
          { entityType: "task", entityId: "tsk_1" },
        ],
        mutationCount: 2,
        reversible: true,
        reversed: false,
        summary: "Applied V2 edits",
      },
    ];
    const map = buildDocLatestBatchMap(batches, [], t);
    expect(map[doc.id]?.batchId).toBe(batchId);
    expect(map["tsk_1"]).toBeUndefined();
  });

  it("renders InboxBindingContextList and InboxConflictView for V2 polymorphic task & document targets", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const taskBinding = makeTestBinding({
      id: asThreadBindingId("bnd_race_1"),
      target: { entityType: "task", entityId: "tsk_race_1" },
      targetTitle: "Concurrent Sync Migration",
      anchor: { quote: "Sync loop", headingSlug: "phase-2" },
      status: "running",
    });

    rendered = await renderWithApp(
      <div>
        <InboxBindingContextList binding={taskBinding} />
        <InboxConflictView
          docTitlesRecord={{ "task:tsk_race_1": "Concurrent Sync Migration" }}
          item={{
            id: "cfl:task:tsk_race_1:delegate_race",
            kind: "conflict",
            bucket: "exceptions",
            priority: 1,
            sortAt: WEB_TEST_ISO,
            title: "Concurrent Sync Migration",
            subtitle: "2 active bindings claim task",
            unread: true,
            snoozedUntil: null,
            conflict: {
              entityKey: "task:tsk_race_1",
              target: { entityType: "task", entityId: "tsk_race_1" },
              scope: "delegate_race",
              nodeId: null,
              bindingIds: [taskBinding.id],
              bindings: [taskBinding],
              reason: "2 active bindings claim task",
            },
          }}
          metaControls={null}
          onBackToQueue={() => undefined}
          onChangeSteeringDraft={() => undefined}
          onOpenDocument={() => undefined}
          onOpenThreads={() => undefined}
          onSteer={() => undefined}
          onToggleSteeringMode={() => undefined}
          steerPending={false}
          steeringDraftById={{}}
          steeringModeById={{}}
          targetDoc={undefined}
        />
      </div>,
      { container: harness.container },
    );

    expect(harness.container.textContent).toContain("Concurrent Sync Migration · #phase-2");
    expect(harness.container.textContent).toContain("Task delegation race");
  });
});
