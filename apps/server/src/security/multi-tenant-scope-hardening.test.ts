/**
 * Multi-tenant scope & server baseline hardening regression suite.
 *
 * Covers the permanent reversal gates for:
 *  - P1-01: empty `tagAllowlist: []` must be a deny-all scope on every document read channel
 *           (REST list/search/highlights/outline-search + MCP tools + briefing evidence).
 *  - P2-01: admin tokens narrowed by `tagAllowlist` / `allowedKinds` must never pass the
 *           "unrestricted admin" gate used by audit logs, audit batches, and token inventory.
 *  - P2-12: unauthenticated `GET /api/v1/bootstrap` redaction, remote-origin CORS loopback
 *           exclusion, and online brute-force rate limiting for `/api/auth/*` + `/api/v1/tokens`.
 */
import { describe, expect, test } from "bun:test";
import { asSpaceId, intersectTokenScopes, type TokenScope } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  buildCorsOriginAllowlist,
  isAllowedCorsOrigin,
  isLoopbackOrigin,
} from "../auth/origin-policy.ts";
import {
  assertAdminPrincipal,
  buildScopeFilter,
  isUnrestrictedAdmin,
} from "../services/scope-guard.ts";
import {
  DEFAULT_AUTH_BRUTE_FORCE_MAX_REQUESTS,
  DEFAULT_TOKEN_MUTATION_MAX_REQUESTS,
  isCredentialAuthPath,
  SlidingWindowRateLimiter,
} from "../lib/rate-limiter.ts";
import {
  callMcpToolJson,
  connectMcpClient,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
  startTestServer,
  TINY_PNG_BYTES,
} from "../test/harness.ts";

registerAutoCleanup();

async function readJson(
  baseUrl: string,
  path: string,
  token?: string,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  const res = await fetch(`${baseUrl}${path}`, { headers });
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

function rows(body: Record<string, unknown>, key: string): readonly unknown[] {
  const value = body[key];
  return Array.isArray(value) ? value : [];
}

const CLASSIFIED_ARTICLE = {
  spaceId: DEFAULT_SPACE_IDS.research,
  kind: "article" as const,
  title: "CONFIDENTIAL-ALPHA-MERGER-2027",
  contentMarkdown: "zebracrossingwire classified merger terms",
  tags: ["classified"],
};

const CLASSIFIED_CLIP = {
  spaceId: DEFAULT_SPACE_IDS.inbox,
  kind: "clip" as const,
  title: "CONFIDENTIAL-BETA-SALARY",
  contentMarkdown: "zebracrossingwire salary band table",
  tags: ["classified"],
};

describe("P1-01 empty tagAllowlist is a deny-all scope on every read channel", () => {
  test("REST list/search/highlights/outline-search and MCP tools return zero rows", async () => {
    const { baseUrl } = await startTestServer();
    const owner = createInkadeClient({ baseUrl });
    const article = await owner.documents.create(CLASSIFIED_ARTICLE);
    await owner.documents.create(CLASSIFIED_CLIP);
    await owner.highlights.create(article.id, {
      quote: "CONFIDENTIAL HIGHLIGHT QUOTE",
      noteMarkdown: "CONFIDENTIAL HIGHLIGHT NOTE",
      color: "amber",
    });
    await owner.outlineNodes.create({
      documentId: article.id,
      contentMarkdown: "CONFIDENTIAL-OUTLINE-NODE",
    });

    const denyAll = await owner.tokens.create({
      name: "deny-all-tags",
      scope: { permission: "admin", spaceIds: "*", tagAllowlist: [] },
    });

    // Fail-closed single-document control (already defended before the fix).
    await expectInkadeError(
      createInkadeClient({ baseUrl, token: denyAll.rawToken }).documents.get(article.id),
      { status: 404, code: "NOT_FOUND" },
    );

    expect(rows(await readJson(baseUrl, "/api/v1/documents?limit=100", denyAll.rawToken), "documents")).toEqual([]);
    expect(
      rows(await readJson(baseUrl, "/api/v1/documents?q=CONFIDENTIAL", denyAll.rawToken), "documents"),
    ).toEqual([]);
    expect(
      rows(await readJson(baseUrl, "/api/v1/search?q=zebracrossingwire", denyAll.rawToken), "hits"),
    ).toEqual([]);
    expect(
      rows(await readJson(baseUrl, "/api/v1/highlights?limit=50", denyAll.rawToken), "highlights"),
    ).toEqual([]);
    expect(
      rows(
        await readJson(baseUrl, "/api/v1/outline-nodes/search?q=CONFIDENTIAL&limit=20", denyAll.rawToken),
        "matches",
      ),
    ).toEqual([]);

    const mcp = await connectMcpClient(baseUrl, { token: denyAll.rawToken });
    try {
      const mcpList = await callMcpToolJson<{ readonly documents: readonly unknown[] }>(
        mcp.client,
        "list_documents",
        { limit: 100 },
      );
      expect(mcpList.json.documents).toEqual([]);
      expect(mcpList.text).not.toContain("CONFIDENTIAL");

      const mcpSearch = await callMcpToolJson<{ readonly hits: readonly unknown[] }>(
        mcp.client,
        "search_documents",
        { q: "zebracrossingwire", mode: "keyword", limit: 20 },
      );
      expect(mcpSearch.json.hits).toEqual([]);
      expect(mcpSearch.text).not.toContain("CONFIDENTIAL");
    } finally {
      await mcp.close();
    }
  });

  test("disjoint tag allowlists intersect to [] (deny-all) and ship no evidence to the external LLM", async () => {
    const captured: string[] = [];
    const { baseUrl } = await startTestServer({
      briefingTransport: {
        generateBriefingText: (params: { readonly evidencePrompt: string }) => {
          captured.push(params.evidencePrompt);
          return Promise.resolve({ text: "## Briefing\n\nsynthetic" });
        },
      },
    });
    const owner = createInkadeClient({ baseUrl });
    await owner.documents.create({
      ...CLASSIFIED_CLIP,
      title: "CONFIDENTIAL-DISJOINT-LEAK",
      sourceUrl: "https://example.com/disjoint",
    });

    const caller = await owner.tokens.create({
      name: "caller-team-a",
      scope: { permission: "write", spaceIds: "*", tagAllowlist: ["team-a"] },
    });
    const jobToken = await owner.tokens.create({
      name: "job-team-b",
      scope: { permission: "write", spaceIds: "*", tagAllowlist: ["team-b"] },
    });

    const callerScope: TokenScope = {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
      tagAllowlist: ["team-a"],
    };
    const jobScope: TokenScope = {
      permission: "write",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
      tagAllowlist: ["team-b"],
    };
    expect(
      intersectTokenScopes(callerScope, jobScope, [{ id: asSpaceId("spc_inbox"), parentId: null }])
        .tagAllowlist,
    ).toEqual([]);

    const job = await owner.briefings.createJob({
      name: "disjoint-tag-intersection",
      cronExpr: "0 9 * * *",
      promptTemplate: "Summarize today's clips.",
      tokenRuleId: jobToken.token.id,
      executionPath: "builtin_rag",
      sources: {
        spaceIds: "*",
        includeClipsLastDays: 30,
        includeRssFeeds: true,
        includeTasks: false,
        contextPackIds: [],
        maxItemsPerSource: 10,
      },
      target: { mode: "daily_section" },
    });

    const callerSdk = createInkadeClient({ baseUrl, token: caller.rawToken });
    await callerSdk.briefings.runJobNow(job.id);
    expect(captured.join("\n")).not.toContain("CONFIDENTIAL-DISJOINT-LEAK");
  });

  test("briefing evidence re-validates scope even when the SQL pushdown over-returns rows", async () => {
    const captured: string[] = [];
    const { baseUrl, instance } = await startTestServer({
      briefingTransport: {
        generateBriefingText: (params: { readonly evidencePrompt: string }) => {
          captured.push(params.evidencePrompt);
          return Promise.resolve({ text: "## Briefing\n\nsynthetic" });
        },
      },
    });
    const owner = createInkadeClient({ baseUrl });
    await owner.documents.create({
      ...CLASSIFIED_CLIP,
      title: "CONFIDENTIAL-PUSHDOWN-REGRESSION",
      sourceUrl: "https://example.com/regression",
    });
    const denyAll = await owner.tokens.create({
      name: "deny-all-briefing",
      scope: { permission: "write", spaceIds: "*", tagAllowlist: [] },
    });
    const job = await owner.briefings.createJob({
      name: "pushdown-regression",
      cronExpr: "0 9 * * *",
      promptTemplate: "Summarize today's clips.",
      tokenRuleId: denyAll.token.id,
      executionPath: "builtin_rag",
      sources: {
        spaceIds: "*",
        includeClipsLastDays: 30,
        includeRssFeeds: true,
        includeTasks: false,
        contextPackIds: [],
        maxItemsPerSource: 10,
      },
      target: { mode: "daily_section" },
    });

    // Simulate a future regression in the SQL pushdown: the tag predicate is dropped and the
    // repository hands back out-of-scope summaries. The evidence post-filter must still block them.
    const documentRepo = instance.repos.document;
    const originalListSummaries = documentRepo.listDocumentSummaries.bind(documentRepo);
    documentRepo.listDocumentSummaries = (
      workspaceId: Parameters<typeof originalListSummaries>[0],
      options: Parameters<typeof originalListSummaries>[1],
    ) =>
      originalListSummaries(workspaceId, {
        ...options,
        tagAllowlist: undefined,
      });
    try {
      await owner.briefings.runJobNow(job.id);
    } finally {
      documentRepo.listDocumentSummaries = originalListSummaries;
    }

    const evidence = captured.join("\n");
    expect(evidence).not.toContain("CONFIDENTIAL-PUSHDOWN-REGRESSION");
  });
});

describe("P2-01 restricted admin tokens fail closed on admin-only read surfaces", () => {
  test("audit logs, audit batches, and token inventory reject tag/kind narrowed admin tokens", async () => {
    const { baseUrl } = await startTestServer();
    const owner = createInkadeClient({ baseUrl });
    const doc = await owner.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "CLASSIFIED-AUDIT-TARGET",
      contentMarkdown: "SECRET-BODY-LINE-ONE merger numbers",
      tags: ["classified"],
    });
    await owner.documents.update(doc.id, {
      contentMarkdown: "SECRET-BODY-LINE-TWO merger numbers",
      changeSummary: "secret edit",
    });

    const restrictedTokens = await Promise.all([
      owner.tokens.create({
        name: "tag-restricted-admin",
        scope: { permission: "admin", spaceIds: "*", tagAllowlist: ["public"] },
      }),
      owner.tokens.create({
        name: "deny-all-admin",
        scope: { permission: "admin", spaceIds: "*", tagAllowlist: [] },
      }),
      owner.tokens.create({
        name: "kind-restricted-admin",
        scope: { permission: "admin", spaceIds: "*", allowedKinds: ["outline"] },
      }),
    ]);

    for (const restricted of restrictedTokens) {
      const sdk = createInkadeClient({ baseUrl, token: restricted.rawToken });
      await expectInkadeError(sdk.auditLogs.list({ limit: 50 }), {
        status: 403,
        code: "FORBIDDEN",
      });
      await expectInkadeError(sdk.auditLogs.listBatches(20), { status: 403, code: "FORBIDDEN" });
      await expectInkadeError(sdk.tokens.list(), { status: 403, code: "FORBIDDEN" });
    }

    // Positive control: an unrestricted admin API token keeps full audit/token visibility.
    const unrestricted = await owner.tokens.create({
      name: "unrestricted-admin",
      scope: { permission: "admin", spaceIds: "*" },
    });
    const unrestrictedSdk = createInkadeClient({ baseUrl, token: unrestricted.rawToken });
    const logs = await unrestrictedSdk.auditLogs.list({ limit: 50 });
    expect(logs.length).toBeGreaterThan(0);
    expect(await unrestrictedSdk.tokens.list()).not.toHaveLength(0);
  });
});

describe("P2-12 server security baseline", () => {
  test("unauthenticated GET /api/v1/bootstrap never discloses ownerUserId or workspace slug/name", async () => {
    const { baseUrl } = await startTestServer();
    const body = await readJson(baseUrl, "/api/v1/bootstrap");

    expect(body.initialized).toBe(true);
    expect(typeof body.authMode).toBe("string");
    expect(body.workspace).not.toBeNull();
    const workspace = body.workspace as Record<string, unknown>;
    expect(workspace).not.toHaveProperty("ownerUserId");
    expect(workspace).not.toHaveProperty("slug");
    expect(workspace).not.toHaveProperty("name");
    expect(typeof workspace.id).toBe("string");
    expect(JSON.stringify(body)).not.toContain("ownerUserId");
  });

  test("remote production appOrigin drops loopback CORS trust while keeping native shells", () => {
    expect(isLoopbackOrigin("http://localhost:3456")).toBe(true);
    expect(isLoopbackOrigin("http://127.0.0.1:8080")).toBe(true);
    expect(isLoopbackOrigin("https://notes.example.com")).toBe(false);

    const remote = buildCorsOriginAllowlist({
      appOrigin: "https://notes.example.com",
      envCorsOrigins: "",
    });
    expect(remote).toContain("https://notes.example.com");
    expect(remote).not.toContain("http://localhost:*");
    expect(isAllowedCorsOrigin("http://localhost:4321", remote)).toBe(false);
    expect(isAllowedCorsOrigin("https://notes.example.com", remote)).toBe(true);
    expect(isAllowedCorsOrigin("tauri://localhost", remote)).toBe(true);

    const loopbackDeployment = buildCorsOriginAllowlist({ appOrigin: "http://localhost:3456" });
    expect(isAllowedCorsOrigin("http://localhost:4321", loopbackDeployment)).toBe(true);

    const explicitOverride = buildCorsOriginAllowlist({
      appOrigin: "https://notes.example.com",
      allowLoopbackOrigins: true,
      envCorsOrigins: "",
    });
    expect(isAllowedCorsOrigin("http://localhost:4321", explicitOverride)).toBe(true);
  });

  test("credential auth paths are classified and brute-force limited per client key", () => {
    expect(isCredentialAuthPath("/api/auth/sign-in/email")).toBe(true);
    expect(isCredentialAuthPath("/api/auth/sign-up/email")).toBe(true);
    expect(isCredentialAuthPath("/api/auth/reset-password")).toBe(true);
    expect(isCredentialAuthPath("/api/auth/get-session")).toBe(false);
    expect(isCredentialAuthPath("/api/v1/auth/embed-ticket")).toBe(false);
    expect(DEFAULT_AUTH_BRUTE_FORCE_MAX_REQUESTS).toBeGreaterThan(0);
    expect(DEFAULT_TOKEN_MUTATION_MAX_REQUESTS).toBeGreaterThan(0);

    const limiter = new SlidingWindowRateLimiter({ maxRequests: 2, windowMs: 60_000 });
    limiter.consume("client-a");
    limiter.consume("client-a");
    expect(() => limiter.consume("client-a")).toThrow();
    expect(() => limiter.consume("client-b")).not.toThrow();
  });

  test("POST /api/auth/sign-in/email returns 429 once the brute-force budget is exhausted", async () => {
    const previousMax = process.env.INKADE_AUTH_BRUTE_FORCE_MAX_REQUESTS;
    const previousDisabled = process.env.INKADE_RATE_LIMIT_DISABLED;
    process.env.INKADE_AUTH_BRUTE_FORCE_MAX_REQUESTS = "2";
    delete process.env.INKADE_RATE_LIMIT_DISABLED;
    try {
      const { baseUrl } = await startTestServer({ localAutoAuth: false });
      const attempt = (): Promise<Response> =>
        fetch(`${baseUrl}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password" }),
        });

      expect((await attempt()).status).not.toBe(429);
      expect((await attempt()).status).not.toBe(429);

      const limited = await attempt();
      expect(limited.status).toBe(429);
      const limitedBody = (await limited.json()) as { readonly error: { readonly code: string } };
      expect(limitedBody.error.code).toBe("RATE_LIMITED");

      // Non-credential auth surfaces stay unaffected by the brute-force budget.
      const session = await fetch(`${baseUrl}/api/auth/get-session`);
      expect(session.status).not.toBe(429);
    } finally {
      if (previousMax === undefined) delete process.env.INKADE_AUTH_BRUTE_FORCE_MAX_REQUESTS;
      else process.env.INKADE_AUTH_BRUTE_FORCE_MAX_REQUESTS = previousMax;
      if (previousDisabled === undefined) delete process.env.INKADE_RATE_LIMIT_DISABLED;
      else process.env.INKADE_RATE_LIMIT_DISABLED = previousDisabled;
    }
  });

  test("POST /api/v1/tokens is rate limited per principal", async () => {
    const previousMax = process.env.INKADE_TOKEN_MUTATION_MAX_REQUESTS;
    const previousDisabled = process.env.INKADE_RATE_LIMIT_DISABLED;
    process.env.INKADE_TOKEN_MUTATION_MAX_REQUESTS = "2";
    delete process.env.INKADE_RATE_LIMIT_DISABLED;
    try {
      const { baseUrl } = await startTestServer();
      const owner = createInkadeClient({ baseUrl });
      const mint = (name: string) =>
        owner.tokens.create({ name, scope: { permission: "read", spaceIds: "*" } });

      await mint("rate-limit-1");
      await mint("rate-limit-2");
      await expectInkadeError(mint("rate-limit-3"), { status: 429, code: "RATE_LIMITED" });
    } finally {
      if (previousMax === undefined) delete process.env.INKADE_TOKEN_MUTATION_MAX_REQUESTS;
      else process.env.INKADE_TOKEN_MUTATION_MAX_REQUESTS = previousMax;
      if (previousDisabled === undefined) delete process.env.INKADE_RATE_LIMIT_DISABLED;
      else process.env.INKADE_RATE_LIMIT_DISABLED = previousDisabled;
    }
  });
});

describe("assertAdminPrincipal surface inventory", () => {
  test("attachment orphan listing falls back to the unrestricted admin gate", async () => {
    const { baseUrl } = await startTestServer();
    const owner = createInkadeClient({ baseUrl });
    await owner.attachments.upload({
      filename: "orphan.png",
      mimeType: "image/png",
      data: TINY_PNG_BYTES,
    });

    const restricted = await owner.tokens.create({
      name: "tag-restricted-admin-attachments",
      scope: { permission: "admin", spaceIds: "*", tagAllowlist: ["public"] },
    });
    const sdk = createInkadeClient({ baseUrl, token: restricted.rawToken });

    // Orphan (documentId-less) attachments are admin-only; a narrowed admin token must see none.
    expect(await sdk.attachments.list({ orphanOnly: true })).toEqual([]);
    await expectInkadeError(sdk.attachments.cleanupOrphans(), {
      status: 403,
      code: "FORBIDDEN",
    });

    // Positive control: the unrestricted owner still sees the orphan attachment.
    expect((await owner.attachments.list({ orphanOnly: true })).length).toBeGreaterThan(0);
  });
});

describe("scope-guard unrestricted-admin semantics", () => {
  test("only an absent tagAllowlist/allowedKinds counts as unrestricted", () => {
    expect(isUnrestrictedAdmin(makeOwnerPrincipal())).toBe(true);
    expect(
      isUnrestrictedAdmin(makeScopedPrincipal({ permission: "admin", spaceIds: "*" })),
    ).toBe(true);

    const narrowedScopes = [
      { permission: "admin" as const, spaceIds: "*" as const, tagAllowlist: [] },
      { permission: "admin" as const, spaceIds: "*" as const, tagAllowlist: ["public"] },
      { permission: "admin" as const, spaceIds: "*" as const, allowedKinds: ["article" as const] },
      { permission: "admin" as const, spaceIds: "*" as const, allowedKinds: [] },
      { permission: "write" as const, spaceIds: "*" as const },
    ];
    for (const scope of narrowedScopes) {
      const principal = makeScopedPrincipal(scope);
      expect(isUnrestrictedAdmin(principal)).toBe(false);
      expect(() => assertAdminPrincipal(principal, [])).toThrow();
    }
  });

  test("buildScopeFilter treats an empty tagAllowlist as an empty (zero-row) scope", () => {
    expect(buildScopeFilter(makeScopedPrincipal({ tagAllowlist: [] }), []).isEmpty).toBe(true);
    expect(
      buildScopeFilter(makeScopedPrincipal({ tagAllowlist: ["classified"] }), []).isEmpty,
    ).toBe(false);
    expect(buildScopeFilter(makeScopedPrincipal({}), []).isEmpty).toBe(false);
    expect(buildScopeFilter(makeScopedPrincipal({ allowedKinds: [] }), []).isEmpty).toBe(true);
  });
});
