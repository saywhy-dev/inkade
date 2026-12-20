/**
 * Multi-tenant scope & server baseline hardening regression suite.
 *
 * Covers the permanent reversal gates for:
 *  - P1-01: empty `tagAllowlist: []` must be a deny-all scope on every document read channel
 *           (REST list/search/comments/outline-search + MCP tools + briefing evidence).
 *  - P2-01: admin tokens narrowed by `tagAllowlist` / `allowedEntityTypes` must never pass the
 *           "unrestricted admin" gate used by audit logs, audit batches, and token inventory.
 *  - P2-12: unauthenticated `GET /api/v1/bootstrap` redaction, remote-origin CORS loopback
 *           exclusion, and online brute-force rate limiting for `/api/auth/*` + `/api/v1/tokens`.
 */
import { describe, expect, test } from "bun:test";
import {
  asSpaceId,
  computeBoundCursorScopeHash,
  computeDocumentListFingerprint,
  encodeBoundCursor,
  intersectTokenScopes,
  type TokenScope,
  type WorkspaceId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  buildCorsOriginAllowlist,
  isAllowedCorsOrigin,
  isLoopbackOrigin,
} from "../auth/origin-policy.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  buildEntityScopePushdown,
  buildScopeFilter,
  isTrustTierAllowedForEntity,
  isUnrestrictedAdmin,
  isWorkspaceOwnerPrincipal,
  listAuthorizedSummaries,
  loadAuthorizedDocument,
  loadAuthorizedProject,
  loadAuthorizedTask,
  scanAuthorizedSummaries,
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
  test("REST list/search/comments/outline-search and MCP tools return zero rows", async () => {
    const { baseUrl } = await startTestServer();
    const owner = createInkadeClient({ baseUrl });
    const article = await owner.documents.create(CLASSIFIED_ARTICLE);
    const outline = await owner.documents.create({
      ...CLASSIFIED_ARTICLE,
      kind: "outline",
      title: "CONFIDENTIAL OUTLINE",
      contentMarkdown: "",
    });
    await owner.documents.create(CLASSIFIED_CLIP);
    await owner.comments.create({
      targetType: "document",
      targetId: article.id,
      anchorKind: "text_quote",
      anchor: { quote: "CONFIDENTIAL COMMENT QUOTE" },
      bodyMarkdown: "CONFIDENTIAL COMMENT NOTE",
      color: "amber",
    });
    await owner.outlineNodes.create({
      documentId: outline.id,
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
      rows(await readJson(baseUrl, "/api/v1/comments?limit=50", denyAll.rawToken), "comments"),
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
    await expectInkadeError(callerSdk.briefings.runJobNow(job.id), {
      status: 403,
      code: "FORBIDDEN",
    });
    expect(captured).toHaveLength(0);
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
    const publicOnly = await owner.tokens.create({
      name: "public-only-briefing",
      scope: { permission: "write", spaceIds: "*", tagAllowlist: ["public"] },
    });
    const job = await owner.briefings.createJob({
      name: "pushdown-regression",
      cronExpr: "0 9 * * *",
      promptTemplate: "Summarize today's clips.",
      tokenRuleId: publicOnly.token.id,
      executionPath: "builtin_rag",
      sources: {
        spaceIds: "*",
        includeClipsLastDays: 30,
        includeRssFeeds: true,
        includeTasks: false,
        contextPackIds: [],
        maxItemsPerSource: 10,
      },
      target: { mode: "daily_section", tags: ["public"] },
    });

    // Simulate a future regression in the SQL pushdown: the tag predicate is dropped and the
    // repository hands back out-of-scope summaries. The evidence post-filter must still block them.
    const documentRepo = instance.kernel.proseTree;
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
        name: "entity-type-restricted-admin",
        scope: { permission: "admin", spaceIds: "*", allowedEntityTypes: ["outline_node"] },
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
    const { baseUrl, instance } = await startTestServer();
    const owner = createInkadeClient({ baseUrl });
    await instance.kernel.blob.createAttachment("ws_default" as never, {
      mimeType: "image/png",
      byteSize: TINY_PNG_BYTES.byteLength,
      sha256: "0".repeat(64),
      storageKey: "ws_default/att_orphan_gate",
      filename: "orphan.png",
    });

    const restricted = await owner.tokens.create({
      name: "tag-restricted-admin-attachments",
      scope: { permission: "admin", spaceIds: "*", tagAllowlist: ["public"] },
    });
    const sdk = createInkadeClient({ baseUrl, token: restricted.rawToken });

    // Orphan (documentId-less) listing and cleanup share the same unrestricted admin gate.
    await expectInkadeError(sdk.attachments.list({ orphanOnly: true }), {
      status: 403,
      code: "FORBIDDEN",
    });
    await expectInkadeError(sdk.attachments.cleanupOrphans(), {
      status: 403,
      code: "FORBIDDEN",
    });

    // Positive control: the unrestricted owner still sees the orphan attachment.
    expect((await owner.attachments.list({ orphanOnly: true })).length).toBeGreaterThan(0);
  });
});

describe("scope-guard unrestricted-admin semantics", () => {
  test("only an absent tagAllowlist/allowedEntityTypes counts as unrestricted", () => {
    expect(isUnrestrictedAdmin(makeOwnerPrincipal())).toBe(true);
    expect(
      isUnrestrictedAdmin(makeScopedPrincipal({ permission: "admin", spaceIds: "*" })),
    ).toBe(true);

    const narrowedScopes = [
      { permission: "admin" as const, spaceIds: "*" as const, tagAllowlist: [] },
      { permission: "admin" as const, spaceIds: "*" as const, tagAllowlist: ["public"] },
      {
        permission: "admin" as const,
        spaceIds: "*" as const,
        allowedEntityTypes: ["document" as const],
      },
      { permission: "admin" as const, spaceIds: "*" as const, allowedEntityTypes: [] },
      { permission: "write" as const, spaceIds: "*" as const },
    ];
    for (const scope of narrowedScopes) {
      const principal = makeScopedPrincipal(scope);
      expect(isUnrestrictedAdmin(principal)).toBe(false);
      expect(() => assertAdminPrincipal(principal, [])).toThrow();
    }
  });

  test("buildScopeFilter treats an empty tagAllowlist or allowedEntityTypes as an empty (zero-row) scope", () => {
    expect(buildScopeFilter(makeScopedPrincipal({ tagAllowlist: [] }), []).isEmpty).toBe(true);
    expect(
      buildScopeFilter(makeScopedPrincipal({ tagAllowlist: ["classified"] }), []).isEmpty,
    ).toBe(false);
    expect(buildScopeFilter(makeScopedPrincipal({}), []).isEmpty).toBe(false);
    expect(buildScopeFilter(makeScopedPrincipal({ allowedEntityTypes: [] }), []).isEmpty).toBe(
      true,
    );
  });

  test("isWorkspaceOwnerPrincipal, assertNonEmptyWritePrincipal, buildEntityScopePushdown & authorized summary pagination fail closed on boundaries", async () => {
    expect(isWorkspaceOwnerPrincipal(makeOwnerPrincipal())).toBe(true);
    expect(isWorkspaceOwnerPrincipal(makeOwnerPrincipal({ workspaceRole: "editor" }))).toBe(false);
    expect(
      isWorkspaceOwnerPrincipal(makeScopedPrincipal({ permission: "admin", spaceIds: "*" })),
    ).toBe(false);

    expect(() =>
      assertNonEmptyWritePrincipal(
        makeScopedPrincipal({ permission: "write", spaceIds: "*" }),
        "write",
      ),
    ).not.toThrow();
    expect(() =>
      assertNonEmptyWritePrincipal(
        makeScopedPrincipal({ permission: "write", spaceIds: [] }),
        "write",
      ),
    ).toThrow();
    expect(() =>
      assertNonEmptyWritePrincipal(
        makeScopedPrincipal({ permission: "write", spaceIds: "*", allowedEntityTypes: [] }),
        "write",
      ),
    ).toThrow();

    const taskOnlyPrincipal = makeScopedPrincipal({
      permission: "read",
      spaceIds: "*",
      allowedEntityTypes: ["task"],
    });
    const docPushdown = buildEntityScopePushdown(taskOnlyPrincipal, [], "document");
    expect(docPushdown.isEmpty).toBe(true);
    expect(docPushdown.filter.allowedEntityTypes).toEqual(["task"]);
    expect(buildEntityScopePushdown(taskOnlyPrincipal, [], "task").isEmpty).toBe(false);
    expect(buildEntityScopePushdown(makeOwnerPrincipal(), [], "task").filter.allowedEntityTypes).toBeUndefined();

    // Non-trust-tier entities (e.g. project) remain allowed even when allowedTrustTiers narrows docs/tasks
    const ownerTierScope: TokenScope = {
      permission: "read",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: false,
      allowedTrustTiers: ["owner_authored"],
    };
    expect(isTrustTierAllowedForEntity(ownerTierScope, "project", "external_clip")).toBe(true);
    expect(isTrustTierAllowedForEntity(ownerTierScope, "document", "external_clip")).toBe(false);

    const { instance } = await startTestServer({ prefix: "inkade-scope-guard-summaries-" });
    const owner = makeOwnerPrincipal();
    const freshSpace = await instance.services.space.createSpace(owner, {
      name: "SG Isolated Space",
    });
    const doc1 = await instance.services.document.createDocument(owner, {
      spaceId: freshSpace.id,
      kind: "article",
      title: "SG Page 1",
      contentMarkdown: "body 1",
    });
    const doc2 = await instance.services.document.createDocument(owner, {
      spaceId: freshSpace.id,
      kind: "article",
      title: "SG Page 2",
      contentMarkdown: "body 2",
    });
    const doc3 = await instance.services.document.createDocument(owner, {
      spaceId: freshSpace.id,
      kind: "article",
      title: "SG Trashed",
      contentMarkdown: "body 3",
    });
    await instance.services.document.trashDocument(owner, doc3.id);

    const scopedResearch = makeScopedPrincipal({
      permission: "read",
      spaceIds: [freshSpace.id],
    });
    const deps = {
      proseTree: instance.kernel.proseTree,
      getCachedWorkspaceSpaces: (workspaceId: WorkspaceId) =>
        instance.kernel.getCachedWorkspaceSpaces(workspaceId),
    };

    // Explicit spaceId outside scope returns empty; inside scope returns non-trashed docs with limit/offset
    const deniedSpace = await listAuthorizedSummaries(deps, scopedResearch, {
      spaceId: DEFAULT_SPACE_IDS.projects,
    });
    expect(deniedSpace.documents).toHaveLength(0);

    const allowedPage = await listAuthorizedSummaries(deps, scopedResearch, {
      spaceId: freshSpace.id,
      limit: 1,
    });
    expect(allowedPage.documents).toHaveLength(1);
    const firstDoc = allowedPage.documents[0]!;
    const cursorSort = [
      { field: "pinned", dir: "desc" as const },
      { field: "updated_at", dir: "desc" as const },
      { field: "id", dir: "asc" as const },
    ];
    const page1Cursor = encodeBoundCursor({
      domain: "documents",
      fingerprint: computeDocumentListFingerprint({
        scopeHash: computeBoundCursorScopeHash({
          workspaceId: owner.workspaceId,
          spaceIds: [freshSpace.id],
          includeSystem: false,
        }),
        includeTrashed: false,
        sort: cursorSort,
      }),
      sort: cursorSort,
      key: [firstDoc.pinned ? 1 : 0, firstDoc.updatedAt, firstDoc.id],
    });
    const secondPage = await listAuthorizedSummaries(deps, scopedResearch, {
      spaceId: freshSpace.id,
      limit: 2,
      cursor: page1Cursor,
    });
    expect(secondPage.documents).toHaveLength(1);
    expect(secondPage.documents[0]?.id).not.toBe(allowedPage.documents[0]?.id);
    expect([doc1.id, doc2.id]).toContain(allowedPage.documents[0]!.id);
    expect([doc1.id, doc2.id]).toContain(secondPage.documents[0]!.id);

    // Zero limit short-circuits cleanly; scan detects truncation across exact batch boundary
    const zeroPage = await listAuthorizedSummaries(deps, owner, { limit: 0 });
    expect(zeroPage.documents).toHaveLength(0);
    const scanned = await scanAuthorizedSummaries(deps, scopedResearch, {
      spaceId: freshSpace.id,
      batchSize: 1,
      maxDocuments: 1,
    });
    expect(scanned.documents).toHaveLength(1);
    expect(scanned.truncated).toBe(true);

    // Explicitly passing includeTrashed: false hides trashed doc while includeTrashed: true includes it
    const activeOnly = await listAuthorizedSummaries(deps, scopedResearch, {
      spaceId: freshSpace.id,
      includeTrashed: false,
    });
    expect(activeOnly.documents.some((d) => d.id === doc3.id)).toBe(false);
    const withTrashed = await listAuthorizedSummaries(deps, scopedResearch, {
      spaceId: freshSpace.id,
      includeTrashed: true,
    });
    expect(withTrashed.documents.some((d) => d.id === doc3.id)).toBe(true);

    // Empty tagAllowlist forces scopeFilter.isEmpty even when spaceId matches
    const emptyTagScope = makeScopedPrincipal({
      permission: "read",
      spaceIds: [freshSpace.id],
      tagAllowlist: [],
    });
    const emptyTagList = await listAuthorizedSummaries(deps, emptyTagScope, {
      spaceId: freshSpace.id,
    });
    expect(emptyTagList.documents).toHaveLength(0);

    // loadAuthorizedDocument excludeSystemInternal, loadAuthorizedTask allowTrashed, and loadAuthorizedProject tag gating
    const sysDoc = await instance.kernel.proseTree.createDocument(
      owner.workspaceId,
      {
        spaceId: freshSpace.id,
        kind: "article",
        title: "System Internal",
        contentMarkdown: "internal",
      },
      { actorType: "system", visibility: "system_hidden" },
    );
    await expectInkadeError(
      loadAuthorizedDocument(deps, owner, sysDoc.id, "read", { excludeSystemInternal: true }),
      { code: "NOT_FOUND" },
    );
    const loadedSys = await loadAuthorizedDocument(deps, owner, sysDoc.id, "read");
    expect(loadedSys.doc.id).toBe(sysDoc.id);

    const task = await instance.services.task.createTask(owner, {
      spaceId: freshSpace.id,
      title: "SG Task",
    });
    await instance.services.task.deleteTask(owner, task.id);
    const taskDeps = {
      work: instance.kernel.work,
      getCachedWorkspaceSpaces: (workspaceId: WorkspaceId) =>
        instance.kernel.getCachedWorkspaceSpaces(workspaceId),
    };
    await expectInkadeError(loadAuthorizedTask(taskDeps, owner, task.id, "read"), {
      code: "NOT_FOUND",
    });
    const trashedTask = await loadAuthorizedTask(taskDeps, owner, task.id, "read", {
      allowTrashed: true,
    });
    expect(trashedTask.task.id).toBe(task.id);

    const project = await instance.services.project.createProject(owner, {
      spaceId: freshSpace.id,
      name: "SG Tagged Project",
    });
    await instance.kernel.object.attachTag(
      owner.workspaceId,
      freshSpace.id,
      { entityType: "project", entityId: project.id },
      "allowed-proj",
    );
    const projDeps = {
      work: instance.kernel.work,
      object: instance.kernel.object,
      getCachedWorkspaceSpaces: (workspaceId: WorkspaceId) =>
        instance.kernel.getCachedWorkspaceSpaces(workspaceId),
    };
    const taggedReader = makeScopedPrincipal({
      permission: "read",
      spaceIds: [freshSpace.id],
      tagAllowlist: ["allowed-proj"],
    });
    const wrongTagReader = makeScopedPrincipal({
      permission: "read",
      spaceIds: [freshSpace.id],
      tagAllowlist: ["other-tag"],
    });
    expect((await loadAuthorizedProject(projDeps, taggedReader, project.id, "read")).project.id).toBe(
      project.id,
    );
    await expectInkadeError(
      loadAuthorizedProject(projDeps, wrongTagReader, project.id, "read"),
      { code: "NOT_FOUND" },
    );
  });
});
