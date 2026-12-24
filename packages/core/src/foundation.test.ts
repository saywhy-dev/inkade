import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  buildTimeSlots,
  formatRelativeTime,
  formatUtcWeekdayName,
  normalizeTimeHmInput,
  parseClockTimeHm,
  parseLocalIsoDate,
  parseTimeRangeHm,
} from "./dates.ts";
import {
  buildEntityCommentDeepLink,
  buildOutlineBlockDeepLink,
  buildPdfCitationUri,
  parseEntityCommentDeepLink,
  parseOutlineBlockDeepLink,
  parsePdfCitationUri,
} from "./deep-link-citations.ts";
import {
  formatInkadeDeepLink,
  parseInternalDocumentHref,
} from "./deep-link-format.ts";
import {
  parseInkadeDeepLink,
  sanitizeRelativeWebPath,
} from "./deep-link.ts";
import {
  DOCUMENT_KIND_CAPABILITIES,
  getDocumentKindCapabilities,
} from "./document-kind-registry.ts";
import { formatBytes, formatClockSeconds, formatDurationMs } from "./format.ts";
import {
  ANY_HOST_KIND,
  DEFAULT_SPACE_SLUGS,
  ID_PREFIXES,
  PENDING_THREAD_PREFIX,
  SYSTEM_SPACE_ID,
  SYSTEM_SPACE_ID_PREFIX,
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  isPendingExternalThreadId,
  isPrefixedId,
  isSystemSpaceId,
} from "./ids.ts";
import {
  INKADE_FENCE_LANGS,
  classifyInkadeFenceLang,
  extractTypedFenceBlocks,
  parseFenceYamlOrKv,
} from "./markdown/fence.ts";
import { manageThreadBindingStrictSchema } from "./mcp/tools/ade.ts";
import { upsertDocumentArtifactStrictSchema } from "./mcp/tools/artifacts.ts";
import {
  coercedBooleanSchema,
  normalizeTagKey,
  normalizedTagSchema,
  normalizedTagsArraySchema,
  parseBooleanLike,
  parseTagListInput,
  stripTagPrefix,
} from "./normalizers.ts";
import { validatePropertiesAgainstSchema } from "./property-validation.ts";
import {
  computeReadingStats,
  containsCjk,
  normalizeLineEndings,
  stripMarkdownToExcerpt,
  truncateText,
} from "./text.ts";
import {
  COMMENT_COLORS,
  FORBIDDEN_SPACE_ICON_KEYS,
  HIGHLIGHT_COLORS,
  SUPPORTED_LOCALES,
  audioTranscribeJsonInputSchema,
  briefingCitationSchema,
  createSpaceInputSchema,
  localeSchema,
  updateSpaceInputSchema,
} from "./types/index.ts";
import { extractSourceDomain, normalizeBaseUrl } from "./url.ts";

describe("core foundation modules, deep links, normalizers & schema invariants", () => {
  test("formatBytes, formatDurationMs, and formatClockSeconds format edge cases cleanly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-50)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1500)).toBe("1.5 KB");
    expect(formatBytes(3_500_000)).toBe("3.50 MB");
    expect(formatBytes(1024, { binary: true })).toBe("1.0 KiB");
    expect(formatBytes(1024 * 1024 * 3.5, { binary: true, decimals: 1 })).toBe("3.5 MiB");

    expect(formatDurationMs(0)).toBe("0ms");
    expect(formatDurationMs(420)).toBe("420ms");
    expect(formatDurationMs(999.6)).toBe("1.0s");
    expect(formatDurationMs(1400)).toBe("1.4s");
    expect(formatDurationMs(60_000)).toBe("1m");
    expect(formatDurationMs(80_000)).toBe("1m 20s");
    expect(formatDurationMs(3_660_000)).toBe("1h 1m");

    expect(formatClockSeconds(0)).toBe("00:00");
    expect(formatClockSeconds(65)).toBe("01:05");
    expect(formatClockSeconds(65, { forceHours: true })).toBe("00:01:05");
    expect(formatClockSeconds(3665)).toBe("01:01:05");
  });

  test("text helpers handle line endings, truncation, CJK detection, reading stats, and excerpts", () => {
    expect(normalizeLineEndings("a\r\nb\rc\n")).toBe("a\nb\nc\n");
    expect(truncateText("hello", 10)).toBe("hello");
    expect(truncateText("hello world", 8)).toBe("hello w…");
    expect(truncateText("hello   world", 8)).toBe("hello…");
    expect(truncateText("hello world", 3, "...")).toBe("hel");
    expect(containsCjk("hello")).toBe(false);
    expect(containsCjk("hello 世界")).toBe(true);
    expect(containsCjk("こんにちは")).toBe(true);
    expect(containsCjk("안녕하세요")).toBe(true);

    expect(computeReadingStats("")).toEqual({
      words: 0,
      cjkChars: 0,
      latinWords: 0,
      readingMinutes: 0,
    });
    expect(computeReadingStats("# 标题\n\n这是 Inkade core 测试。\n\n```ts\nconst ignored = 1;\n```")).toEqual({
      words: 9,
      cjkChars: 6,
      latinWords: 3,
      readingMinutes: 1,
    });

    const excerpt = stripMarkdownToExcerpt(
      "---\ntitle: Hidden\n---\n# Heading\n\nSee [[Target|Display Name]] and [Link](https://example.com) `inkade://doc/doc_1`.\n\n```js\nignored()\n```",
      80,
    );
    expect(excerpt).toBe("Heading See Display Name and Link .");
  });

  test("normalizers clean tags, deduplicate case-insensitively, and coerce booleans", () => {
    expect(stripTagPrefix("  ###Roadmap  ")).toBe("Roadmap");
    expect(stripTagPrefix("###")).toBe("");
    expect(normalizeTagKey("  #TypeScript ")).toBe("typescript");
    expect(parseTagListInput("#Alpha, beta，#alpha\nGamma   #BETA")).toEqual([
      "Alpha",
      "beta",
      "Gamma",
    ]);

    expect(normalizedTagSchema.parse("  #Project/Inkade ")).toBe("Project/Inkade");
    expect(normalizedTagSchema.safeParse("###").success).toBe(false);
    expect(normalizedTagsArraySchema.parse(["#Work", "work", "  #AI "])).toEqual(["Work", "AI"]);
    expect(() => z.toJSONSchema(normalizedTagSchema)).not.toThrow();

    expect(parseBooleanLike(true)).toBe(true);
    expect(parseBooleanLike("YES")).toBe(true);
    expect(parseBooleanLike("1")).toBe(true);
    expect(parseBooleanLike("no")).toBe(false);
    expect(parseBooleanLike("0")).toBe(false);
    expect(parseBooleanLike("maybe")).toBeUndefined();
    expect(coercedBooleanSchema.parse("yes")).toBe(true);
    expect(coercedBooleanSchema.parse("0")).toBe(false);
    expect(coercedBooleanSchema.safeParse("maybe").success).toBe(false);
  });

  test("deep-link parser covers Desktop & Mobile routes and enforces branded ID prefixes", () => {
    expect(parseInkadeDeepLink("inkade://daily/2026-12-06?nodeId=nod_1")).toEqual({
      kind: "daily",
      date: "2026-12-06",
      nodeId: "nod_1",
      webPath: "/daily/2026-12-06?nodeId=nod_1",
    });
    expect(parseInkadeDeepLink("inkade://daily/2026-02-30")).toBeNull();
    expect(parseInkadeDeepLink("inkade://threads")).toEqual({
      kind: "threads",
      webPath: "/inbox",
    });
    expect(parseInkadeDeepLink("inkade://library")).toEqual({
      kind: "library",
      webPath: "/library",
    });
    expect(parseInkadeDeepLink("inkade://graph")).toEqual({ kind: "graph", webPath: "/graph" });
    expect(parseInkadeDeepLink("inkade://ask")).toEqual({ kind: "ask", webPath: "/search" });
    expect(parseInkadeDeepLink("inkade://connect")).toEqual({
      kind: "connect",
      webPath: "/settings/integrations",
    });
    expect(parseInkadeDeepLink("inkade://trash")).toEqual({ kind: "trash", webPath: "/trash" });
    expect(parseInkadeDeepLink("inkade://pdf/doc_pdf1#page=3")).toEqual({
      kind: "pdf",
      documentId: "doc_pdf1",
      page: 3,
      webPath: "/docs/doc_pdf1?page=3",
    });
    expect(formatInkadeDeepLink({ kind: "library" })).toBe("inkade://library");
    expect(formatInkadeDeepLink({ kind: "pdf", documentId: "doc_1", page: 2 })).toBe(
      "inkade://pdf/doc_1#page=2",
    );

    expect(parseInternalDocumentHref("/docs/doc_123?view=edit#h1")).toBe(asDocumentId("doc_123"));
    expect(parseInternalDocumentHref("inkade://doc/doc_456")).toBe(asDocumentId("doc_456"));
    expect(parseInternalDocumentHref("/docs/new")).toBeNull();
    expect(parseInternalDocumentHref("inkade://doc/new")).toBeNull();
    expect(parseInternalDocumentHref("/docs/spc_wrong")).toBeNull();
    expect(parseInternalDocumentHref("//evil.com/docs/doc_123")).toBeNull();

    // Prototype-chain hosts must not resolve to Object members (they used to return the constructor).
    for (const protoHost of ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"]) {
      expect(parseInkadeDeepLink(`inkade://${protoHost}`)).toBeNull();
    }

    expect(sanitizeRelativeWebPath("/library?sort=title")).toBe("/library?sort=title");
    expect(sanitizeRelativeWebPath("//evil.com")).toBe("/daily");
    expect(sanitizeRelativeWebPath("/\\evil.com")).toBe("/daily");
    expect(sanitizeRelativeWebPath("/daily\r\nSet-Cookie: a=1")).toBe("/daily");
    expect(sanitizeRelativeWebPath("https://evil.com", "/inbox")).toBe("/inbox");

    const docId = asDocumentId("doc_1");
    const nodeId = asOutlineNodeId("nod_1");
    expect(parsePdfCitationUri(buildPdfCitationUri(docId, 2))).toEqual({
      docId,
      page: 2,
      rect: null,
    });
    expect(parsePdfCitationUri("inkade://pdf/unprefixed#page=2")).toBeNull();
    expect(parseOutlineBlockDeepLink(buildOutlineBlockDeepLink(docId, nodeId))).toEqual({
      docId,
      nodeId,
    });
    expect(parseOutlineBlockDeepLink("inkade://doc/bad_doc#node=nod_1")).toBeNull();
    expect(parseOutlineBlockDeepLink("inkade://doc/doc_1#node=bad_node")).toBeNull();

    // V2 task, project, and generic entity deep-link & comment citation roundtrips
    const taskLink = formatInkadeDeepLink({ kind: "task", taskId: "tsk_1", commentId: "cmt_1" });
    expect(taskLink).toBe("inkade://task/tsk_1#comment=cmt_1");
    expect(parseInkadeDeepLink(taskLink)).toEqual({
      kind: "task",
      taskId: "tsk_1",
      commentId: "cmt_1",
      webPath: "/tasks/tsk_1?commentId=cmt_1",
    });
    expect(parseInkadeDeepLink("inkade://task/not_a_task")).toBeNull();

    const projectLink = formatInkadeDeepLink({ kind: "project", projectId: "prj_core" });
    expect(parseInkadeDeepLink(projectLink)).toEqual({
      kind: "project",
      projectId: "prj_core",
      webPath: "/projects/prj_core",
    });

    const spaceLink = formatInkadeDeepLink({ kind: "space", spaceId: "spc_work" });
    expect(spaceLink).toBe("inkade://space/spc_work");
    expect(parseInkadeDeepLink(spaceLink)).toEqual({
      kind: "space",
      spaceId: "spc_work",
      webPath: "/spaces/spc_work",
    });
    expect(parseInkadeDeepLink("inkade://spaces/spc_work")).toEqual({
      kind: "space",
      spaceId: "spc_work",
      webPath: "/spaces/spc_work",
    });
    expect(formatInkadeDeepLink({ kind: "space", spaceId: "spc/a b" })).toBe(
      "inkade://space/spc%2Fa%20b",
    );
    expect(parseInkadeDeepLink("inkade://space/not-a-space")).toBeNull();
    expect(parseInkadeDeepLink("inkade://space")).toBeNull();

    expect(parseInkadeDeepLink("inkade://doc/../../etc")).toBeNull();
    expect(parseInkadeDeepLink("inkade://docs/..%2F..%2Fetc")).toBeNull();
    expect(parseInkadeDeepLink("inkade://doc/spc_wrong")).toBeNull();
    expect(parseInkadeDeepLink("inkade://pdf/../../etc")).toBeNull();
    expect(parseInkadeDeepLink("inkade://pdf/tsk_1#page=2")).toBeNull();
    expect(parseInkadeDeepLink("inkade://doc/new")).toEqual({
      kind: "document",
      documentId: "new",
      webPath: "/docs/new",
    });

    const entityCommentUri = buildEntityCommentDeepLink(
      { entityType: "project", entityId: "prj_core" },
      "cmt_99",
    );
    expect(parseEntityCommentDeepLink(entityCommentUri)).toEqual({
      target: { entityType: "project", entityId: "prj_core" },
      commentId: "cmt_99" as ReturnType<typeof parseEntityCommentDeepLink> extends infer R
        ? R extends { readonly commentId: infer C }
          ? C
          : never
        : never,
    });
    expect(parseEntityCommentDeepLink("inkade://entity/unknown_type/id#comment=cmt_1")).toBeNull();
    expect(parseEntityCommentDeepLink("inkade://entity/task/tsk_1#comment=bad_prefix")).toBeNull();
  });

  test("document kind registry and markdown fence helpers return canonical metadata", () => {
    expect(getDocumentKindCapabilities("outline")).toBe(DOCUMENT_KIND_CAPABILITIES.outline);
    expect(getDocumentKindCapabilities("outline").contentEngine).toBe("outline_nodes");
    expect(getDocumentKindCapabilities("article").supportsMarginalia).toBe(true);
    expect(getDocumentKindCapabilities("clip").supportsConvertToArticle).toBe(true);

    expect(INKADE_FENCE_LANGS.view).toBe("inkade-view");
    expect(INKADE_FENCE_LANGS.task).toBe("inkade-task");
    expect(classifyInkadeFenceLang("inkade_view")).toBe("view");
    expect(classifyInkadeFenceLang("INKADE-PENDING")).toBe("pending");
    expect(classifyInkadeFenceLang("inkade_artifact")).toBe("artifact");
    expect(classifyInkadeFenceLang("inkade-task")).toBe("task");
    expect(classifyInkadeFenceLang("typescript")).toBeNull();

    expect(parseFenceYamlOrKv("id: art_1\ntitle: Demo")).toEqual({ id: "art_1", title: "Demo" });
    expect(parseFenceYamlOrKv("id: [unclosed\ntitle: Fallback")).toEqual({
      id: "[unclosed",
      title: "Fallback",
    });

    const md = [
      "````markdown",
      "```inkade-pending",
      "id: fake",
      "```",
      "````",
      "",
      "```inkade-pending",
      "id: real_1",
      "label: Real Block",
      "```",
    ].join("\n");
    const blocks = extractTypedFenceBlocks(md, "pending", (ctx) => parseFenceYamlOrKv(ctx.rawBody));
    expect(blocks).toEqual([{ id: "real_1", label: "Real Block" }]);
  });

  test("dates, url, ids, and locale SSOT prevent crashes and invalid calendar dates", () => {
    expect(() =>
      formatRelativeTime("2026-12-06T00:00:00Z", {
        nowMs: Date.parse("2026-12-06T00:05:00Z"),
        locale: "zh_CN_invalid_locale",
      }),
    ).not.toThrow();

    for (let i = 0; i < 40; i++) {
      expect(() =>
        formatRelativeTime("2026-12-06T00:00:00Z", {
          nowMs: Date.parse("2026-12-06T00:05:00Z"),
          locale: `x-custom-${i}`,
        }),
      ).not.toThrow();
    }

    expect(formatUtcWeekdayName(new Date("2026-12-06T00:00:00Z"))).toBe("Sunday");
    expect(parseLocalIsoDate("2026-02-30")).toBeNull();
    expect(parseLocalIsoDate("2026-12-06")?.getDate()).toBe(6);
    expect(normalizeTimeHmInput("9:05")).toBe("09:05");
    expect(normalizeTimeHmInput("25:00")).toBeNull();
    expect(parseClockTimeHm("24:00", { allow2400: true })).toBe(1440);
    expect(parseTimeRangeHm("9:00-10:30")).toEqual({
      startMin: 540,
      endMin: 630,
      durationMin: 90,
    });
    expect(parseTimeRangeHm("11:00-10:00")).toBeNull();
    expect(buildTimeSlots(60, 0, 180)).toEqual(["00:00", "01:00", "02:00"]);

    expect(normalizeBaseUrl(" https://api.inkade.dev/// ")).toBe("https://api.inkade.dev");
    expect(extractSourceDomain("javascript:alert(1)")).toBeNull();
    expect(extractSourceDomain("https://www.inkade.dev/docs")).toBe("inkade.dev");

    expect(ID_PREFIXES.pdfAnnotation).toBe("ann");
    expect(ID_PREFIXES.ingestWebhook).toBe("whk");
    expect(ID_PREFIXES.sandbox).toBe("sbx");
    expect(isPrefixedId(ID_PREFIXES.pdfAnnotation, "ann_1")).toBe(true);
    expect(SYSTEM_SPACE_ID).toBe("_system");
    expect(SYSTEM_SPACE_ID_PREFIX).toBe("spc__system");
    expect(PENDING_THREAD_PREFIX).toBe("thr_pending_");
    expect(ANY_HOST_KIND).toBe("any");
    expect(DEFAULT_SPACE_SLUGS.inbox).toBe("inbox");
    expect(isSystemSpaceId("_system")).toBe(true);
    expect(isSystemSpaceId("spc__system_tasks")).toBe(true);
    expect(isSystemSpaceId("spc_1")).toBe(false);
    expect(isPendingExternalThreadId("thr_pending_abc")).toBe(true);
    expect(isPendingExternalThreadId("thr_real_abc")).toBe(false);

    expect(SUPPORTED_LOCALES.values).toEqual(["zh-CN", "en-US"]);
    expect(localeSchema.safeParse("zh-CN").success).toBe(true);
  });

  test("space icon schema rejects prototype property names while accepting emoji/semantic keys", () => {
    for (const protoKey of [...FORBIDDEN_SPACE_ICON_KEYS, "  ConStructor  "]) {
      expect(createSpaceInputSchema.safeParse({ name: "Space", icon: protoKey }).success).toBe(
        false,
      );
      expect(updateSpaceInputSchema.safeParse({ icon: protoKey }).success).toBe(false);
    }

    for (const icon of ["💡", "kubai:folder", "book-open", "图标"]) {
      expect(createSpaceInputSchema.parse({ name: "Space", icon }).icon).toBe(icon);
      expect(updateSpaceInputSchema.parse({ icon }).icon).toBe(icon);
    }
    // `null` clears an icon on update.
    expect(updateSpaceInputSchema.parse({ icon: null }).icon).toBeNull();
  });

  test("P0 contract fixes enforce branded IDs, valid calendar dates, and MCP SSOT consistency", () => {
    expect(
      briefingCitationSchema.safeParse({
        index: 1,
        docId: "not_a_doc",
        title: "Test",
        kind: "article",
        spaceId: asSpaceId("spc_1"),
        excerpt: "Hello",
      }).success,
    ).toBe(false);

    expect(
      briefingCitationSchema.safeParse({
        index: 1,
        docId: asDocumentId("doc_1"),
        title: "Test",
        kind: "article",
        spaceId: asSpaceId("spc_1"),
        nodeId: "not_a_node",
        excerpt: "Hello",
      }).success,
    ).toBe(false);

    expect(
      audioTranscribeJsonInputSchema.safeParse({
        contentBase64: "AAAA",
        dailyDate: "2026-02-30",
      }).success,
    ).toBe(false);

    const propInvalidDate = validatePropertiesAgainstSchema(
      { publishedAt: "2026-02-30" },
      [
        {
          key: "publishedAt",
          label: "Published At",
          type: "date",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    );
    expect(propInvalidDate.valid).toBe(false);
    expect(propInvalidDate.errors[0]?.code).toBe("invalid_date");

    expect(HIGHLIGHT_COLORS.values).toContain("amber");
    expect(COMMENT_COLORS.values).toEqual(["amber", "rose", "emerald", "sky", "violet", "slate"]);

    expect(
      manageThreadBindingStrictSchema.safeParse({
        action: "bind",
        targetType: "task",
        targetId: "tsk_1",
      }).success,
    ).toBe(false);
    expect(
      manageThreadBindingStrictSchema.safeParse({
        action: "bind",
        targetType: "task",
        targetId: "tsk_1",
        externalThreadId: "ext_1",
        title: "Work",
      }).success,
    ).toBe(true);
    expect(
      upsertDocumentArtifactStrictSchema.safeParse({
        artifactId: "art_1",
        title: "Missing sha",
      }).success,
    ).toBe(false);
    expect(
      upsertDocumentArtifactStrictSchema.safeParse({
        artifactId: "art_1",
        ifMatchSha256: "abc123",
        title: "With sha",
      }).success,
    ).toBe(true);
  });
});
