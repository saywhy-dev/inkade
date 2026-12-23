import { describe, expect, test } from "bun:test";
import {
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  MCP_TOOLSETS,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createExecutionContext } from "../application/execution-context.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import { createMcpToolHandlers } from "./handlers.ts";

registerAutoCleanup();

function uniqueTags(count: number, prefix = "tag"): string[] {
  return Array.from({ length: count }, (_, i) => `${prefix}${i}`);
}

function inlineTagsLine(count: number, prefix = "inline"): string {
  return uniqueTags(count, prefix).map((tag) => `#${tag}`).join(" ");
}

describe("R6 MCP merged final-state document write limits", () => {
  test("scaffold_document, patch_document_section, and upsert_document enforce assembled/merged bounds", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-r6-mcp-docs-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const handlers = createMcpToolHandlers({
      services: instance.services,
      kernel: instance.kernel,
      activeToolsets: [...MCP_TOOLSETS.values],
    });
    const spaceId = DEFAULT_SPACE_IDS.research;

    const oversizedChunk = "a".repeat(60_000);
    await expectInkadeError(
      handlers.scaffold_document(
        owner,
        {
          spaceId,
          title: "Oversized Scaffold",
          tags: [],
          pinned: false,
          sections: Array.from({ length: 40 }, (_, i) => ({
            heading: `Section ${i}`,
            initialMarkdown: oversizedChunk,
          })),
          returnContent: false,
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const baseHeading = "## Body\n\n";
    const baseText = `${baseHeading}${"b".repeat(1_500_000)}`;
    const doc = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "MCP Patch Limit Target",
      contentMarkdown: baseText,
      tags: uniqueTags(180, "pre"),
    });
    const exactRemaining = DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH - baseText.length - 2;
    const patchedExact = await handlers.patch_document_section(
      owner,
      {
        documentId: doc.id,
        headingPath: "Body",
        mode: "append",
        markdown: "p".repeat(exactRemaining),
        createIfMissing: false,
        returnContent: false,
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(patchedExact.document.version).toBe(doc.version + 1);

    await expectInkadeError(
      handlers.patch_document_section(
        owner,
        {
          documentId: doc.id,
          headingPath: "Body",
          mode: "append",
          markdown: "x",
          createIfMissing: false,
          returnContent: false,
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );

    const smallDoc = await instance.services.document.createDocument(owner, {
      spaceId,
      kind: "article",
      title: "MCP Patch Tags Target",
      contentMarkdown: "## Notes\n\nbase",
      tags: uniqueTags(180, "base"),
    });
    await expectInkadeError(
      handlers.upsert_document(
        owner,
        {
          documentId: smallDoc.id,
          tags: uniqueTags(180, "base"),
          contentMarkdown: inlineTagsLine(21, "mcp"),
          returnContent: false,
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      handlers.patch_document_section(
        owner,
        {
          documentId: smallDoc.id,
          headingPath: "Notes",
          mode: "append",
          markdown: inlineTagsLine(21, "mp"),
          createIfMissing: false,
          returnContent: false,
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { status: 400, code: "VALIDATION_ERROR" },
    );
  });
});
