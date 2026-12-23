import { describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { isHostnameBlocked } from "../content/use-page-ui-settings.ts";
import { probeLocalInkadeServers } from "../core/local-probe.ts";
import { parseRelatedSearchQuery } from "./sidepanel/useSidePanelRelatedSearch.ts";

describe("@inkade/clipper UX refactor invariants", () => {
  test("isHostnameBlocked matches exact hosts and *.domain wildcards cleanly", () => {
    const patterns = ["docs.google.com", "*.figma.com", "www.notion.so"];
    expect(isHostnameBlocked("docs.google.com", patterns)).toBe(true);
    expect(isHostnameBlocked("DOCS.GOOGLE.COM", patterns)).toBe(true);
    expect(isHostnameBlocked("figma.com", patterns)).toBe(true);
    expect(isHostnameBlocked("www.figma.com", patterns)).toBe(true);
    expect(isHostnameBlocked("sub.www.figma.com", patterns)).toBe(true);
    expect(isHostnameBlocked("notfigma.com", patterns)).toBe(false);
    expect(isHostnameBlocked("github.com", patterns)).toBe(false);
  });

  test("parseRelatedSearchQuery extracts tag:, space:, and site: semantic filters", () => {
    const spaces = [{ id: asSpaceId("spc_eng"), name: "Engineering" }] as const;
    const parsed = parseRelatedSearchQuery(
      "tag:architecture space:eng site:github.com distributed locks",
      spaces,
    );
    expect(parsed.tag).toBe("architecture");
    expect(parsed.spaceId).toBe(asSpaceId("spc_eng"));
    expect(parsed.site).toBe("github.com");
    expect(parsed.text).toBe("distributed locks");
  });

  test("probeLocalInkadeServers runs candidate probes in parallel and preserves candidate priority", async () => {
    const started: string[] = [];
    const mockFetch = async (input: string | URL | Request): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      started.push(url);
      if (url.startsWith("http://127.0.0.1:4100")) {
        return new Response(JSON.stringify({ ok: true, service: "inkade", dialect: "sqlite" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("http://127.0.0.1:3456")) {
        await new Promise((r) => setTimeout(r, 25));
        return new Response(JSON.stringify({ ok: true, service: "inkade", dialect: "sqlite" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error("ECONNREFUSED");
    };

    const result = await probeLocalInkadeServers(mockFetch, [
      "http://127.0.0.1:3456",
      "http://127.0.0.1:4100",
    ]);
    expect(started).toHaveLength(2);
    expect(result?.serverUrl).toBe("http://127.0.0.1:3456");
  });
});
