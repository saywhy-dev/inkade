import { describe, expect, it } from "bun:test";
import { asDocumentId, asProjectId, asSpaceId } from "@inkade/core";
import { WORKSPACE_BREADCRUMB_RULES, WORKSPACE_NAV_ITEMS } from "../../features/shell/workspace-commands.ts";
import {
  extractRouteEntityIds,
  matchesNavRoute,
  matchRouteMeta,
  navigateWorkspacePath,
} from "./route-meta-resolver.ts";

describe("route-meta-resolver", () => {
  it("extracts typed entity IDs from pathname or prefers router leaf params", () => {
    expect(
      extractRouteEntityIds({
        pathname: "/docs/doc_alpha%201",
      }),
    ).toEqual({
      docId: asDocumentId("doc_alpha 1"),
      spaceId: null,
      projectId: null,
      dailyDate: null,
      libraryTag: null,
      savedViewId: null,
    });

    expect(
      extractRouteEntityIds({
        pathname: "/spaces/spc_root/sub",
      }),
    ).toEqual({
      docId: null,
      spaceId: asSpaceId("spc_root"),
      projectId: null,
      dailyDate: null,
      libraryTag: null,
      savedViewId: null,
    });

    expect(
      extractRouteEntityIds({
        pathname: "/projects/prj_alpha",
      }),
    ).toEqual({
      docId: null,
      spaceId: null,
      projectId: asProjectId("prj_alpha"),
      dailyDate: null,
      libraryTag: null,
      savedViewId: null,
    });

    expect(
      extractRouteEntityIds({
        pathname: "/library",
        searchStr: "?tag=research/rag&viewId=view_pinned",
      }),
    ).toEqual({
      docId: null,
      spaceId: null,
      projectId: null,
      dailyDate: null,
      libraryTag: "research/rag",
      savedViewId: "view_pinned",
    });

    expect(
      extractRouteEntityIds({
        pathname: "/docs/",
      }),
    ).toEqual({
      docId: null,
      spaceId: null,
      projectId: null,
      dailyDate: null,
      libraryTag: null,
      savedViewId: null,
    });

    expect(
      extractRouteEntityIds({
        pathname: "/docs/doc_stale",
        matches: [{ params: { docId: "doc_fresh", date: "2026-12-06" } }],
      }).docId,
    ).toBe(asDocumentId("doc_fresh"));
  });

  it("matches every WORKSPACE_BREADCRUMB_RULES entry without a multi-branch cascade", () => {
    const samplePaths = [
      "/settings",
      "/settings/rag",
      "/daily",
      "/daily/2026-12-06",
      "/inbox",
      "/tasks",
      "/projects",
      "/library",
      "/spaces/spc_work",
      "/graph",
      "/trash",
      "/docs/doc_hello",
    ];

    const matchedRuleIds = new Set<string>();
    for (const path of samplePaths) {
      const resolved = matchRouteMeta({ pathname: path });
      expect(resolved.rule).not.toBeNull();
      if (resolved.rule) {
        matchedRuleIds.add(resolved.rule.id);
      }
    }

    expect(matchedRuleIds.size).toBe(WORKSPACE_BREADCRUMB_RULES.length);
    expect(matchRouteMeta({ pathname: "/custom", isSettingsRoute: true }).isSettings).toBe(true);
    expect(matchRouteMeta({ pathname: "/custom", isSettingsRoute: true }).rule?.id).toBe("settings");
  });

  it("matches WORKSPACE_NAV_ITEMS prefixes accurately across workspace sections", () => {
    const librarySpec = WORKSPACE_NAV_ITEMS.find((item) => item.id === "library")!;
    const dailySpec = WORKSPACE_NAV_ITEMS.find((item) => item.id === "daily")!;
    const settingsSpec = WORKSPACE_NAV_ITEMS.find((item) => item.id === "settings")!;

    expect(matchesNavRoute(librarySpec, "/library", false)).toBe(true);
    expect(matchesNavRoute(librarySpec, "/spaces/spc_1", false)).toBe(true);
    expect(matchesNavRoute(librarySpec, "/daily", false)).toBe(false);

    expect(matchesNavRoute(dailySpec, "/daily", false)).toBe(true);
    expect(matchesNavRoute(dailySpec, "/daily/2026-12-06", false)).toBe(true);

    expect(matchesNavRoute(settingsSpec, "/any", true)).toBe(true);
    expect(matchesNavRoute(settingsSpec, "/settings/rag", false)).toBe(false);
  });

  it("forwards explicit replace option in navigateWorkspacePath", () => {
    const calls: unknown[] = [];
    const mockRouter = {
      navigate: (opts: unknown) => {
        calls.push(opts);
      },
    };
    navigateWorkspacePath(mockRouter as never, "/docs/doc_1?nodeId=nod_2", { replace: true });
    navigateWorkspacePath(mockRouter as never, "/projects/prj_9?tab=tasks");
    expect(calls[0]).toEqual({
      to: "/docs/$docId",
      params: { docId: asDocumentId("doc_1") },
      search: { nodeId: "nod_2" },
      replace: true,
    });
    expect(calls[1]).toEqual({
      to: "/projects/$projectId",
      params: { projectId: asProjectId("prj_9") },
      search: { tab: "tasks" },
    });
  });
});
