import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, decodeFilterRulesFromParam } from "@inkade/core";
import { act, createElement, useState } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { makeTestDoc } from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import {
  INBOX_RULE_CATEGORY,
  INBOX_RULE_KIND,
  INBOX_RULE_SPACE,
  INBOX_RULE_UNREAD,
  INBOX_UNREAD_VALUE,
  matchesInboxFilterRules,
  useInboxFilterController,
} from "./inbox-filter-rules.ts";

function makeClipEntry(id: string, spaceId: string, unread: boolean): UnifiedInboxEntry {
  const doc = makeTestDoc({
    id: asDocumentId(id),
    spaceId: asSpaceId(spaceId),
    kind: "clip",
    title: id,
    slug: id,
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
});
