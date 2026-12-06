import { describe, expect, test } from "bun:test";
import { BUILTIN_CLIPPER_TEMPLATES, matchTemplateForPage } from "@inkade/clipper-core";
import { clipperTemplateSchema } from "@inkade/core";
import {
  inspectUrlForSiteRules,
  SITE_EXTRACTOR_CATALOG,
} from "./site-extractor-catalog.ts";
import { TEMPLATE_STARTER_BLUEPRINTS } from "../templates/template-blueprints.ts";

describe("@inkade/clipper site catalog, URL rule inspector & starter blueprints", () => {
  test("inspectUrlForSiteRules rejects garbage/whitespace/non-http inputs and matches valid URLs", () => {
    for (const bad of ["", "   ", "not a url at all", "hello world", "javascript:alert(1)", "justword"]) {
      expect(inspectUrlForSiteRules(bad, BUILTIN_CLIPPER_TEMPLATES, []).valid).toBe(false);
    }

    const zhihu = inspectUrlForSiteRules(
      "https://zhuanlan.zhihu.com/p/123456",
      BUILTIN_CLIPPER_TEMPLATES,
      [],
    );
    expect(zhihu.valid).toBe(true);
    expect(zhihu.matchedSite?.id).toBe("zhihu");
    expect(zhihu.matchedTemplate?.id).toBe("tpl_social_post");

    const customMastodon = inspectUrlForSiteRules(
      "https://hsnl.social/@eloy/1122334455",
      BUILTIN_CLIPPER_TEMPLATES,
      [],
    );
    expect(customMastodon.valid).toBe(true);
    expect(customMastodon.matchedSite?.id).toBe("mastodon");

    const customDiscourse = inspectUrlForSiteRules(
      "https://forum.obsidian.md/t/web-clipper/12345",
      BUILTIN_CLIPPER_TEMPLATES,
      [],
    );
    expect(customDiscourse.valid).toBe(true);
    expect(customDiscourse.matchedSite?.id).toBe("discourse");
  });

  test("inspectUrlForSiteRules forwards schemaTypes to matchTemplateForPage", () => {
    const res = inspectUrlForSiteRules(
      "https://www.nature.com/articles/d41586-024-00001-1",
      BUILTIN_CLIPPER_TEMPLATES,
      [],
      ["ScholarlyArticle"],
    );
    expect(res.templateAutoMatched).toBe(true);
    expect(res.matchedTemplate?.id).toBe("tpl_tech_paper");
  });

  test("SITE_EXTRACTOR_CATALOG stays honest with runtime extractor keys and domains", () => {
    expect(SITE_EXTRACTOR_CATALOG.some((e) => e.extractorKey === "defuddle:article")).toBe(false);
    const xEntry = SITE_EXTRACTOR_CATALOG.find((e) => e.id === "x");
    expect(xEntry?.extractorKey).toBe("defuddle:xarticle");
    expect(xEntry?.hasDnrProtection).toBeFalsy();

    const jike = SITE_EXTRACTOR_CATALOG.find((e) => e.id === "jike");
    expect(jike?.domains).toContain("okjike.com");
    const douban = SITE_EXTRACTOR_CATALOG.find((e) => e.id === "douban");
    expect(douban?.domains).toContain("music.douban.com");
  });

  test("starter blueprints match canonical content URLs and reject non-content routes", () => {
    const templates = TEMPLATE_STARTER_BLUEPRINTS.map((bp) =>
      clipperTemplateSchema.parse({ ...bp.template, id: bp.id, name: bp.id }),
    );

    // Douban canonical URLs with trailing slash
    for (const url of [
      "https://movie.douban.com/subject/1292052/",
      "https://book.douban.com/subject/1007305/",
      "https://music.douban.com/subject/2995812/",
    ]) {
      const m = matchTemplateForPage(templates, { url });
      expect(m.autoMatched).toBe(true);
      expect(m.template?.id).toBe("bp_douban");
    }

    // X matches posts/articles only, never home/login/settings
    expect(matchTemplateForPage(templates, { url: "https://x.com/kepano/status/123456" }).template?.id).toBe("bp_x_thread");
    expect(matchTemplateForPage(templates, { url: "https://x.com/kepano/article/123456" }).template?.id).toBe("bp_x_thread");
    for (const nonPost of [
      "https://x.com/home",
      "https://x.com/explore",
      "https://x.com/i/flow/login",
      "https://x.com/settings/profile",
    ]) {
      expect(matchTemplateForPage(templates, { url: nonPost }).autoMatched).toBe(false);
    }

    // Xiaoyuzhou apex & Reddit apex/old
    expect(matchTemplateForPage(templates, { url: "https://xiaoyuzhoufm.com/episode/abc" }).template?.id).toBe("bp_xiaoyuzhou");
    expect(matchTemplateForPage(templates, { url: "https://reddit.com/r/programming/comments/abc/x/" }).template?.id).toBe("bp_forum_thread");
    expect(matchTemplateForPage(templates, { url: "https://old.reddit.com/r/programming/comments/abc/x/" }).template?.id).toBe("bp_forum_thread");
  });
});
