import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createInkadeApp, type InkadeAppInstance } from "./app.ts";

interface ScopeRulesHarness {
  readonly baseUrl: string;
  readonly instance: InkadeAppInstance;
  readonly server: ReturnType<typeof Bun.serve>;
  readonly tempDir: string;
}

const harnesses: ScopeRulesHarness[] = [];

async function startScopeRulesServer(localAutoAuth = true): Promise<ScopeRulesHarness> {
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-scope-rules-match-"));
  const instance = createInkadeApp({
    dbPath: join(tempDir, "inkade.db"),
    dataDir: tempDir,
    localAutoAuth,
    authSecret: "test-secret-key-for-scope-rules-match-suite-32b",
  });
  await instance.ready;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: instance.app.fetch,
    idleTimeout: 30,
  });

  const harness: ScopeRulesHarness = {
    baseUrl: `http://127.0.0.1:${server.port}`,
    instance,
    server,
    tempDir,
  };
  harnesses.push(harness);
  return harness;
}

async function expectRejectsStatus(
  promise: Promise<unknown>,
  expected: { readonly status: number; readonly code?: string | undefined },
): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toMatchObject(expected);
}

afterEach(() => {
  while (harnesses.length > 0) {
    const h = harnesses.pop();
    if (!h) continue;
    void h.server.stop(true);
    h.instance.close();
    rmSync(h.tempDir, { recursive: true, force: true });
  }
});

describe("POST /api/v1/scope-rules/match & read access control", () => {
  test("matches git_remote (SSH vs HTTPS), path_glob, and repo_name in descending priority and enforces workspace read auth", async () => {
    const { baseUrl } = await startScopeRulesServer(true);
    const adminSdk = createInkadeClient({ baseUrl });

    const repoRule = await adminSdk.scopeRules.create({
      matchType: "repo_name",
      pattern: "inkade",
      writableSpaceIds: [DEFAULT_SPACE_IDS.daily],
      readonlySpaceIds: [],
      priority: 10,
      extraInstructions: "Repo fallback instruction.",
    });

    const globRule = await adminSdk.scopeRules.create({
      matchType: "path_glob",
      pattern: "/Users/*/projects/inkade/**",
      writableSpaceIds: [DEFAULT_SPACE_IDS.projects],
      readonlySpaceIds: [DEFAULT_SPACE_IDS.research],
      priority: 25,
      extraInstructions: "Path glob instruction.",
    });

    const remoteRule = await adminSdk.scopeRules.create({
      matchType: "git_remote",
      pattern: "https://github.com/acme/inkade.git",
      writableSpaceIds: [DEFAULT_SPACE_IDS.projects, DEFAULT_SPACE_IDS.daily],
      readonlySpaceIds: [DEFAULT_SPACE_IDS.daily, DEFAULT_SPACE_IDS.research],
      defaultInboxSpaceId: DEFAULT_SPACE_IDS.inbox,
      defaultResearchSpaceId: DEFAULT_SPACE_IDS.research,
      priority: 50,
      extraInstructions: "Prefer primary remote instructions.",
    });

    const combined = await adminSdk.scopeRules.match({
      repoName: "inkade",
      gitRemote: "git@github.com:acme/inkade.git",
      localPath: "/Users/alice/projects/inkade/apps/web",
    });

    expect(combined.matched?.rule.id).toBe(remoteRule.id);
    expect(combined.matched?.rule.extraInstructions).toBe("Prefer primary remote instructions.");
    expect(combined.matched?.writableSpaceIds).toEqual([
      DEFAULT_SPACE_IDS.projects,
      DEFAULT_SPACE_IDS.daily,
    ]);
    expect(combined.matched?.readonlySpaceIds).toEqual([
      DEFAULT_SPACE_IDS.daily,
      DEFAULT_SPACE_IDS.research,
    ]);
    expect(combined.matched?.allReadableSpaceIds).toEqual([
      DEFAULT_SPACE_IDS.projects,
      DEFAULT_SPACE_IDS.daily,
      DEFAULT_SPACE_IDS.research,
    ]);
    expect(combined.matches.map((m) => m.rule.id)).toEqual([
      remoteRule.id,
      globRule.id,
      repoRule.id,
    ]);

    const globOnly = await adminSdk.scopeRules.match({
      localPath: "/Users/alice/projects/inkade/packages/core",
    });
    expect(globOnly.matched?.rule.id).toBe(globRule.id);
    expect(globOnly.matches.map((m) => m.rule.id)).toEqual([globRule.id]);

    const repoOnly = await adminSdk.scopeRules.match({
      repoName: "INKADE",
    });
    expect(repoOnly.matched?.rule.id).toBe(repoRule.id);

    const noMatch = await adminSdk.scopeRules.match({
      repoName: "unrelated-project",
      gitRemote: "https://github.com/other/repo.git",
      localPath: "/tmp/unrelated",
    });
    expect(noMatch.matched).toBeNull();
    expect(noMatch.matches).toEqual([]);

    // Scoped reader with access to Research space can list and match rules
    const { rawToken: readToken } = await adminSdk.tokens.create({
      name: "research-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const readerSdk = createInkadeClient({ baseUrl, token: readToken });
    expect((await readerSdk.scopeRules.list()).length).toBeGreaterThanOrEqual(3);
    const readerMatch = await readerSdk.scopeRules.match({
      gitRemote: "git@github.com:acme/inkade.git",
    });
    expect(readerMatch.matched?.rule.id).toBe(remoteRule.id);

    // Zero-space token with no readable spaces is denied 403 FORBIDDEN on both list and match
    const { rawToken: emptyToken } = await adminSdk.tokens.create({
      name: "empty-scope-token",
      scope: {
        permission: "read",
        spaceIds: [],
        includeDescendants: false,
        denyHardDelete: true,
      },
    });
    const emptySdk = createInkadeClient({ baseUrl, token: emptyToken });
    await expectRejectsStatus(emptySdk.scopeRules.list(), { status: 403, code: "FORBIDDEN" });
    await expectRejectsStatus(
      emptySdk.scopeRules.match({ repoName: "inkade" }),
      { status: 403, code: "FORBIDDEN" },
    );
  });

  test("rejects unauthenticated requests with 401 when localAutoAuth is disabled", async () => {
    const { baseUrl } = await startScopeRulesServer(false);
    const anonList = await fetch(`${baseUrl}/api/v1/scope-rules`);
    expect(anonList.status).toBe(401);

    const anonMatch = await fetch(`${baseUrl}/api/v1/scope-rules/match`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ repoName: "inkade" }),
    });
    expect(anonMatch.status).toBe(401);
  });
});
