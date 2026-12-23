import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asUserId,
  asWorkspaceId,
  asWorkspaceInvitationId,
  SYNC_WIRE_PROTOCOL_VERSION,
  type Workspace,
  type WorkspaceInvitation,
  type WorkspaceInvitationPreview,
  type WorkspaceMember,
  type WorkspaceMembershipSummary,
  type UserSessionSummary,
} from "@inkade/core";
import { GET_SESSION_BOOT_ENDPOINT, defineEndpointDescriptor } from "@inkade/core/contracts";
import { createInkadeClient, type FetchLike, type SessionBootResponse } from "../client.ts";
import { inkadeQueryKeys } from "../query-keys.ts";
import { InkadeApiError, isInkadeApiError } from "../errors.ts";
import { parseAuthEmailSessionResponse } from "./bootstrap.ts";
import { buildQuery, InkadeHttpTransport } from "../http-transport.ts";
import { subscribeInkadeEvents } from "../sse.ts";
import { apiErrorResponse, FIXED_TEST_ISO, jsonResponse, waitForCondition } from "../test-helpers/index.ts";

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly credentials: RequestCredentials | undefined;
  readonly keepalive: boolean | undefined;
  readonly body: unknown;
}

function createRecordingFetch(
  handler: (req: RecordedRequest) => Response | Promise<Response>,
): { readonly fetch: FetchLike; readonly requests: RecordedRequest[] } {
  const requests: RecordedRequest[] = [];
  const fetchFn: FetchLike = (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    let body: unknown = undefined;
    if (typeof init?.body === "string" && init.body.length > 0) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const rec: RecordedRequest = {
      url,
      method,
      headers,
      credentials: init?.credentials,
      keepalive: init?.keepalive,
      body,
    };
    requests.push(rec);
    return Promise.resolve(handler(rec));
  };
  return { fetch: fetchFn, requests };
}

const taskContractDescriptor = defineEndpointDescriptor<
  "PATCH",
  "/api/v1/tasks/:taskId",
  { readonly taskId: string },
  { readonly tags?: readonly string[] | undefined; readonly includeCompleted?: boolean | undefined },
  { readonly title: string; readonly completed?: boolean | undefined },
  { readonly task: { readonly id: string; readonly title: string } },
  readonly [200]
>({
  method: "PATCH",
  path: "/api/v1/tasks/:taskId",
  statuses: [200] as const,
});

describe("multi-tenant X-Inkade-Workspace header & SaaS resource clients", () => {
  test("buildQuery serializes arrays and omits undefined/null and empty arrays", () => {
    const tags: readonly string[] = ["work", "urgent"];
    expect(buildQuery({ q: undefined, tags: [], skipped: null, offset: 0 })).toBe(
      "?offset=0",
    );
    expect(buildQuery({ tags, single: ["x"], zero: 0, flag: false, missing: undefined })).toBe(
      "?tags=work%2Curgent&single=x&zero=0&flag=false",
    );
    expect(buildQuery({ tags, empty: [] }, { arrayFormat: "repeat" })).toBe(
      "?tags=work&tags=urgent",
    );
  });

  test("requestContract interpolates encoded path params, serializes query/body, and returns wire envelope", async () => {
    const rec = createRecordingFetch(() => jsonResponse({ task: { id: "tsk_1", title: "Updated" } }));
    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      token: "tok_contract",
      fetch: rec.fetch,
    });

    const result = await transport.requestContract(taskContractDescriptor, {
      params: { taskId: "tsk/1" },
      query: { tags: ["work", "urgent"], includeCompleted: true },
      body: { title: "Updated", completed: false },
    });

    expect(result).toEqual({ task: { id: "tsk_1", title: "Updated" } });
    expect(rec.requests[0]?.method).toBe("PATCH");
    expect(rec.requests[0]?.url).toBe(
      "http://127.0.0.1:4311/api/v1/tasks/tsk%2F1?tags=work%2Curgent&includeCompleted=true",
    );
    expect(rec.requests[0]?.headers.authorization).toBe("Bearer tok_contract");
    expect(rec.requests[0]?.body).toEqual({ title: "Updated", completed: false });
  });

  test("requestContract rejects with InkadeApiError on non-OK responses", async () => {
    const rec = createRecordingFetch(() =>
      apiErrorResponse(404, "TASK_NOT_FOUND", "Task missing", { taskId: "tsk_missing" }),
    );
    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      fetch: rec.fetch,
    });

    let caught: unknown;
    try {
      await transport.requestContract(taskContractDescriptor, {
        params: { taskId: "tsk_missing" },
        body: { title: "Nope" },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(InkadeApiError);
    expect(isInkadeApiError(caught)).toBe(true);
    expect((caught as InkadeApiError).status).toBe(404);
    expect((caught as InkadeApiError).code).toBe("TASK_NOT_FOUND");
    expect((caught as InkadeApiError).message).toBe("Task missing");
    expect((caught as InkadeApiError).details).toEqual({ taskId: "tsk_missing" });
  });

  test("injects X-Inkade-Workspace when configured, exposes it in connection config, and respects overrides", async () => {
    const rec = createRecordingFetch(() => jsonResponse({ ok: true }));
    const wsId = asWorkspaceId("ws_acme");
    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311/",
      token: "tok_tenant",
      workspaceId: `  ${wsId}  `,
      fetch: rec.fetch,
    });

    expect(transport.getConnectionConfig().workspaceId).toBe(wsId);

    await transport.requestJson("/api/v1/documents");
    await transport.requestJson("/api/v1/documents", {
      headers: { "X-Inkade-Workspace": "ws_override" },
    });

    expect(rec.requests[0]?.headers["x-inkade-workspace"]).toBe(wsId);
    expect(rec.requests[0]?.headers.authorization).toBe("Bearer tok_tenant");
    expect(rec.requests[1]?.headers["x-inkade-workspace"]).toBe("ws_override");

    const blankTransport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      workspaceId: "   ",
      fetch: rec.fetch,
    });
    expect(blankTransport.getConnectionConfig().workspaceId).toBeUndefined();
    await blankTransport.requestJson("/api/v1/health");
    expect(rec.requests[2]?.headers["x-inkade-workspace"]).toBeUndefined();
  });

  test("subscribeInkadeEvents forwards X-Inkade-Workspace header", async () => {
    let seenWsHeader: string | null = null;
    const sseFetch: FetchLike = (_input, init) => {
      seenWsHeader = new Headers(init?.headers).get("x-inkade-workspace");
      return Promise.resolve(apiErrorResponse(403, "FORBIDDEN", "stop"));
    };
    const sub = subscribeInkadeEvents(
      {
        baseUrl: "http://127.0.0.1:4311",
        workspaceId: asWorkspaceId("ws_sse_1"),
        fetch: sseFetch,
      },
      { onEvent: () => undefined },
    );

    await waitForCondition(() => seenWsHeader !== null, { label: "SSE header observed" });
    sub.unsubscribe();
    expect(seenWsHeader as string | null).toBe("ws_sse_1");
  });

  test("workspaces, invitations, and account resources hit exact SaaS endpoints and payloads", async () => {
    const wsId = asWorkspaceId("ws_team_1");
    const userId = asUserId("usr_bob");
    const invId = asWorkspaceInvitationId("winv_1");

    const wsSummary: WorkspaceMembershipSummary = {
      workspaceId: wsId,
      slug: "team-one",
      name: "Team One",
      role: "owner",
      ownerUserId: asUserId("usr_owner"),
      memberCount: 2,
      createdAt: FIXED_TEST_ISO,
    };
    const wsRecord: Workspace = {
      id: wsId,
      slug: "team-one",
      name: "Team Renamed",
      ownerUserId: asUserId("usr_owner"),
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const member: WorkspaceMember = {
      workspaceId: wsId,
      userId,
      email: "bob@example.com",
      name: "Bob",
      role: "editor",
      joinedAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
    };
    const invitation: WorkspaceInvitation = {
      id: invId,
      workspaceId: wsId,
      email: "carol@example.com",
      role: "editor",
      tokenPrefix: "winv_abc",
      invitedByUserId: asUserId("usr_owner"),
      expiresAt: FIXED_TEST_ISO,
      acceptedAt: null,
      acceptedByUserId: null,
      revokedAt: null,
      createdAt: FIXED_TEST_ISO,
    };
    const preview: WorkspaceInvitationPreview = {
      workspaceId: wsId,
      workspaceName: "Team One",
      workspaceSlug: "team-one",
      role: "editor",
      email: "carol@example.com",
      expiresAt: FIXED_TEST_ISO,
      status: "pending",
    };
    const session: UserSessionSummary = {
      id: "sess_1",
      ipAddress: "127.0.0.1",
      userAgent: "InkadeTest",
      createdAt: FIXED_TEST_ISO,
      updatedAt: FIXED_TEST_ISO,
      expiresAt: FIXED_TEST_ISO,
      isCurrent: true,
    };

    const rec = createRecordingFetch((req) => {
      const path = new URL(req.url).pathname;
      if (req.method === "GET" && path === "/api/v1/workspaces") {
        return jsonResponse({ workspaces: [wsSummary] });
      }
      if (req.method === "POST" && path === "/api/v1/workspaces") {
        return jsonResponse({ workspace: wsSummary });
      }
      if (req.method === "PATCH" && path === `/api/v1/workspaces/${wsId}`) {
        return jsonResponse({ workspace: wsRecord });
      }
      if (req.method === "DELETE" && path === `/api/v1/workspaces/${wsId}`) {
        return jsonResponse({ deleted: true, workspaceId: wsId });
      }
      if (req.method === "GET" && path === `/api/v1/workspaces/${wsId}/members`) {
        return jsonResponse({ members: [member] });
      }
      if (req.method === "PATCH" && path === `/api/v1/workspaces/${wsId}/members/${userId}`) {
        return jsonResponse({ member: { ...member, role: "admin" } });
      }
      if (req.method === "DELETE" && path === `/api/v1/workspaces/${wsId}/members/${userId}`) {
        return jsonResponse({ removed: true, userId });
      }
      if (req.method === "GET" && path === `/api/v1/workspaces/${wsId}/invitations`) {
        return jsonResponse({ invitations: [invitation] });
      }
      if (req.method === "POST" && path === `/api/v1/workspaces/${wsId}/invitations`) {
        return jsonResponse({ invitation, inviteToken: "raw_invite_tok" });
      }
      if (req.method === "DELETE" && path === `/api/v1/workspaces/${wsId}/invitations/${invId}`) {
        return jsonResponse({ revoked: true, invitationId: invId });
      }
      if (req.method === "GET" && path === "/api/v1/invitations/tok%2F123") {
        return jsonResponse({ invitation: preview });
      }
      if (req.method === "POST" && path === "/api/v1/invitations/tok%2F123/accept") {
        return jsonResponse({ workspace: wsSummary });
      }
      if (req.method === "GET" && path === "/api/v1/account/sessions") {
        return jsonResponse({ sessions: [session] });
      }
      if (req.method === "DELETE" && path === "/api/v1/account/sessions/sess_1") {
        return jsonResponse({ revoked: true, sessionId: "sess_1" });
      }
      if (req.method === "POST" && path === "/api/v1/account/change-password") {
        return jsonResponse({ changed: true });
      }
      return apiErrorResponse(404, "NOT_FOUND", `Unexpected ${req.method} ${path}`);
    });

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      workspaceId: wsId,
      fetch: rec.fetch,
    });

    expect((await client.workspaces.list()).workspaces).toEqual([wsSummary]);
    expect((await client.workspaces.create({ name: "Team One", slug: "team-one" })).workspace).toEqual(
      wsSummary,
    );
    expect((await client.workspaces.update(wsId, { name: "Team Renamed" })).workspace.name).toBe(
      "Team Renamed",
    );
    expect(await client.workspaces.delete(wsId)).toEqual({ deleted: true, workspaceId: wsId });
    expect((await client.workspaces.listMembers(wsId)).members).toEqual([member]);
    expect((await client.workspaces.updateMemberRole(wsId, userId, "admin")).member.role).toBe(
      "admin",
    );
    expect(await client.workspaces.removeMember(wsId, userId)).toEqual({ removed: true, userId });
    expect((await client.workspaces.listInvitations(wsId)).invitations).toEqual([invitation]);
    const createdInv = await client.workspaces.createInvitation(wsId, {
      email: "carol@example.com",
      role: "editor",
      expiresInHours: 72,
    });
    expect(createdInv).toEqual({ invitation, inviteToken: "raw_invite_tok" });
    expect(await client.workspaces.revokeInvitation(wsId, invId)).toEqual({
      revoked: true,
      invitationId: invId,
    });

    expect((await client.invitations.preview("tok/123")).invitation).toEqual(preview);
    expect((await client.invitations.accept("tok/123")).workspace).toEqual(wsSummary);

    expect((await client.account.listSessions()).sessions).toEqual([session]);
    expect(await client.account.revokeSession("sess_1")).toEqual({
      revoked: true,
      sessionId: "sess_1",
    });
    expect(
      await client.account.changePassword({
        currentPassword: "old-password",
        newPassword: "new-password-123",
        revokeOtherSessions: true,
      }),
    ).toEqual({ changed: true });

    const rolePatch = rec.requests.find(
      (r) => r.method === "PATCH" && r.url.includes(`/members/${userId}`),
    );
    expect(rolePatch?.body).toEqual({ role: "admin" });
    expect(rec.requests.every((r) => r.headers["x-inkade-workspace"] === wsId)).toBe(true);
  });

  test("connect.downloadPluginsArchive returns Uint8Array, outlineNodes.batch forwards keepalive, and auth Better Auth methods use credentials include", async () => {
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    const docId = asDocumentId("doc_ka_1");

    const rec = createRecordingFetch((req) => {
      const path = new URL(req.url).pathname;
      if (path === "/api/v1/connect/plugins/archive") {
        return new Response(zipBytes, {
          status: 200,
          headers: { "content-type": "application/zip" },
        });
      }
      if (path === "/api/v1/outline-nodes/batch") {
        return jsonResponse({
          documentId: docId,
          tempIdMap: {},
          created: [],
          updated: [],
          moved: [],
          deletedIds: [],
          nodes: [],
        });
      }
      if (path === "/api/auth/sign-in/email") {
        return jsonResponse({ token: "ses_tok", user: { id: "usr_1", email: "a@b.c", name: "Alice" } });
      }
      if (path === "/api/auth/sign-up/email") {
        return apiErrorResponse(422, "EMAIL_TAKEN", "Email already registered");
      }
      if (path === "/api/auth/sign-out") {
        return new Response("", { status: 200 });
      }
      return apiErrorResponse(404, "NOT_FOUND");
    });

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      token: "tok_sidecar",
      fetch: rec.fetch,
    });

    const archive = await client.connect.downloadPluginsArchive();
    expect(archive).toBeInstanceOf(Uint8Array);
    expect([...archive]).toEqual([...zipBytes]);

    await client.outlineNodes.batch({ documentId: docId, operations: [] }, { keepalive: true });
    const batchReq = rec.requests.find((r) => r.url.endsWith("/api/v1/outline-nodes/batch"));
    expect(batchReq?.keepalive).toBe(true);

    const signedIn = await client.auth.signInEmail({ email: "a@b.c", password: "secret" });
    expect(signedIn.user?.email).toBe("a@b.c");
    const signInReq = rec.requests.find((r) => r.url.endsWith("/api/auth/sign-in/email"));
    expect(signInReq?.credentials).toBe("include");
    expect(signInReq?.body).toEqual({ email: "a@b.c", password: "secret" });

    let signUpErr: unknown;
    try {
      await client.auth.signUpEmail({ email: "a@b.c", password: "secret", name: "Alice" });
    } catch (err) {
      signUpErr = err;
    }
    expect(isInkadeApiError(signUpErr)).toBe(true);
    expect((signUpErr as { status: number }).status).toBe(422);

    await client.auth.signOut();
    const signOutReq = rec.requests.find((r) => r.url.endsWith("/api/auth/sign-out"));
    expect(signOutReq?.method).toBe("POST");
    expect(signOutReq?.credentials).toBe("include");
  });

  test("client.bootstrap.sessionBoot() requests GET /api/v1/session/boot with workspace header and preserves discriminated response", async () => {
    let phase: "authenticated" | "token_revoked" = "authenticated";
    const authPayload: SessionBootResponse = {
      bootstrap: {
        initialized: true,
        hasUsers: true,
        authMode: "better-auth",
        allowSignup: false,
        workspace: null,
        serverInstanceId: "srv_sdk_boot_1",
      },
      authenticated: true,
      authStatus: "authenticated",
      whoami: {
        workspaceId: asWorkspaceId("ws_acme"),
        principalKind: "user",
        tokenId: null,
        tokenName: "Owner Session",
        userId: asUserId("usr_1"),
        scope: {
          permission: "write",
          spaceIds: "*",
          includeDescendants: true,
          denyHardDelete: false,
        },
        visibleSpaces: [],
        effectiveSummary: {
          permission: "write",
          allowedSpaceIds: "*",
          includeDescendants: true,
          tagAllowlist: null,
          allowedEntityTypes: null,
          allowedTrustTiers: null,
          denyHardDelete: false,
        },
        serverInstanceId: "srv_sdk_boot_1",
      },
      spaces: [],
      workspaceSummary: {
        spaces: [],
        pinnedDocuments: [],
        inboxCount: 0,
        openTaskCount: 0,
        attentionThreadsCount: 0,
        runningThreadsCount: 0,
        failedThreadsCount: 0,
        waitingThreadsCount: 0,
        unreadDigestDocsCount: 0,
        failedBriefingsCount: 0,
        tags: [],
        dailyActivity: [],
      },
    };
    const revokedPayload: SessionBootResponse = {
      bootstrap: authPayload.bootstrap,
      authenticated: false,
      authStatus: "token_revoked",
    };

    const rec = createRecordingFetch((req) => {
      expect(new URL(req.url).pathname).toBe("/api/v1/session/boot");
      expect(req.method).toBe("GET");
      return jsonResponse(phase === "authenticated" ? authPayload : revokedPayload);
    });
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      token: "tok_tenant",
      workspaceId: asWorkspaceId("ws_acme"),
      fetch: rec.fetch,
    });

    const okRes = await client.bootstrap.sessionBoot();
    expect(okRes.authenticated).toBe(true);
    expect(okRes.authStatus).toBe("authenticated");
    if (okRes.authenticated) {
      expect(okRes.bootstrap.serverInstanceId).toBe("srv_sdk_boot_1");
      expect(okRes.whoami.serverInstanceId).toBe("srv_sdk_boot_1");
    }
    expect(rec.requests[0]?.headers["x-inkade-workspace"]).toBe("ws_acme");
    expect(inkadeQueryKeys.sessionBoot()).toEqual(["inkade", "session-boot"]);

    phase = "token_revoked";
    const revokedRes = await client.bootstrap.sessionBoot();
    expect(revokedRes.authenticated).toBe(false);
    expect(revokedRes.authStatus).toBe("token_revoked");

    const transport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4311",
      token: "tok_tenant",
      workspaceId: asWorkspaceId("ws_acme"),
      fetch: rec.fetch,
    });
    phase = "authenticated";
    const directAuth = await transport.requestContract(GET_SESSION_BOOT_ENDPOINT, {});
    expect(directAuth.authenticated).toBe(true);
    expect(directAuth.authStatus).toBe("authenticated");
    phase = "token_revoked";
    const directRevoked = await transport.requestContract(GET_SESSION_BOOT_ENDPOINT, {});
    expect(directRevoked.authenticated).toBe(false);
    expect(directRevoked.authStatus).toBe("token_revoked");
  });

  test("client.search.query serializes allowedTrustTiers CSV and fails closed on empty array; client.sync accepts defaults & manual checksums", async () => {
    const rec = createRecordingFetch((req) => {
      const path = new URL(req.url).pathname;
      if (path === "/api/v1/search") {
        return jsonResponse({
          hits: [],
          nextCursor: null,
          hasMore: false,
          trustTier: "owner_authored",
        });
      }
      if (path === "/api/v1/sync/pull") {
        return jsonResponse({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: "m",
          workspaceSchemaVersion: 1,
          serverInstanceId: "srv_1",
          syncEpoch: "ep_1",
          serverCurrentSeq: 0,
          scopeHash: "s",
          entries: [],
          hasMore: false,
          nextCursor: null,
          appliedSeq: 0,
        });
      }
      if (path === "/api/v1/sync/checksums") {
        return jsonResponse({ syncEpoch: "ep_1", serverCurrentSeq: 0, stale: false, buckets: [] });
      }
      return jsonResponse({});
    });
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4311",
      fetch: rec.fetch,
    });

    const searchRes = await client.search.query({
      q: "nebula",
      allowedTrustTiers: ["owner_authored", "agent_authored"],
    });
    expect(searchRes).toEqual({
      hits: [],
      nextCursor: null,
      hasMore: false,
      trustTier: "owner_authored",
    });
    expect(rec.requests[0]?.url).toBe(
      "http://127.0.0.1:4311/api/v1/search?q=nebula&allowedTrustTiers=owner_authored%2Cagent_authored",
    );

    const emptyRes = await client.search.query({
      q: "nebula",
      allowedTrustTiers: [],
    });
    expect(emptyRes).toEqual({
      hits: [],
      nextCursor: null,
      hasMore: false,
      trustTier: "owner_authored",
    });
    expect(rec.requests).toHaveLength(1);

    await client.sync.pull({ clientId: "cli_default_pull" });
    expect(rec.requests[1]?.url).toBe("http://127.0.0.1:4311/api/v1/sync/pull");
    expect(rec.requests[1]?.body).toEqual({ clientId: "cli_default_pull" });

    await client.sync.checksums({
      clientId: "cli_chk",
      clientSyncSeq: 0,
      syncEpoch: "ep_1",
      manual: true,
    });
    expect(rec.requests[2]?.url).toBe("http://127.0.0.1:4311/api/v1/sync/checksums");
    expect(rec.requests[2]?.body).toEqual({
      clientId: "cli_chk",
      clientSyncSeq: 0,
      syncEpoch: "ep_1",
      manual: true,
    });
  });

  test("parseAuthEmailSessionResponse rejects non-string/null tokens and malformed user objects", () => {
    expect(parseAuthEmailSessionResponse("")).toEqual({});
    expect(parseAuthEmailSessionResponse(JSON.stringify({ token: null }))).toEqual({ token: null });
    expect(parseAuthEmailSessionResponse(JSON.stringify({ token: "ok" }))).toEqual({ token: "ok" });

    for (const invalidPayload of [
      { token: 123 },
      { user: null },
      { user: { id: 1, email: "a@b.c", name: "Alice" } },
      { user: { id: "u1", email: 2, name: "Alice" } },
      { user: { id: "u1", email: "a@b.c", name: 3 } },
    ]) {
      let caught: unknown;
      try {
        parseAuthEmailSessionResponse(JSON.stringify(invalidPayload));
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(InkadeApiError);
      expect((caught as InkadeApiError).status).toBe(502);
    }
  });
});
