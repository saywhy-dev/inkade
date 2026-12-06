import { describe, expect, test } from "bun:test";
import {
  resolveSiteBrandByHostname,
  resolveSiteBrandsFromTriggers,
  SITE_BRAND_IDS,
  SITE_BRAND_META,
} from "./SiteBrandIcons.tsx";

describe("@inkade/ui/icons SiteBrandIcons", () => {
  test("every SiteBrandId has complete metadata and resolves by its canonical domain", () => {
    for (const id of SITE_BRAND_IDS) {
      const meta = SITE_BRAND_META[id];
      expect(meta.id).toBe(id);
      expect(meta.domains.length).toBeGreaterThan(0);
      expect(resolveSiteBrandByHostname(meta.domains[0]!)).toBe(id);
    }
  });

  test("resolves full URLs, subdomains, and wildcard patterns cleanly", () => {
    expect(resolveSiteBrandByHostname("https://mp.weixin.qq.com/s/abc")).toBe("wechat");
    expect(resolveSiteBrandByHostname("https://zhuanlan.zhihu.com/p/123")).toBe("zhihu");
    expect(resolveSiteBrandByHostname("*.douban.com")).toBe("douban");
    expect(resolveSiteBrandByHostname("docs.google.com")).toBe("google-docs");
    expect(resolveSiteBrandByHostname("mail.google.com")).toBe("gmail");
    expect(resolveSiteBrandByHostname("gemini.google.com")).toBe("gemini");
    expect(resolveSiteBrandByHostname("https://example.org/blog")).toBeNull();
  });

  test("infers multi-site brand mosaics from Liquid template trigger rules", () => {
    expect(
      resolveSiteBrandsFromTriggers([
        { type: "url-prefix", pattern: "https://chatgpt.com/" },
        { type: "url-prefix", pattern: "https://claude.ai/" },
        { type: "url-prefix", pattern: "https://gemini.google.com/" },
        { type: "url-prefix", pattern: "https://grok.com/" },
      ]),
    ).toEqual(["chatgpt", "claude", "gemini", "grok"]);

    expect(
      resolveSiteBrandsFromTriggers([
        { type: "glob", pattern: "https://github.com/*/*" },
      ]),
    ).toEqual(["github"]);

    expect(
      resolveSiteBrandsFromTriggers([
        { type: "regex", pattern: "^https://(www\\.)?(youtube\\.com|bilibili\\.com)/" },
      ]),
    ).toEqual(["youtube", "bilibili"]);
  });
});
