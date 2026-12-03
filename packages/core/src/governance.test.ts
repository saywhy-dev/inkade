import { describe, expect, test } from "bun:test";
import {
  ADMIN_USER_SCOPE,
  asSpaceId,
  assertGovernanceAllowed,
  INKADE_TOOL_ACTION_CATEGORIES,
  INKADE_TOOL_DEFINITIONS,
  InkadeError,
  intersectTokenScopes,
  tokenScopeSchema,
  type Space,
  type TokenScope,
} from "./index.ts";

describe("Phase 52 — Governance guardrails & tool annotations", () => {
  test("assertGovernanceAllowed & tokenScopeSchema enforce owner-only governance guardrails", () => {
    expect(ADMIN_USER_SCOPE.allowGovernanceMutation).toBe(true);

    const parsedDefault = tokenScopeSchema.parse({
      permission: "admin",
      spaceIds: "*",
    });
    expect(parsedDefault.allowGovernanceMutation).toBeUndefined();

    expect(() =>
      assertGovernanceAllowed("token", parsedDefault, "token.create"),
    ).toThrow(InkadeError);

    try {
      assertGovernanceAllowed("token", parsedDefault, "public_site.create");
      throw new Error("Expected FORBIDDEN");
    } catch (err) {
      expect(err).toBeInstanceOf(InkadeError);
      expect((err as InkadeError).code).toBe("FORBIDDEN");
    }

    const explicitlyBlocked: TokenScope = {
      ...parsedDefault,
      allowGovernanceMutation: false,
    };
    expect(() =>
      assertGovernanceAllowed("token", explicitlyBlocked, "share_link.create"),
    ).toThrow();

    const explicitlyAllowed: TokenScope = {
      ...parsedDefault,
      allowGovernanceMutation: true,
    };
    expect(() =>
      assertGovernanceAllowed("token", explicitlyAllowed, "token.create"),
    ).not.toThrow();

    expect(() =>
      assertGovernanceAllowed("user", ADMIN_USER_SCOPE, "token.create"),
    ).not.toThrow();

    const spaces: readonly Pick<Space, "id" | "parentId">[] = [
      { id: asSpaceId("spc_research"), parentId: null },
    ];
    const intersected = intersectTokenScopes(explicitlyAllowed, parsedDefault, spaces);
    expect(intersected.allowGovernanceMutation).toBeUndefined();
    const bothAllowed = intersectTokenScopes(explicitlyAllowed, ADMIN_USER_SCOPE, spaces);
    expect(bothAllowed.allowGovernanceMutation).toBe(true);
  });

  test("INKADE_TOOL_DEFINITIONS defines actionCategory and calibrated openWorldHint for all 45 tools", () => {
    expect(INKADE_TOOL_DEFINITIONS.length).toBe(45);
    const allowedCategories = new Set<string>(INKADE_TOOL_ACTION_CATEGORIES);

    const openWorldTools = INKADE_TOOL_DEFINITIONS.filter((t) => t.annotations.openWorldHint);
    expect(openWorldTools.map((t) => t.mcpName)).toEqual(["clip_url"]);

    for (const def of INKADE_TOOL_DEFINITIONS) {
      expect(allowedCategories.has(def.actionCategory)).toBe(true);
      expect(typeof def.annotations.openWorldHint).toBe("boolean");
      if (def.mcpName === "trash_document") {
        expect(def.actionCategory).toBe("remove");
      } else if (def.mcpName === "get_audit_logs") {
        expect(def.actionCategory).toBe("governance");
      } else if (!def.mutating) {
        expect(def.actionCategory).toBe("read");
      } else {
        expect(def.actionCategory).toBe("write");
      }
    }
  });
});
