import { describe, expect, test } from "bun:test";
import { InkadeError } from "./errors.ts";
import { asSpaceId } from "./ids.ts";
import { INKADE_TOOL_ACTION_CATEGORIES } from "./mcp/tool-builder.ts";
import { ADMIN_USER_SCOPE, assertGovernanceAllowed, intersectTokenScopes } from "./scope.ts";
import { tokenScopeSchema, type Space, type TokenScope } from "./types/index.ts";

describe("Phase 52 — Governance guardrails & action categories", () => {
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

  test("INKADE_TOOL_ACTION_CATEGORIES enumerates bounded governance taxonomy", () => {
    expect(INKADE_TOOL_ACTION_CATEGORIES.values).toContain("read");
    expect(INKADE_TOOL_ACTION_CATEGORIES.values).toContain("write");
    expect(INKADE_TOOL_ACTION_CATEGORIES.values).toContain("remove");
    expect(INKADE_TOOL_ACTION_CATEGORIES.values).toContain("governance");
  });
});
