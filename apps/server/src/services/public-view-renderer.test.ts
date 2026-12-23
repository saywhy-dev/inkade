import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityPropertySchemaId,
  asSpaceId,
  asWorkspaceId,
  type DocumentSummary,
  type EntityPropertySchema,
  type PropertyFieldDefinition,
} from "@inkade/core";
import {
  buildPublicWikilinkKeySet,
  degradeArtifactBlocksInMarkdown,
  evaluateEmbeddedInkadeViews,
  excerptMayLeakPrivateKey,
  extractValidInkadeViewBlocks,
  indexSpaceSchemaFields,
  mergeSpacePropertySchemaFields,
  normalizeWikilinkLookupCandidates,
  rewritePublicAttachmentUrls,
  sanitizePublicDocumentProperties,
  sanitizePublicWikilinksInText,
} from "./public-view-renderer.ts";

function makeSummary(
  overrides: Omit<Partial<DocumentSummary>, "id"> & { readonly id: string; readonly title: string },
): DocumentSummary {
  return {
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_1"),
    kind: "article",
    slug: overrides.id,
    dailyDate: null,
    excerpt: "Safe excerpt",
    tags: ["public"],
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-23T00:00:00.000Z",
    updatedAt: "2026-12-23T00:00:00.000Z",
    version: 1,
    properties: { _internal: "secret", pdfAssetId: "ast_1", topic: "systems", hidden: "drop" },
    ...overrides,
    id: asDocumentId(overrides.id),
  } as DocumentSummary;
}

describe("public-view-renderer", () => {
  test("sanitizePublicDocumentProperties strips underscore/hidden keys and applies allowedKeys allowlist", () => {
    expect(sanitizePublicDocumentProperties(null)).toEqual({});
    expect(sanitizePublicDocumentProperties(undefined)).toEqual({});
    expect(
      sanitizePublicDocumentProperties({
        _secret: 1,
        pdfAssetId: "ast_1",
        topic: "sync",
        extra: "ignored",
      }),
    ).toEqual({ topic: "sync", extra: "ignored" });
    expect(
      sanitizePublicDocumentProperties(
        { _secret: 1, pdfAssetId: "ast_1", topic: "sync", extra: "ignored" },
        new Set(["topic", "_secret", "pdfAssetId"]),
      ),
    ).toEqual({ topic: "sync" });
  });

  test("indexSpaceSchemaFields and mergeSpacePropertySchemaFields skip workspace schemas, dedupe keys, and filter allowlists", () => {
    const baseField = {
      options: [],
      showInTable: true,
      showInCard: false,
      requiredByAgent: false,
    };
    const fieldA: PropertyFieldDefinition = { key: "topic", label: "Topic", type: "text", ...baseField };
    const fieldB: PropertyFieldDefinition = { key: "rating", label: "Rating", type: "number", ...baseField };
    const authorField: PropertyFieldDefinition = { key: "author", label: "Author", type: "text", ...baseField };
    const schemas: readonly EntityPropertySchema[] = [
      {
        id: asEntityPropertySchemaId("eps_ws"),
        workspaceId: asWorkspaceId("ws_1"),
        entityType: "document",
        scopeType: "workspace",
        scopeId: null,
        spaceId: null,
        schemaVersion: 1,
        fields: [{ key: "wsOnly", label: "WS", type: "text", ...baseField }],
        updatedAt: "2026-12-23T00:00:00.000Z",
      },
      {
        id: asEntityPropertySchemaId("eps_s1"),
        workspaceId: asWorkspaceId("ws_1"),
        entityType: "document",
        scopeType: "space",
        scopeId: asSpaceId("spc_1"),
        spaceId: asSpaceId("spc_1"),
        schemaVersion: 1,
        fields: [fieldA, fieldB],
        updatedAt: "2026-12-23T00:00:00.000Z",
      },
      {
        id: asEntityPropertySchemaId("eps_s2"),
        workspaceId: asWorkspaceId("ws_1"),
        entityType: "document",
        scopeType: "space",
        scopeId: asSpaceId("spc_2"),
        spaceId: asSpaceId("spc_2"),
        schemaVersion: 1,
        fields: [fieldA, authorField],
        updatedAt: "2026-12-23T00:00:00.000Z",
      },
    ];
    const indexed = indexSpaceSchemaFields(schemas);
    expect(indexed.size).toBe(2);
    expect(
      mergeSpacePropertySchemaFields(indexed, [asSpaceId("spc_1"), asSpaceId("spc_2")], new Set(["topic", "author"])),
    ).toEqual([fieldA, authorField]);
    expect(
      mergeSpacePropertySchemaFields(indexed, [asSpaceId("spc_1"), asSpaceId("spc_2")]),
    ).toHaveLength(3);
  });

  test("normalizeWikilinkLookupCandidates handles empty, bare, slash, backslash, and markdown extensions", () => {
    expect(normalizeWikilinkLookupCandidates("   ")).toEqual([]);
    expect(normalizeWikilinkLookupCandidates("Plain")).toEqual(["plain"]);
    expect(normalizeWikilinkLookupCandidates("Dir\\Sub/Doc.markdown")).toEqual([
      "dir\\sub/doc.markdown",
      "dir/sub/doc.markdown",
      "dir/sub/doc",
      "doc",
    ]);
  });

  test("sanitizePublicWikilinksInText handles empty input, nested alias depth limits, unmatched brackets, path-like targets, and embeds", () => {
    const publicDoc = makeSummary({ id: "doc_pub_1", slug: "public-doc", title: "Public Doc" });
    const privateDoc = makeSummary({ id: "doc_priv_1", slug: "private-doc", title: "Private Doc" });
    const keySet = buildPublicWikilinkKeySet([publicDoc], [publicDoc, privateDoc]);

    expect(sanitizePublicWikilinksInText("", keySet)).toBe("");
    expect(sanitizePublicWikilinksInText("Plain text", keySet)).toBe("Plain text");

    // Preserve public wikilinks while scrubbing nested private aliases (both emptied and replaced)
    expect(sanitizePublicWikilinksInText("[[Public Doc|[[Private Doc]]]]", keySet)).toBe("[[Public Doc]]");
    expect(sanitizePublicWikilinksInText("[[Public Doc#s|[[Private Doc|Safe]]]]", keySet)).toBe(
      "[[Public Doc#s|Safe]]",
    );
    expect(sanitizePublicWikilinksInText("![[Public Doc|[[Private Doc]]]]", keySet)).toBe(
      "![[Public Doc]]",
    );
    // Unmatched `[[` inside alias fails closed to empty alias
    expect(sanitizePublicWikilinksInText("[[Public Doc|broken [[ alias]]", keySet)).toBe("[[Public Doc]]");
    // Depth >= 8 stops recursion and strips alias
    let deepAlias = "[[Private Doc|leaf]]";
    for (let i = 0; i < 9; i += 1) {
      deepAlias = `[[Public Doc|${deepAlias}]]`;
    }
    expect(sanitizePublicWikilinksInText(deepAlias, keySet)).not.toContain("leaf");

    // Hidden / path-like targets each fail closed independently
    for (const hiddenTarget of [
      "folder/note",
      "folder\\note",
      "foo..bar",
      "note.md",
      "note.markdown",
      "doc_999",
    ]) {
      expect(sanitizePublicWikilinksInText(`[[${hiddenTarget}]]`, keySet)).toBe("");
    }
    // Unresolved embed stays untouched; unresolved link with alias or anchor downgrades cleanly
    expect(sanitizePublicWikilinksInText("![[Concept]]", keySet)).toBe("![[Concept]]");
    expect(sanitizePublicWikilinksInText("[[Concept|Display]]", keySet)).toBe("Display");
    expect(sanitizePublicWikilinksInText("[[Concept#Part]]", keySet)).toBe("Concept#Part");
    expect(
      sanitizePublicWikilinksInText("[[Public Doc|Public Label]]", keySet, {
        preservePublicWikilink: false,
      }),
    ).toBe("Public Label");
  });

  test("excerptMayLeakPrivateKey checks direct markers, 1-char skips, and exact truncated prefix boundaries", () => {
    const privateShort = makeSummary({ id: "doc_p_short", slug: "s", title: "z" });
    const privateAscii = makeSummary({ id: "doc_p_ascii", slug: "secret-plan", title: "alpha" });
    const keySet = buildPublicWikilinkKeySet([], [privateShort, privateAscii]);

    expect(excerptMayLeakPrivateKey("", keySet)).toBe(false);
    expect(excerptMayLeakPrivateKey("uses ade:bind_1", keySet)).toBe(true);
    expect(excerptMayLeakPrivateKey("uses doc_123", keySet)).toBe(true);
    expect(excerptMayLeakPrivateKey("uses note.md", keySet)).toBe(true);
    expect(excerptMayLeakPrivateKey("uses a/b", keySet)).toBe(true);
    expect(excerptMayLeakPrivateKey("uses a\\b", keySet)).toBe(true);
    expect(excerptMayLeakPrivateKey("uses [[wiki", keySet)).toBe(true);
    expect(excerptMayLeakPrivateKey("clean summary with z letter", keySet)).toBe(false);
    // 3-char ASCII prefix before ellipsis is below minPrefix=4
    expect(excerptMayLeakPrivateKey("tail alp…", keySet)).toBe(false);
    // 4-char ASCII prefix before ellipsis hits exact minPrefix=4
    expect(excerptMayLeakPrivateKey("tail alph…", keySet)).toBe(true);
    // Non-truncated trailing prefix must not match
    expect(excerptMayLeakPrivateKey("tail alph", keySet)).toBe(false);
    // Empty private key set short-circuits cleanly
    const emptyKeys = buildPublicWikilinkKeySet([], []);
    expect(excerptMayLeakPrivateKey("plain excerpt…", emptyKeys)).toBe(false);
  });

  test("rewritePublicAttachmentUrls, degradeArtifactBlocksInMarkdown, and evaluateEmbeddedInkadeViews cover fallback and projection options", async () => {
    expect(rewritePublicAttachmentUrls("No links here", (id) => `/pub/${id}`)).toBe("No links here");
    expect(
      rewritePublicAttachmentUrls(
        "![x](/api/v1/attachments/att_123/download)",
        (id) => `/pub/${id}`,
      ),
    ).toBe("![x](/pub/att_123)");

    expect(
      await degradeArtifactBlocksInMarkdown(undefined, asWorkspaceId("ws_1"), asDocumentId("doc_1"), "Plain"),
    ).toBe("Plain");
    const artifactMd = "```inkade-artifact\nid: art_1\ntitle: Chart\n```";
    const fallbackNoStore = await degradeArtifactBlocksInMarkdown(
      undefined,
      asWorkspaceId("ws_1"),
      asDocumentId("doc_1"),
      artifactMd,
    );
    expect(fallbackNoStore).not.toContain("```inkade-artifact");

    const fallbackWithStore = await degradeArtifactBlocksInMarkdown(
      {
        listDocumentArtifactsByDocument: () =>
          Promise.resolve([
            {
              id: "art_1",
              workspaceId: asWorkspaceId("ws_1"),
              documentId: asDocumentId("doc_1"),
              title: "Chart",
              fallbackMarkdown: "Fallback chart summary",
              capabilities: [],
              sources: [],
              sandboxPolicy: "strict",
              contentSha256: "0".repeat(64),
              createdAt: "2026-12-23T00:00:00.000Z",
              updatedAt: "2026-12-23T00:00:00.000Z",
              version: 1,
            },
          ] as unknown as Awaited<ReturnType<import("@inkade/db").InkadeDbKernel["blob"]["listDocumentArtifactsByDocument"]>>),
      },
      asWorkspaceId("ws_1"),
      asDocumentId("doc_1"),
      artifactMd,
    );
    expect(fallbackWithStore).toContain("Fallback chart summary");

    expect(
      evaluateEmbeddedInkadeViews({
        blocks: [],
        docs: [],
        resolveSchemaFields: () => [],
      }),
    ).toBeUndefined();

    const blocks = extractValidInkadeViewBlocks(
      '```inkade-view\n{"mode":"table"}\n```',
    );
    const paddedBlock = { ...blocks[0]!, raw: `  ${blocks[0]!.raw}  ` };
    const docWithExtras = {
      ...makeSummary({
        id: "doc_view_1",
        title: "View Doc",
        sourceUrl: "https://example.com",
      }),
      publicShareToken: "tok_pub",
    };
    const docPlain = makeSummary({ id: "doc_view_2", title: "Plain Doc" });
    const evaluated = evaluateEmbeddedInkadeViews({
      blocks: [paddedBlock],
      docs: [docWithExtras, docPlain],
      resolveSchemaFields: () => [],
      postProcessSnapshot: (res) => res,
      includeSpaceIdInItems: false,
    });
    expect(evaluated?.[paddedBlock.raw]).toBeDefined();
    expect(evaluated?.[blocks[0]!.raw]).toBeDefined();
    const docs = evaluated?.[blocks[0]!.raw]?.documents ?? [];
    const first = docs.find((d) => d.id === docWithExtras.id);
    const second = docs.find((d) => d.id === docPlain.id);
    expect(first).not.toHaveProperty("spaceId");
    expect(first?.sourceUrl).toBe("https://example.com");
    expect(first?.publicShareToken).toBe("tok_pub");
    expect(first?.properties).toEqual({ topic: "systems", hidden: "drop" });
    expect(second).not.toHaveProperty("sourceUrl");
    expect(second).not.toHaveProperty("publicShareToken");
  });
});
