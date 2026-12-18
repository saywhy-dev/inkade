import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  decodeFilterRulesFromParam,
  type CaptureSource,
} from "@inkade/core";
import { act, createElement, useState } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { makeTestDoc } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { filterCommentReplyEntries, type UnifiedInboxEntry } from "./inbox-engine.ts";
import {
  INBOX_RULE_CATEGORY,
  INBOX_RULE_KIND,
  INBOX_RULE_ORIGIN,
  INBOX_RULE_SPACE,
  INBOX_RULE_UNREAD,
  INBOX_UNREAD_VALUE,
  hasInboxFilterRuleValue,
  matchesInboxFilterRules,
  toggleInboxFilterRuleValue,
  useInboxFilterController,
} from "./inbox-filter-rules.ts";

function makeClipEntry(
  id: string,
  spaceId: string,
  unread: boolean,
  sourceMeta?: Record<string, unknown> | null,
): Extract<UnifiedInboxEntry, { kind: "clip" }> {
  const doc = makeTestDoc({
    id: asDocumentId(id),
    spaceId: asSpaceId(spaceId),
    kind: "clip",
    title: id,
    slug: id,
    ...(sourceMeta !== undefined ? { sourceMeta } : {}),
  });
  return {
    id: `clip:${id}`,
    kind: "clip",
    bucket: "clips",
    priority: 4,
    doc,
    title: id,
    subtitle: "",
    sortAt: "2026-12-06T00:00:00.000Z",
    unread,
    snoozedUntil: null,
  };
}

describe("inbox-filter-rules & useInboxFilterController", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("matches is, is_any_of, and is_not rules across unread, space, kind, and category", () => {
    const clipA = makeClipEntry("doc_1", "spc_eng", true);
    const clipB = makeClipEntry("doc_2", "spc_design", false);

    expect(
      matchesInboxFilterRules(clipA, [
        { dimId: INBOX_RULE_UNREAD, operator: "is", values: [INBOX_UNREAD_VALUE] },
        { dimId: INBOX_RULE_SPACE, operator: "is_any_of", values: ["spc_eng", "spc_ops"] },
        { dimId: INBOX_RULE_KIND, operator: "is", values: ["clip"] },
      ]),
    ).toBe(true);

    expect(
      matchesInboxFilterRules(clipB, [
        { dimId: INBOX_RULE_SPACE, operator: "is_not", values: ["spc_design"] },
      ]),
    ).toBe(false);

    expect(
      matchesInboxFilterRules(clipA, [
        { dimId: INBOX_RULE_CATEGORY, operator: "is_not", values: ["digest"] },
      ]),
    ).toBe(true);
  });

  it("delegates state & canonical @inkade/core URL encoding to useViewFilterController", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let controller!: ReturnType<typeof useInboxFilterController>;

    function Probe() {
      const [filterParam, setFilterParam] = useState<string | undefined>(undefined);
      controller = useInboxFilterController({
        isUrlControlled: true,
        filterParam,
        onUrlPatch: (patch) => setFilterParam(patch.filter),
      });
      return null;
    }

    const handle = await renderWithApp(createElement(Probe), { container: harness.container });
    try {
      act(() => {
        controller.setFilterRules([
          { dimensionId: INBOX_RULE_SPACE, operator: "is_any_of", values: ["spc_eng", "spc_design"] },
          { dimensionId: INBOX_RULE_UNREAD, operator: "is_not", values: [INBOX_UNREAD_VALUE] },
        ]);
      });

      expect(controller.filterRules).toEqual([
        { dimensionId: INBOX_RULE_SPACE, operator: "is_any_of", values: ["spc_eng", "spc_design"] },
        { dimensionId: INBOX_RULE_UNREAD, operator: "is_not", values: [INBOX_UNREAD_VALUE] },
      ]);
      expect(decodeFilterRulesFromParam(controller.encodedFilterParam)).toEqual([
        { dimId: INBOX_RULE_SPACE, operator: "is_any_of", values: ["spc_eng", "spc_design"] },
        { dimId: INBOX_RULE_UNREAD, operator: "is_not", values: [INBOX_UNREAD_VALUE] },
      ]);

      act(() => {
        controller.clearRules();
      });
      expect(controller.filterRules).toEqual([]);
      expect(controller.encodedFilterParam).toBe("");
    } finally {
      await handle.unmount();
    }
  });

  it("hydrates legacy semicolon ?filter= bookmarks and re-emits canonical @inkade/core payloads on mutation", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let controller!: ReturnType<typeof useInboxFilterController>;

    function Probe() {
      const [filterParam, setFilterParam] = useState<string | undefined>(
        "space:is_any_of:spc_eng,spc_design;unread:is_not:unread",
      );
      controller = useInboxFilterController({
        isUrlControlled: true,
        filterParam,
        onUrlPatch: (patch) => setFilterParam(patch.filter),
      });
      return null;
    }

    const handle = await renderWithApp(createElement(Probe), { container: harness.container });
    try {
      expect(controller.filterRules).toEqual([
        { dimensionId: INBOX_RULE_SPACE, operator: "is_any_of", values: ["spc_eng", "spc_design"] },
        { dimensionId: INBOX_RULE_UNREAD, operator: "is_not", values: [INBOX_UNREAD_VALUE] },
      ]);

      act(() => {
        controller.toggleRuleValue(INBOX_RULE_KIND, "clip");
      });
      expect(decodeFilterRulesFromParam(controller.encodedFilterParam)).toEqual([
        { dimId: INBOX_RULE_SPACE, operator: "is_any_of", values: ["spc_eng", "spc_design"] },
        { dimId: INBOX_RULE_UNREAD, operator: "is_not", values: [INBOX_UNREAD_VALUE] },
        { dimId: INBOX_RULE_KIND, operator: "is", values: ["clip"] },
      ]);
    } finally {
      await handle.unmount();
    }
  });

  it("filters mobile vs web/unattributed capture origins and toggles mobile rules cleanly", () => {
    const mobileSources: readonly CaptureSource[] = [
      "mobile_quick",
      "mobile_share",
      "mobile_voice",
      "mobile_photo",
      "mobile_file",
    ];
    for (const source of mobileSources) {
      const mobileItem = makeClipEntry(`doc_${source}`, "spc_inbox", true, {
        captureSource: source,
        captureClient: "inkade-mobile/ios",
      });
      expect(
        matchesInboxFilterRules(mobileItem, [
          { dimId: INBOX_RULE_ORIGIN, operator: "is", values: ["mobile"] },
        ]),
      ).toBe(true);
      expect(
        matchesInboxFilterRules(mobileItem, [
          { dimId: INBOX_RULE_ORIGIN, operator: "is_not", values: ["mobile"] },
        ]),
      ).toBe(false);
    }

    const webItem = makeClipEntry("doc_web", "spc_inbox", true, { captureSource: "web_clipper" });
    const legacyItem = makeClipEntry("doc_legacy", "spc_inbox", true, null);
    expect(
      matchesInboxFilterRules(webItem, [
        { dimId: INBOX_RULE_ORIGIN, operator: "is", values: ["mobile"] },
      ]),
    ).toBe(false);
    expect(
      matchesInboxFilterRules(legacyItem, [
        { dimId: INBOX_RULE_ORIGIN, operator: "is", values: ["mobile"] },
      ]),
    ).toBe(false);
    expect(
      matchesInboxFilterRules(webItem, [
        { dimId: INBOX_RULE_ORIGIN, operator: "is_any_of", values: ["mobile", "web"] },
      ]),
    ).toBe(true);

    const toggledOn = toggleInboxFilterRuleValue([], INBOX_RULE_ORIGIN, "mobile");
    expect(toggledOn).toEqual([
      { dimensionId: INBOX_RULE_ORIGIN, operator: "is", values: ["mobile"] },
    ]);
    expect(hasInboxFilterRuleValue(toggledOn, INBOX_RULE_ORIGIN, "mobile")).toBe(true);
    expect(toggleInboxFilterRuleValue(toggledOn, INBOX_RULE_ORIGIN, "mobile")).toEqual([]);

    const mobileReplyDoc = makeClipEntry("doc_mob_rep", "spc_inbox", true, {
      captureSource: "mobile_voice",
    });
    const docsById = new Map([
      [mobileReplyDoc.doc.id, mobileReplyDoc.doc],
      [webItem.doc.id, webItem.doc],
    ]);
    const replies = [
      {
        kind: "comment_reply" as const,
        id: "rep_mob",
        targetType: "document" as const,
        targetId: mobileReplyDoc.doc.id,
        spaceId: asSpaceId("spc_inbox"),
        targetTitle: "Voice doc",
        commentId: asEntityCommentId("cmt_mob"),
        parentId: null,
        anchorKind: "text_quote" as const,
        quote: "quote",
        authorType: "agent" as const,
        bodyMarkdown: "reply",
        authorName: "Agent",
        commentStatus: "open" as const,
        isRead: false,
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
      {
        kind: "comment_reply" as const,
        id: "rep_web",
        targetType: "document" as const,
        targetId: webItem.doc.id,
        spaceId: asSpaceId("spc_inbox"),
        targetTitle: "Web clip",
        commentId: asEntityCommentId("cmt_web"),
        parentId: null,
        anchorKind: "text_quote" as const,
        quote: "quote",
        authorType: "agent" as const,
        bodyMarkdown: "reply",
        authorName: "Agent",
        commentStatus: "open" as const,
        isRead: false,
        updatedAt: "2026-12-06T00:00:00.000Z",
      },
    ];
    expect(
      filterCommentReplyEntries(replies, { docsById, originGroups: ["mobile"] }).map((r) => r.id),
    ).toEqual(["rep_mob"]);
  });
});
