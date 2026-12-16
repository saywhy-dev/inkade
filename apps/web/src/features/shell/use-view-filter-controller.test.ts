import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  type CanonicalFilterRule,
  type LegacyScalarFilterParams,
} from "@inkade/core";
import { act, createElement, useState } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  buildLegacyScalarPatch,
  countNonScalarRules,
  decodeViewFilterParam,
  encodeViewFilterParam,
  replaceSingleCanonicalRule,
  resolveSingleInclusionValue,
  useViewFilterController,
  type ViewFilterController,
  type ViewFilterControllerCommit,
} from "./use-view-filter-controller.ts";

describe("useViewFilterController", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("supports add, toggle multi-select (is -> is_any_of), is_not, remove, and clear cleanly in uncontrolled mode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let controller!: ViewFilterController;

    function Probe({ seedKey = "default" }: { readonly seedKey?: string }) {
      controller = useViewFilterController({
        isUrlControlled: false,
        seedKey,
        legacyScalars: { space: "spc_home" },
      });
      return null;
    }

    const handle = await renderWithApp(createElement(Probe), { container: harness.container });
    try {
      expect(controller.rules).toEqual([{ dimId: "space", operator: "is", values: ["spc_home"] }]);
      expect(controller.activeFilterCount).toBe(1);

      act(() => {
        controller.toggleRuleValue("tag", "roadmap");
      });
      expect(controller.rules).toEqual([
        { dimId: "space", operator: "is", values: ["spc_home"] },
        { dimId: "tag", operator: "is", values: ["roadmap"] },
      ]);

      // Adding a 2nd value promotes operator from is -> is_any_of
      act(() => {
        controller.toggleRuleValue("tag", "design");
      });
      expect(controller.rules[1]).toEqual({
        dimId: "tag",
        operator: "is_any_of",
        values: ["roadmap", "design"],
      });
      expect(controller.legacyScalarPatch.tag).toBeUndefined();
      expect(controller.legacyScalarPatch.space).toBe("spc_home");

      // Switching to exclusion preserves all values and clears legacy scalar
      act(() => {
        controller.setRuleOperator("tag", "is_not");
      });
      expect(controller.rules[1]).toEqual({
        dimId: "tag",
        operator: "is_not",
        values: ["roadmap", "design"],
      });
      expect(controller.legacyScalarPatch.tag).toBeUndefined();

      // Encoding round-trips cleanly via @inkade/core base64url JSON codec
      const decoded = decodeFilterRulesFromParam(controller.encodedFilterParam);
      expect(decoded).toEqual([...controller.rules]);

      // Switching back to positive preserves is_any_of, then removing 1 value collapses back to is
      act(() => {
        controller.setRuleOperator("tag", "is");
      });
      expect(controller.rules[1]?.operator).toBe("is_any_of");

      act(() => {
        controller.toggleRuleValue("tag", "roadmap");
      });
      expect(controller.rules[1]).toEqual({
        dimId: "tag",
        operator: "is",
        values: ["design"],
      });
      expect(controller.legacyScalarPatch.tag).toBe("design");

      act(() => {
        controller.addRule({ dimId: "priority", operator: "is", values: ["p1"] });
      });
      expect(controller.activeFilterCount).toBe(3);

      act(() => {
        controller.removeRule("space");
      });
      expect(controller.activeFilterCount).toBe(2);

      act(() => {
        controller.clearRules();
      });
      expect(controller.rules).toEqual([]);
      expect(controller.activeFilterCount).toBe(0);
      expect(controller.encodedFilterParam).toBe("");

      // Changing seedKey resets uncontrolled state to the new view seed
      await handle.rerender(createElement(Probe, { seedKey: "saved_view_2" }));
      expect(controller.rules).toEqual([{ dimId: "space", operator: "is", values: ["spc_home"] }]);
    } finally {
      await handle.unmount();
    }
  });

  it("uses URL params as single source of truth with zero stale-seed reset when router echoes patches", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let controller!: ViewFilterController;
    const commits: ViewFilterControllerCommit[] = [];

    interface UrlState extends LegacyScalarFilterParams {
      readonly filter?: string | undefined;
    }

    function RouterProbe({ initialUrl }: { readonly initialUrl: UrlState }) {
      const [url, setUrl] = useState<UrlState>(initialUrl);
      controller = useViewFilterController({
        isUrlControlled: true,
        filterParam: url.filter,
        legacyScalars: {
          space: url.space,
          spaceId: url.spaceId,
          tag: url.tag,
          kind: url.kind,
          priority: url.priority,
        },
        onSyncUrl: (commit) => {
          commits.push(commit);
          setUrl({
            filter: commit.encodedFilterParam || undefined,
            ...commit.legacyScalarPatch,
          });
        },
      });
      return null;
    }

    // Seed initially from legacy scalar ?tag=ux&kind=article (without ?filter=)
    let savedEncoded = "";
    const handle = await renderWithApp(
      createElement(RouterProbe, { initialUrl: { tag: "ux", kind: "article" } }),
      { container: harness.container },
    );
    try {
      expect(controller.rules).toEqual([
        { dimId: "tag", operator: "is", values: ["ux"] },
        { dimId: "kind", operator: "is", values: ["article"] },
      ]);

      // Multi-select tag -> promotes to is_any_of, clears scalar ?tag=undefined, keeps ?kind=article
      act(() => {
        controller.toggleRuleValue("tag", "release");
      });
      expect(controller.rules).toEqual([
        { dimId: "tag", operator: "is_any_of", values: ["ux", "release"] },
        { dimId: "kind", operator: "is", values: ["article"] },
      ]);
      expect(commits.at(-1)?.legacyScalarPatch.tag).toBeUndefined();
      expect(commits.at(-1)?.legacyScalarPatch.kind).toBe("article");

      // Switch tag to is_not and kind to is_any_of -> neither scalar leaks back to overwrite rules
      act(() => {
        controller.setRuleOperator("tag", "is_not");
        controller.toggleRuleValue("kind", "clip");
      });
      expect(controller.rules).toEqual([
        { dimId: "tag", operator: "is_not", values: ["ux", "release"] },
        { dimId: "kind", operator: "is_any_of", values: ["article", "clip"] },
      ]);
      expect(commits.at(-1)?.legacyScalarPatch).toEqual({
        space: undefined,
        spaceId: undefined,
        tag: undefined,
        kind: undefined,
        priority: undefined,
      });

      savedEncoded = encodeFilterRulesToParam(controller.rules);
    } finally {
      await handle.unmount();
    }

    // Cold-start roundtrip from canonical @inkade/core encoded param
    const coldContainer = harness.reset();
    const coldHandle = await renderWithApp(
      createElement(RouterProbe, { initialUrl: { filter: savedEncoded } }),
      { container: coldContainer },
    );
    try {
      expect(controller.rules).toEqual([
        { dimId: "tag", operator: "is_not", values: ["ux", "release"] },
        { dimId: "kind", operator: "is_any_of", values: ["article", "clip"] },
      ]);
    } finally {
      await coldHandle.unmount();
    }
  });

  it("decodes both @inkade/core base64url payloads and legacy semicolon/JSON formats and computes scalar patches", () => {
    const canonical: CanonicalFilterRule[] = [
      { dimId: "tag", operator: "is_any_of", values: ["a/b", "c:d"] },
      { dimId: "priority", operator: "is", values: ["p1"] },
    ];
    const encoded = encodeFilterRulesToParam(canonical);
    expect(decodeViewFilterParam(encoded)).toEqual(canonical);

    expect(decodeViewFilterParam("priority:is_any_of:p1,p2;tag:is_not:ops%3Av1%2Chot")).toEqual([
      { dimId: "priority", operator: "is_any_of", values: ["p1", "p2"] },
      { dimId: "tag", operator: "is_not", values: ["ops:v1,hot"] },
    ]);

    expect(
      decodeViewFilterParam(JSON.stringify([{ dimensionId: "kind", operator: "is_not", values: ["clip"] }])),
    ).toEqual([{ dimId: "kind", operator: "is_not", values: ["clip"] }]);

    expect(decodeViewFilterParam("invalid-without-colon")).toEqual([]);
    expect(encodeViewFilterParam(canonical)).toBe(encoded);
    expect(encodeViewFilterParam([])).toBeUndefined();
    expect(resolveSingleInclusionValue(canonical, "priority")).toBe("p1");
    expect(resolveSingleInclusionValue(canonical, "tag")).toBeUndefined();
    expect(countNonScalarRules(canonical, (dimId) => dimId === "priority")).toBe(1);
    expect(replaceSingleCanonicalRule(canonical, "priority", null)).toEqual([
      { dimId: "tag", operator: "is_any_of", values: ["a/b", "c:d"] },
    ]);
    expect(buildLegacyScalarPatch(canonical)).toEqual({
      space: undefined,
      spaceId: undefined,
      tag: undefined,
      kind: undefined,
      priority: "p1",
    });
  });
});
