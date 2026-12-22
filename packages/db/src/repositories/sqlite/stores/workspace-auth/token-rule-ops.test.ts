import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asProjectRuleId,
  asSpaceId,
  asWorkspaceId,
  InkadeError,
  type TokenScope,
} from "@inkade/core";
import { DEFAULT_LOCAL_OWNER_ID } from "../../../../seed.ts";
import { withTestDb } from "../../../../test-helpers/sqlite-harness.ts";
import type { SqliteRepoContext } from "../../helpers/common.ts";
import { SqliteTransactionRunner } from "../../transaction.ts";
import { createTokenRuleOps } from "./token-rule-ops.ts";

function makeRepoCtx(ctx: {
  readonly sqlite: SqliteRepoContext["sqlite"];
  readonly db: SqliteRepoContext["db"];
}): SqliteRepoContext {
  return {
    sqlite: ctx.sqlite,
    db: ctx.db,
    tx: new SqliteTransactionRunner(ctx.sqlite),
  };
}

async function expectInkadeErrorCode(
  promise: Promise<unknown>,
  code: InkadeError["code"],
): Promise<void> {
  try {
    await promise;
    throw new Error(`Expected InkadeError(${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(InkadeError);
    expect((err as InkadeError).code).toBe(code);
  }
}

const READ_SCOPE: TokenScope = {
  permission: "read",
  spaceIds: [asSpaceId("spc_research")],
  includeDescendants: true,
  denyHardDelete: true,
};

const WRITE_SCOPE: TokenScope = {
  permission: "write",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
};

describe("workspace-auth/token-rule-ops", () => {
  test("API token CRUD enforces workspace isolation, null clearing, idempotent revoke, and touch timestamps", async () => {
    await withTestDb(async (env) => {
      const ops = createTokenRuleOps(makeRepoCtx(env));
      const wsId = env.workspace.id;
      const otherWs = asWorkspaceId("ws_other_tok_rule");
      await env.kernel.workspaceAuth.ensureWorkspace({
        id: otherWs,
        slug: "other-tok-rule",
        name: "Other Token Workspace",
        ownerUserId: DEFAULT_LOCAL_OWNER_ID,
      });

      expect(await ops.findApiTokenByHash("hash_absent")).toBeNull();
      expect(await ops.getApiTokenById(wsId, "tok_absent")).toBeNull();

      const created = await ops.createApiToken(wsId, {
        id: asApiTokenId("tok_rule_1"),
        name: "Reader Token",
        tokenHash: "hash_rule_1",
        tokenPrefix: "ink_rule1",
        scope: READ_SCOPE,
        issuerRef: "cli",
        expiresAt: "2027-01-01T00:00:00.000Z",
      });
      expect(created.id).toBe(asApiTokenId("tok_rule_1"));
      expect(created.issuerRef).toBe("cli");
      expect(created.expiresAt).toBe("2027-01-01T00:00:00.000Z");
      expect(created.revokedAt).toBeNull();

      const byHash = await ops.findApiTokenByHash("hash_rule_1");
      expect(byHash?.tokenHash).toBe("hash_rule_1");
      expect(byHash?.token.id).toBe(created.id);

      expect((await ops.getApiTokenById(wsId, created.id))?.name).toBe("Reader Token");
      expect(await ops.getApiTokenById(otherWs, created.id)).toBeNull();
      expect((await ops.listApiTokens(wsId)).map((t) => t.id)).toEqual([created.id]);

      // Cross-workspace update/revoke fail closed with NOT_FOUND.
      await expectInkadeErrorCode(ops.updateApiToken(otherWs, created.id, { name: "Hijack" }), "NOT_FOUND");
      await expectInkadeErrorCode(ops.updateApiToken(wsId, "tok_missing", { name: "Nope" }), "NOT_FOUND");
      await expectInkadeErrorCode(ops.revokeApiToken(otherWs, created.id), "NOT_FOUND");
      await expectInkadeErrorCode(ops.revokeApiToken(wsId, "tok_missing"), "NOT_FOUND");

      // Partial update preserves unspecified fields; explicit null clears expiresAt.
      const renamed = await ops.updateApiToken(wsId, created.id, { name: "Renamed Token" });
      expect(renamed.name).toBe("Renamed Token");
      expect(renamed.scope).toEqual(READ_SCOPE);
      expect(renamed.expiresAt).toBe("2027-01-01T00:00:00.000Z");

      const updated = await ops.updateApiToken(wsId, created.id, {
        scope: WRITE_SCOPE,
        expiresAt: null,
      });
      expect(updated.name).toBe("Renamed Token");
      expect(updated.scope).toEqual(WRITE_SCOPE);
      expect(updated.expiresAt).toBeNull();

      // touchApiTokenLastUsed supports explicit timestamp and default nowIso.
      await ops.touchApiTokenLastUsed(created.id, "2026-12-10T01:02:03.000Z");
      expect((await ops.getApiTokenById(wsId, created.id))?.lastUsedAt).toBe(
        "2026-12-10T01:02:03.000Z",
      );
      await ops.touchApiTokenLastUsed(created.id);
      expect((await ops.getApiTokenById(wsId, created.id))?.lastUsedAt).not.toBeNull();

      // First revoke sets revokedAt; second revoke keeps the original timestamp.
      const firstRevoke = await ops.revokeApiToken(wsId, created.id);
      expect(firstRevoke.revokedAt).not.toBeNull();
      const secondRevoke = await ops.revokeApiToken(wsId, created.id);
      expect(secondRevoke.revokedAt).toBe(firstRevoke.revokedAt);
    });
  });

  test("project scope rule CRUD preserves fields via nullish coalescing and enforces workspace isolation", async () => {
    await withTestDb(async (env) => {
      const ops = createTokenRuleOps(makeRepoCtx(env));
      const wsId = env.workspace.id;
      const otherWs = asWorkspaceId("ws_other_scope_rule");
      await env.kernel.workspaceAuth.ensureWorkspace({
        id: otherWs,
        slug: "other-scope-rule",
        name: "Other Rule Workspace",
        ownerUserId: DEFAULT_LOCAL_OWNER_ID,
      });

      const low = await ops.createProjectScopeRule(
        wsId,
        {
          matchType: "repo_name",
          pattern: "alpha",
          priority: 10,
        },
        { id: asProjectRuleId("prl_low") },
      );
      expect(low.id).toBe(asProjectRuleId("prl_low"));
      expect(low.writableSpaceIds).toEqual([]);
      expect(low.readonlySpaceIds).toEqual([]);
      expect(low.defaultInboxSpaceId).toBeUndefined();
      expect(low.defaultResearchSpaceId).toBeUndefined();
      expect(low.extraInstructions).toBeUndefined();

      const high = await ops.createProjectScopeRule(wsId, {
        matchType: "git_remote",
        pattern: "github.com/org/repo",
        writableSpaceIds: [asSpaceId("spc_research")],
        readonlySpaceIds: [asSpaceId("spc_inbox")],
        defaultInboxSpaceId: asSpaceId("spc_inbox"),
        defaultResearchSpaceId: asSpaceId("spc_research"),
        extraInstructions: "Initial note",
      });
      expect(high.priority).toBe(100);
      expect((await ops.listProjectScopeRules(wsId)).map((r) => r.id)).toEqual([high.id, low.id]);

      // Cross-workspace and missing update/delete fail closed.
      await expectInkadeErrorCode(
        ops.updateProjectScopeRule(otherWs, high.id, { pattern: "hijack" }),
        "NOT_FOUND",
      );
      await expectInkadeErrorCode(
        ops.updateProjectScopeRule(wsId, "prl_missing", { pattern: "nope" }),
        "NOT_FOUND",
      );
      await expectInkadeErrorCode(ops.deleteProjectScopeRule(otherWs, high.id), "NOT_FOUND");
      await expectInkadeErrorCode(ops.deleteProjectScopeRule(wsId, "prl_missing"), "NOT_FOUND");

      // Partial update preserves every omitted optional field including inbox/research defaults and instructions.
      const preserved = await ops.updateProjectScopeRule(wsId, high.id, { priority: 200 });
      expect(preserved.matchType).toBe("git_remote");
      expect(preserved.pattern).toBe("github.com/org/repo");
      expect(preserved.writableSpaceIds).toEqual([asSpaceId("spc_research")]);
      expect(preserved.readonlySpaceIds).toEqual([asSpaceId("spc_inbox")]);
      expect(preserved.defaultInboxSpaceId).toBe(asSpaceId("spc_inbox"));
      expect(preserved.defaultResearchSpaceId).toBe(asSpaceId("spc_research"));
      expect(preserved.extraInstructions).toBe("Initial note");
      expect(preserved.priority).toBe(200);

      // Explicit updates overwrite all fields cleanly.
      const overwritten = await ops.updateProjectScopeRule(wsId, high.id, {
        matchType: "path_glob",
        pattern: "/work/**",
        writableSpaceIds: [asSpaceId("spc_inbox")],
        readonlySpaceIds: [],
        defaultInboxSpaceId: asSpaceId("spc_research"),
        defaultResearchSpaceId: asSpaceId("spc_inbox"),
        extraInstructions: "Updated note",
        priority: 50,
      });
      expect(overwritten.matchType).toBe("path_glob");
      expect(overwritten.pattern).toBe("/work/**");
      expect(overwritten.writableSpaceIds).toEqual([asSpaceId("spc_inbox")]);
      expect(overwritten.readonlySpaceIds).toEqual([]);
      expect(overwritten.defaultInboxSpaceId).toBe(asSpaceId("spc_research"));
      expect(overwritten.defaultResearchSpaceId).toBe(asSpaceId("spc_inbox"));
      expect(overwritten.extraInstructions).toBe("Updated note");
      expect(overwritten.priority).toBe(50);

      await ops.deleteProjectScopeRule(wsId, high.id);
      expect((await ops.listProjectScopeRules(wsId)).map((r) => r.id)).toEqual([low.id]);
    });
  });
});
