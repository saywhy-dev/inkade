import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asEntityCommentId, type EntityCommentRecord } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { renderToStaticMarkup } from "react-dom/server";
import {
  MarginaliaHighlightCard,
  type MarginaliaCommentCardActions,
  type MarginaliaCommentCardState,
} from "./MarginaliaHighlightCard.tsx";

const COMMENT: EntityCommentRecord = {
  id: asEntityCommentId("cmt_craft_1"),
  workspaceId: "ws_1" as EntityCommentRecord["workspaceId"],
  spaceId: "spc_1" as EntityCommentRecord["spaceId"],
  targetType: "document",
  targetId: asDocumentId("doc_craft_1"),
  parentId: null,
  anchorKind: "text_quote",
  color: "amber",
  anchor: { quote: "Quoted sentence", prefixContext: "", suffixContext: "" },
  bodyMarkdown: "",
  status: "open",
  trustTier: "owner_authored",
  authorType: "human",
  authorId: null,
  authorName: "",
  bindingId: null,
  wakeEventId: null,
  sentToAgentAt: null,
  resolvedAt: null,
  resolvedByType: null,
  version: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  deletedAt: null,
};

const STATE: MarginaliaCommentCardState = {
  isActive: false,
  isHovered: false,
  isDrifted: false,
  isEditing: false,
  isExpanded: false,
  isSending: false,
  isReplying: false,
  bodyDraft: "",
  replyDraft: "",
  sessionPickerOpen: false,
  readOnly: false,
  canAddComment: true,
  canSendToAgent: false,
};

const ACTIONS: MarginaliaCommentCardActions = {
  onSelectComment: () => undefined,
  onToggleExpand: () => undefined,
  onToggleEdit: () => undefined,
  onBodyDraftChange: () => undefined,
  onCancelEdit: () => undefined,
  onSaveEdit: () => undefined,
  onUpdateComment: () => undefined,
  onDeleteComment: () => undefined,
  onResolveComment: () => undefined,
  onAskFromComment: () => undefined,
  onConvertToTask: () => undefined,
  onReplyDraftChange: () => undefined,
  onSubmitReply: () => Promise.resolve(),
  onSessionPickerOpenChange: () => undefined,
  onDispatchToAgent: () => Promise.resolve(),
};

describe("MarginaliaHighlightCard action hit targets", () => {
  beforeAll(() => {
    initInkadeI18n("en-US");
  });

  afterAll(() => {
    initInkadeI18n("zh-CN");
  });

  it("renders larger icon-sm floating header actions with size-4 glyphs", () => {
    const html = renderToStaticMarkup(
      <MarginaliaHighlightCard
        actions={ACTIONS}
        item={{ comment: COMMENT, replies: [], bindings: [], onlineBridgeSessions: [] }}
        state={STATE}
      />,
    );
    const actionLabels = [
      "Mark resolved",
      "Edit note",
      "Ask Agent",
      "Convert to task",
      "Delete highlight",
    ];
    for (const label of actionLabels) {
      const match = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`));
      expect(match, `button ${label}`).not.toBeNull();
      expect(match?.[0]).toContain("size-8 sm:size-7");
      expect(match?.[0]).not.toContain("size-7 sm:size-6");
    }
    expect(html).toMatch(/<svg[^>]*class="[^"]*size-4/);
  });
});
