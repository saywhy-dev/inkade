import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  INKADE_MCP_TOOL_NAMES,
  INKADE_TOOL_DEFINITIONS,
  asDocumentId,
  asWorkspaceInvitationId,
  createId,
  extractSourceDomain,
  idSchema,
  isPrefixedId,
  parseId,
  parseMcpToolsets,
  selectVisibleMcpTools,
  stripLeadingDuplicateTitle,
  todayLocalDateString,
  workspaceInvitationIdSchema,
  ID_PREFIXES,
  type TokenScope,
} from "./index.ts";

describe("@inkade/core ids, dates, markdown & tool definitions", () => {
  test("branded ID helpers and Zod schemas validate prefixes cleanly", () => {
    const docId = createId(ID_PREFIXES.document);
    expect(isPrefixedId(ID_PREFIXES.document, docId)).toBe(true);
    expect(parseId(ID_PREFIXES.document, docId)).toBe(docId);
    expect(() => parseId(ID_PREFIXES.space, docId)).toThrow();

    const artId = createId(ID_PREFIXES.documentArtifact);
    expect(isPrefixedId(ID_PREFIXES.documentArtifact, artId)).toBe(true);
    expect(artId.startsWith("art_")).toBe(true);

    const invId = createId(ID_PREFIXES.workspaceInvitation);
    expect(isPrefixedId(ID_PREFIXES.workspaceInvitation, invId)).toBe(true);
    expect(invId.startsWith("winv_")).toBe(true);
    expect(parseId(ID_PREFIXES.workspaceInvitation, invId)).toBe(invId);
    expect(workspaceInvitationIdSchema.parse(invId)).toBe(invId);
    expect(workspaceInvitationIdSchema.safeParse("ws_wrong").success).toBe(false);
    expect<string>(asWorkspaceInvitationId("winv_custom")).toBe("winv_custom");

    const schema = idSchema(ID_PREFIXES.document);
    expect(schema.parse(docId)).toBe(docId);
    expect(schema.safeParse("spc_wrong").success).toBe(false);
    expect(schema.safeParse("").success).toBe(false);
    expect<string>(asDocumentId("custom_legacy")).toBe("custom_legacy");
    expect(isPrefixedId(ID_PREFIXES.document, "doc_")).toBe(false);
    expect(isPrefixedId(ID_PREFIXES.document, "custom_legacy")).toBe(false);
  });

  test("shared markdown and date helpers normalize titles, domains, and dates", () => {
    expect(stripLeadingDuplicateTitle("# My Title\n\nBody paragraph.", "My Title")).toBe(
      "Body paragraph.",
    );
    expect(stripLeadingDuplicateTitle("# Other Heading\n\nBody", "My Title")).toBe(
      "# Other Heading\n\nBody",
    );
    expect(extractSourceDomain("https://www.example.com/posts/1")).toBe("example.com");
    expect(extractSourceDomain("not-a-url")).toBeNull();
    expect(todayLocalDateString(new Date(2026, 10, 25))).toBe("2026-11-25");
  });

  test("INKADE_TOOL_DEFINITIONS defines 36 unique JSON-Schema-serializable tools with 100% param descriptions & outputSchema", () => {
    expect(INKADE_TOOL_DEFINITIONS.length).toBe(36);
    expect(INKADE_MCP_TOOL_NAMES.length).toBe(36);
    for (const def of INKADE_TOOL_DEFINITIONS) {
      expect(def.name).toBe(`inkade_${def.mcpName}`);
      expect(def.title.trim().length).toBeGreaterThan(0);
      expect(def.whenToUse.trim().length).toBeGreaterThan(0);

      const inputJson = z.toJSONSchema(def.inputSchema) as {
        type?: string;
        properties?: Record<string, { description?: string }>;
      };
      expect(inputJson.type).toBe("object");
      for (const [paramName, propSchema] of Object.entries(inputJson.properties ?? {})) {
        expect(
          typeof propSchema.description === "string" && propSchema.description.trim().length > 0,
        ).toBe(true);
        if (!propSchema.description) {
          throw new Error(`Missing .describe() on ${def.mcpName}.${paramName}`);
        }
      }

      const outputJson = z.toJSONSchema(def.outputSchema) as {
        type?: string;
        additionalProperties?: unknown;
      };
      expect(outputJson.type).toBe("object");
      expect(outputJson.additionalProperties).not.toBe(false);
    }
  });

  test("parseMcpToolsets and selectVisibleMcpTools filter cleanly by profile and scope", () => {
    expect(parseMcpToolsets("knowledge")).toEqual(["core", "docs", "highlights"]);
    expect(parseMcpToolsets("daily")).toEqual(["core", "docs", "outline", "highlights"]);
    expect(parseMcpToolsets("ade")).toEqual(["core", "docs", "outline", "ade"]);
    expect(parseMcpToolsets(undefined)).toEqual([
      "core",
      "docs",
      "outline",
      "highlights",
      "ade",
      "artifacts",
      "admin",
    ]);

    // Prototype-chain keys must be reported as invalid tokens, not iterated as toolsets.
    for (const protoToken of ["constructor", "__proto__", "hasOwnProperty"]) {
      expect(() => parseMcpToolsets(protoToken)).toThrow();
    }

    const readKnowledgeScope: TokenScope = {
      spaceIds: "*",
      includeDescendants: true,
      permission: "read",
      denyHardDelete: true,
    };
    const filtered = selectVisibleMcpTools(
      readKnowledgeScope,
      parseMcpToolsets("knowledge"),
      INKADE_TOOL_DEFINITIONS,
    );
    expect(filtered.visible.every((t) => !t.mutating)).toBe(true);
    expect(filtered.visible.map((t) => t.mcpName)).not.toContain("upsert_document");
    expect(filtered.visible.map((t) => t.mcpName)).not.toContain("create_upload_url");
    expect(filtered.visible.map((t) => t.mcpName)).not.toContain("get_audit_logs");
    expect(filtered.hiddenByScope.has("upsert_document")).toBe(true);
    expect(filtered.hiddenByScope.has("create_upload_url")).toBe(true);
    expect(filtered.hiddenByToolset.has("get_daily_outline")).toBe(true);
  });

  test("selectVisibleMcpTools fails closed for the deny-all `allowedKinds: []` scope", () => {
    const denyAllKindsScope: TokenScope = {
      spaceIds: "*",
      includeDescendants: true,
      permission: "write",
      denyHardDelete: true,
      allowedKinds: [],
    };
    const filtered = selectVisibleMcpTools(
      denyAllKindsScope,
      parseMcpToolsets(undefined),
      INKADE_TOOL_DEFINITIONS,
    );

    expect(filtered.visible).toEqual([]);
    expect(filtered.hiddenByScope.size).toBe(INKADE_TOOL_DEFINITIONS.length);
    expect(filtered.hiddenByScope.has("ensure_space_path")).toBe(true);
    expect(filtered.hiddenByScope.has("upsert_space_schema")).toBe(true);
    expect(filtered.hiddenByScope.has("append_outline_node")).toBe(true);

    // A non-empty `allowedKinds` still only narrows kind-scoped tools.
    const articleOnly = selectVisibleMcpTools(
      { ...denyAllKindsScope, allowedKinds: ["article"] },
      parseMcpToolsets(undefined),
      INKADE_TOOL_DEFINITIONS,
    );
    expect(articleOnly.hiddenByScope.has("get_daily_outline")).toBe(true);
    expect(articleOnly.hiddenByScope.has("clip_url")).toBe(true);
    expect(articleOnly.hiddenByScope.has("scaffold_document")).toBe(false);
    expect(articleOnly.hiddenByScope.has("whoami_scope")).toBe(false);

    // Omitting `allowedKinds` keeps the historical "all kinds" behavior.
    const { allowedKinds: _omitted, ...unrestricted }: TokenScope = denyAllKindsScope;
    expect(
      selectVisibleMcpTools(unrestricted, parseMcpToolsets("core"), INKADE_TOOL_DEFINITIONS).visible
        .length,
    ).toBeGreaterThan(0);
  });
});
