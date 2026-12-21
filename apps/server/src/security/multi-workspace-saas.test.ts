import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SYNC_WIRE_PROTOCOL_VERSION,
  type WorkspaceInvitation,
  type WorkspaceInvitationPreview,
  type WorkspaceMember,
  type WorkspaceMembershipSummary,
} from "@inkade/core";
import {
  cleanupAllTestServers,
  connectMcpClient,
  callMcpToolJson,
  createCookieFetch,
  startTestServer,
  TINY_PNG_BYTES,
} from "../test/harness.ts";

interface AuthClient {
  readonly email: string;
  readonly name: string;
  readonly cookies: Map<string, string>;
  readonly fetch: typeof fetch;
  cookieHeader(): string;
}

const tempDirs: string[] = [];

afterEach(async () => {
  await cleanupAllTestServers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function signUpUser(
  baseUrl: string,
  input: { readonly name: string; readonly email: string; readonly password: string },
): Promise<AuthClient> {
  const cookies = new Map<string, string>();
  const cookieFetch = createCookieFetch(cookies);
  const res = await cookieFetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  expect(res.status).toBe(200);
  return {
    email: input.email,
    name: input.name,
    cookies,
    fetch: cookieFetch,
    cookieHeader: () => [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; "),
  };
}

async function signInUser(
  baseUrl: string,
  input: { readonly email: string; readonly password: string },
): Promise<{ readonly status: number; readonly client: AuthClient }> {
  const cookies = new Map<string, string>();
  const cookieFetch = createCookieFetch(cookies);
  const res = await cookieFetch(`${baseUrl}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  return {
    status: res.status,
    client: {
      email: input.email,
      name: "",
      cookies,
      fetch: cookieFetch,
      cookieHeader: () => [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; "),
    },
  };
}

function makeTempWebDist(): string {
  const webDir = mkdtempSync(join(tmpdir(), "inkade-saas-spa-"));
  tempDirs.push(webDir);
  writeFileSync(
    join(webDir, "index.html"),
    '<!doctype html><html><head><meta charset="utf-8" /><title>Inkade Default</title></head><body><div id="root"></div></body></html>',
    "utf8",
  );
  return webDir;
}

describe("Multi-Workspace SaaS isolation, RBAC, invitations, account security & SSR headers", () => {
  test("enforces fail-closed cross-tenant isolation across REST, Sync, Attachments, Search, SSE & MCP", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-saas-isolation-",
      localAutoAuth: false,
      allowSignup: true,
      seedMode: "full",
    });

    // User A signs up -> receives an isolated personal workspace (never implicitly claims ws_default)
    const alice = await signUpUser(baseUrl, {
      name: "Alice Owner",
      email: "alice@example.com",
      password: "AlicePassword123!",
    });
    const aliceWhoamiRes = await alice.fetch(`${baseUrl}/api/v1/whoami`);
    expect(aliceWhoamiRes.status).toBe(200);
    const aliceWhoami = (await aliceWhoamiRes.json()) as {
      readonly workspaceId: string;
      readonly workspaceRole: string;
      readonly userId: string;
      readonly workspaces: readonly WorkspaceMembershipSummary[];
      readonly visibleSpaces: readonly { readonly id: string; readonly slug: string }[];
    };
    const aliceWorkspaceId = aliceWhoami.workspaceId;
    expect(aliceWorkspaceId.startsWith("ws_")).toBe(true);
    expect(aliceWorkspaceId).not.toBe("ws_default");
    expect(aliceWhoami.workspaceRole).toBe("owner");
    expect(aliceWhoami.workspaces).toHaveLength(1);
    const aliceNotesSpace = aliceWhoami.visibleSpaces.find((space) => space.slug === "notes");
    expect(aliceNotesSpace).toBeDefined();

    // Alice creates a confidential document & attachment inside her personal workspace
    const canary = "SECRET_ALPHA_CANARY_991";
    const createDocRes = await alice.fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: aliceNotesSpace!.id,
        kind: "article",
        title: `Alice Confidential ${canary}`,
        contentMarkdown: `Private tenant data ${canary}`,
      }),
    });
    expect(createDocRes.status).toBe(201);
    const aliceDoc = ((await createDocRes.json()) as { readonly document: { readonly id: string } })
      .document;

    const form = new FormData();
    form.append("documentId", aliceDoc.id);
    form.append("file", new File([TINY_PNG_BYTES], "secret.png", { type: "image/png" }));
    const uploadRes = await alice.fetch(`${baseUrl}/api/v1/attachments`, {
      method: "POST",
      body: form,
    });
    expect(uploadRes.status).toBe(201);
    const aliceAttachment = (
      (await uploadRes.json()) as { readonly attachment: { readonly id: string } }
    ).attachment;

    // User B registers -> MUST receive a brand new isolated personal workspace with Inbox/Notes/Daily
    const bob = await signUpUser(baseUrl, {
      name: "Bob Tenant",
      email: "bob@example.com",
      password: "BobPassword123!",
    });
    const bobWhoamiRes = await bob.fetch(`${baseUrl}/api/v1/whoami`);
    expect(bobWhoamiRes.status).toBe(200);
    const bobWhoami = (await bobWhoamiRes.json()) as {
      readonly workspaceId: string;
      readonly workspaceRole: string;
      readonly workspaces: readonly WorkspaceMembershipSummary[];
      readonly visibleSpaces: readonly { readonly slug: string }[];
    };
    expect(bobWhoami.workspaceId).not.toBe(aliceWorkspaceId);
    expect(bobWhoami.workspaceId.startsWith("ws_")).toBe(true);
    expect(bobWhoami.workspaceRole).toBe("owner");
    expect(bobWhoami.workspaces).toHaveLength(1);
    expect(bobWhoami.visibleSpaces.map((s) => s.slug).sort()).toEqual(["daily", "inbox", "notes"]);

    // Concurrent first-load provisioning for User C must be deduplicated into strictly 1 workspace
    const carol = await signUpUser(baseUrl, {
      name: "Carol Concurrent",
      email: "carol@example.com",
      password: "CarolPassword123!",
    });
    const [carolW1, carolW2] = await Promise.all([
      carol.fetch(`${baseUrl}/api/v1/whoami`),
      carol.fetch(`${baseUrl}/api/v1/workspaces`),
    ]);
    expect(carolW1.status).toBe(200);
    expect(carolW2.status).toBe(200);
    const carolList = (
      (await carolW2.json()) as { readonly workspaces: readonly WorkspaceMembershipSummary[] }
    ).workspaces;
    expect(carolList).toHaveLength(1);
    expect(carolList[0]!.workspaceId).not.toBe(aliceWorkspaceId);
    expect(carolList[0]!.workspaceId).not.toBe("ws_default");
    expect(carolList[0]!.workspaceId).not.toBe(bobWhoami.workspaceId);

    // Bob trying to access Alice's workspace via X-Inkade-Workspace header -> 403 FORBIDDEN (fail-closed)
    const bobHeaderProbe = await bob.fetch(`${baseUrl}/api/v1/whoami`, {
      headers: { "x-inkade-workspace": aliceWorkspaceId },
    });
    expect(bobHeaderProbe.status).toBe(403);

    // Bob trying via inkade_workspace_id cookie -> 403 FORBIDDEN
    const bobCookieProbe = await fetch(`${baseUrl}/api/v1/whoami`, {
      headers: { cookie: `${bob.cookieHeader()}; inkade_workspace_id=${aliceWorkspaceId}` },
    });
    expect(bobCookieProbe.status).toBe(403);

    // Bob cannot read Alice's document, attachment, or search hits
    expect((await bob.fetch(`${baseUrl}/api/v1/documents/${aliceDoc.id}`)).status).toBe(404);
    expect(
      (await bob.fetch(`${baseUrl}/api/v1/attachments/${aliceAttachment.id}/download`)).status,
    ).toBe(404);
    const bobSearchRes = await bob.fetch(
      `${baseUrl}/api/v1/search?q=${encodeURIComponent(canary)}`,
    );
    expect(bobSearchRes.status).toBe(200);
    const bobSearch = (await bobSearchRes.json()) as { readonly hits: readonly unknown[] };
    expect(bobSearch.hits).toHaveLength(0);

    // Sync Pull & Push isolation
    const bobPullRes = await bob.fetch(`${baseUrl}/api/v1/sync/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "bob_client_1",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
      }),
    });
    expect(bobPullRes.status).toBe(200);
    const bobPullText = await bobPullRes.text();
    expect(bobPullText).not.toContain(canary);
    expect(bobPullText).not.toContain(aliceDoc.id);

    const bobPushCrossTenant = await bob.fetch(`${baseUrl}/api/v1/sync/push`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-inkade-workspace": aliceWorkspaceId },
      body: JSON.stringify({
        clientId: "bob_client_1",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          {
            mutationId: "mut_cross_1",
            clientId: "bob_client_1",
            clientSeq: 1,
            partitionKey: `doc:${aliceDoc.id}`,
            createdAt: new Date().toISOString(),
            op: {
              op: "object.patch",
              entityType: "document",
              entityId: aliceDoc.id,
              patch: { title: "Tampered" },
            },
          },
        ],
      }),
    });
    expect(bobPushCrossTenant.status).toBe(403);

    // Even targeting Bob's own workspace, pushing a mutation referencing Alice's doc ID MUST NOT mutate Alice's doc
    const bobPushOwnWsAliceDoc = await bob.fetch(`${baseUrl}/api/v1/sync/push`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "bob_client_1",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          {
            mutationId: "mut_cross_2",
            clientId: "bob_client_1",
            clientSeq: 2,
            partitionKey: `doc:${aliceDoc.id}`,
            createdAt: new Date().toISOString(),
            op: {
              op: "object.patch",
              entityType: "document",
              entityId: aliceDoc.id,
              patch: { title: "Tampered Across Tenant" },
            },
          },
        ],
      }),
    });
    expect(bobPushOwnWsAliceDoc.status).toBe(200);
    const pushBody = (await bobPushOwnWsAliceDoc.json()) as {
      readonly results: readonly { readonly status: string }[];
    };
    expect(pushBody.results[0]?.status).toBe("rejected");
    const aliceDocAfterRes = await alice.fetch(`${baseUrl}/api/v1/documents/${aliceDoc.id}`);
    expect(aliceDocAfterRes.status).toBe(200);
    const aliceDocAfter = (
      (await aliceDocAfterRes.json()) as { readonly document: { readonly title: string } }
    ).document;
    expect(aliceDocAfter.title).toContain(canary);

    // SSE isolation
    const bobSseForbidden = await bob.fetch(`${baseUrl}/api/v1/events`, {
      headers: { "x-inkade-workspace": aliceWorkspaceId },
    });
    expect(bobSseForbidden.status).toBe(403);

    // MCP isolation: cross-workspace header rejected, own workspace search returns 0 Alice hits
    const mcpCrossRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: bob.cookieHeader(),
        "x-inkade-workspace": aliceWorkspaceId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(mcpCrossRes.status).toBe(403);

    const bobMcp = await connectMcpClient(baseUrl, {
      headers: { cookie: bob.cookieHeader() },
    });
    const mcpSearch = await callMcpToolJson<{ readonly hits: readonly unknown[] }>(
      bobMcp.client,
      "search_documents",
      { q: canary },
    );
    expect(mcpSearch.isError).toBe(false);
    expect(mcpSearch.json.hits).toHaveLength(0);
    await bobMcp.close();
  });

  test("enforces workspace CRUD, invitation security, 4-role RBAC matrix, last-owner protection & live SSE kick", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-saas-rbac-",
      localAutoAuth: false,
      allowSignup: true,
      seedMode: "full",
    });

    const alice = await signUpUser(baseUrl, {
      name: "Alice",
      email: "alice@example.com",
      password: "AlicePassword123!",
    });
    const aliceWhoami = (await (await alice.fetch(`${baseUrl}/api/v1/whoami`)).json()) as {
      readonly userId: string;
    };

    const bob = await signUpUser(baseUrl, {
      name: "Bob",
      email: "bob@example.com",
      password: "BobPassword123!",
    });
    const bobWhoami = (await (await bob.fetch(`${baseUrl}/api/v1/whoami`)).json()) as {
      readonly userId: string;
      readonly workspaceId: string;
    };

    const carol = await signUpUser(baseUrl, {
      name: "Carol",
      email: "carol@example.com",
      password: "CarolPassword123!",
    });
    await carol.fetch(`${baseUrl}/api/v1/whoami`);

    // Bob cannot delete his last remaining workspace
    const deleteLastRes = await bob.fetch(`${baseUrl}/api/v1/workspaces/${bobWhoami.workspaceId}`, {
      method: "DELETE",
    });
    expect(deleteLastRes.status).toBe(400);

    // Alice creates a second workspace
    const createWsRes = await alice.fetch(`${baseUrl}/api/v1/workspaces`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Team Workspace", slug: "team-ws" }),
    });
    expect(createWsRes.status).toBe(201);
    const createdWs = (
      (await createWsRes.json()) as { readonly workspace: WorkspaceMembershipSummary }
    ).workspace;
    expect(createdWs.slug).toBe("team-ws");
    expect(createdWs.role).toBe("owner");

    // Rename workspace
    const patchWsRes = await alice.fetch(`${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Team Alpha" }),
    });
    expect(patchWsRes.status).toBe(200);
    expect(((await patchWsRes.json()) as { readonly workspace: { readonly name: string } }).workspace.name).toBe(
      "Team Alpha",
    );

    // List spaces in new workspace to get a valid spaceId
    const teamSpacesRes = await alice.fetch(`${baseUrl}/api/v1/spaces`, {
      headers: { "x-inkade-workspace": createdWs.workspaceId },
    });
    expect(teamSpacesRes.status).toBe(200);
    const teamSpaces = (
      (await teamSpacesRes.json()) as { readonly spaces: readonly { readonly id: string; readonly slug: string }[] }
    ).spaces;
    const notesSpaceId = teamSpaces.find((s) => s.slug === "notes")!.id;

    // Issue email-bound viewer invitation for Bob
    const createInvRes = await alice.fetch(
      `${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/invitations`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "bob@example.com",
          role: "viewer",
          expiresInHours: 48,
        }),
      },
    );
    expect(createInvRes.status).toBe(201);
    const { invitation: bobInv, inviteToken } = (await createInvRes.json()) as {
      readonly invitation: WorkspaceInvitation;
      readonly inviteToken: string;
    };
    expect(inviteToken.startsWith("winv_")).toBe(true);

    // Public preview succeeds without auth and masks email
    const previewRes = await fetch(`${baseUrl}/api/v1/invitations/${inviteToken}`);
    expect(previewRes.status).toBe(200);
    const preview = (
      (await previewRes.json()) as { readonly invitation: WorkspaceInvitationPreview }
    ).invitation;
    expect(preview.workspaceName).toBe("Team Alpha");
    expect(preview.role).toBe("viewer");
    expect(preview.status).toBe("pending");
    expect(preview.email).toBe("bo***@example.com");

    // Wrong user (Carol) cannot accept Bob's email-bound invitation
    const carolAcceptRes = await carol.fetch(`${baseUrl}/api/v1/invitations/${inviteToken}/accept`, {
      method: "POST",
    });
    expect(carolAcceptRes.status).toBe(403);

    // Bob accepts invitation -> becomes viewer
    const bobAcceptRes = await bob.fetch(`${baseUrl}/api/v1/invitations/${inviteToken}/accept`, {
      method: "POST",
    });
    expect(bobAcceptRes.status).toBe(200);
    const bobJoined = (
      (await bobAcceptRes.json()) as { readonly workspace: WorkspaceMembershipSummary }
    ).workspace;
    expect(bobJoined.workspaceId).toBe(createdWs.workspaceId);
    expect(bobJoined.role).toBe("viewer");

    // Replay is rejected with 409 CONFLICT
    const replayRes = await bob.fetch(`${baseUrl}/api/v1/invitations/${inviteToken}/accept`, {
      method: "POST",
    });
    expect(replayRes.status).toBe(409);

    // Issue and revoke a second invitation -> cannot be accepted
    const revInvRes = await alice.fetch(
      `${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/invitations`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "carol@example.com", role: "editor" }),
      },
    );
    const { invitation: revInv, inviteToken: revToken } = (await revInvRes.json()) as {
      readonly invitation: WorkspaceInvitation;
      readonly inviteToken: string;
    };
    const revokeRes = await alice.fetch(
      `${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/invitations/${revInv.id}`,
      { method: "DELETE" },
    );
    expect(revokeRes.status).toBe(200);
    expect(await revokeRes.json()).toEqual({ revoked: true, invitationId: revInv.id });
    expect(
      (await carol.fetch(`${baseUrl}/api/v1/invitations/${revToken}/accept`, { method: "POST" }))
        .status,
    ).toBe(409);

    // --- ROLE MATRIX: VIEWER ---
    const teamHeaders = {
      "content-type": "application/json",
      "x-inkade-workspace": createdWs.workspaceId,
    };
    expect(
      (await bob.fetch(`${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/members`)).status,
    ).toBe(200);
    expect(
      (
        await bob.fetch(`${baseUrl}/api/v1/documents`, {
          method: "POST",
          headers: teamHeaders,
          body: JSON.stringify({ spaceId: notesSpaceId, kind: "article", title: "Viewer Write" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await bob.fetch(`${baseUrl}/api/v1/calendar-subscriptions`, {
          method: "POST",
          headers: teamHeaders,
          body: JSON.stringify({ name: "Cal", url: "https://example.com/cal.ics" }),
        })
      ).status,
    ).toBe(403);

    // --- ROLE MATRIX: EDITOR ---
    const promoteEditorRes = await alice.fetch(
      `${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/members/${bobWhoami.userId}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: "editor" }),
      },
    );
    expect(promoteEditorRes.status).toBe(200);
    expect(((await promoteEditorRes.json()) as { readonly member: WorkspaceMember }).member.role).toBe(
      "editor",
    );

    const editorDocRes = await bob.fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: teamHeaders,
      body: JSON.stringify({ spaceId: notesSpaceId, kind: "article", title: "Editor Created Doc" }),
    });
    expect(editorDocRes.status).toBe(201);
    const editorDoc = (
      (await editorDocRes.json()) as { readonly document: { readonly id: string } }
    ).document;

    // Editor hard_delete is blocked
    const editorHardDelete = await bob.fetch(
      `${baseUrl}/api/v1/documents/${editorDoc.id}?hard=true&expectedTrashGeneration=${crypto.randomUUID()}`,
      { method: "DELETE", headers: { "x-inkade-workspace": createdWs.workspaceId } },
    );
    expect(editorHardDelete.status).toBe(403);

    // Editor governance mutations MUST all be rejected with 403 FORBIDDEN
    expect(
      (
        await bob.fetch(`${baseUrl}/api/v1/tokens`, {
          method: "POST",
          headers: teamHeaders,
          body: JSON.stringify({
            name: "editor-tok",
            scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
          }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await bob.fetch(`${baseUrl}/api/v1/share-links`, {
          method: "POST",
          headers: teamHeaders,
          body: JSON.stringify({ documentId: editorDoc.id }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await bob.fetch(`${baseUrl}/api/v1/ai/settings`, {
          method: "PUT",
          headers: teamHeaders,
          body: JSON.stringify({ enabled: false }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await bob.fetch(`${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/invitations`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "x@example.com", role: "viewer" }),
        })
      ).status,
    ).toBe(403);

    // --- ROLE MATRIX: ADMIN ---
    const promoteAdminRes = await alice.fetch(
      `${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/members/${bobWhoami.userId}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role: "admin" }),
      },
    );
    expect(promoteAdminRes.status).toBe(200);

    // Admin cannot invite owner, cannot modify/remove owner, and cannot delete workspace
    expect(
      (
        await bob.fetch(`${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/invitations`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: "carol@example.com", role: "owner" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await bob.fetch(
          `${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/members/${aliceWhoami.userId}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ role: "editor" }),
          },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await bob.fetch(
          `${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/members/${aliceWhoami.userId}`,
          { method: "DELETE" },
        )
      ).status,
    ).toBe(403);
    expect(
      (await bob.fetch(`${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}`, { method: "DELETE" }))
        .status,
    ).toBe(403);

    // Last owner (Alice) cannot demote or remove herself
    expect(
      (
        await alice.fetch(
          `${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/members/${aliceWhoami.userId}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ role: "admin" }),
          },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await alice.fetch(
          `${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/members/${aliceWhoami.userId}`,
          { method: "DELETE" },
        )
      ).status,
    ).toBe(400);

    // --- LIVE SSE REVOCATION ON MEMBER REMOVAL ---
    const sseController = new AbortController();
    const bobSseRes = await bob.fetch(`${baseUrl}/api/v1/events`, {
      headers: { "x-inkade-workspace": createdWs.workspaceId },
      signal: sseController.signal,
    });
    expect(bobSseRes.status).toBe(200);
    const reader = bobSseRes.body!.getReader();
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    expect(new TextDecoder().decode(firstChunk.value)).toContain(": connected");

    // Alice kicks Bob -> Bob's open SSE stream must close immediately!
    const kickRes = await alice.fetch(
      `${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}/members/${bobWhoami.userId}`,
      { method: "DELETE" },
    );
    expect(kickRes.status).toBe(200);
    expect(await kickRes.json()).toEqual({ removed: true, userId: bobWhoami.userId });

    const endRead = await Promise.race([
      reader.read(),
      new Promise<{ readonly done: boolean }>((resolve) =>
        setTimeout(() => resolve({ done: false }), 2000),
      ),
    ]);
    expect(endRead.done).toBe(true);
    sseController.abort();

    // Kicked Bob can no longer access the workspace
    expect(
      (
        await bob.fetch(`${baseUrl}/api/v1/whoami`, {
          headers: { "x-inkade-workspace": createdWs.workspaceId },
        })
      ).status,
    ).toBe(403);

    // Owner Alice can delete the extra workspace now (since she still has her personal workspace)
    const delWsRes = await alice.fetch(`${baseUrl}/api/v1/workspaces/${createdWs.workspaceId}`, {
      method: "DELETE",
    });
    expect(delWsRes.status).toBe(200);
    expect(await delWsRes.json()).toEqual({
      deleted: true,
      workspaceId: createdWs.workspaceId,
    });
    expect(bobInv.id.startsWith("winv_")).toBe(true);
  });

  test("supports password change, active session listing, and prevents cross-user session revocation", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-saas-account-",
      localAutoAuth: false,
      allowSignup: true,
      seedMode: "full",
    });

    const alicePrimary = await signUpUser(baseUrl, {
      name: "Alice Account",
      email: "alice-acc@example.com",
      password: "InitialPassword1!",
    });
    await alicePrimary.fetch(`${baseUrl}/api/v1/whoami`);

    const secondSignIn = await signInUser(baseUrl, {
      email: "alice-acc@example.com",
      password: "InitialPassword1!",
    });
    expect(secondSignIn.status).toBe(200);
    const aliceSecondary = secondSignIn.client;

    const bob = await signUpUser(baseUrl, {
      name: "Bob Intruder",
      email: "bob-acc@example.com",
      password: "BobPassword1!",
    });
    await bob.fetch(`${baseUrl}/api/v1/whoami`);

    const sessionsRes = await alicePrimary.fetch(`${baseUrl}/api/v1/account/sessions`);
    expect(sessionsRes.status).toBe(200);
    const { sessions } = (await sessionsRes.json()) as {
      readonly sessions: readonly { readonly id: string; readonly isCurrent: boolean }[];
    };
    expect(sessions).toHaveLength(2);
    expect(sessions.filter((s) => s.isCurrent)).toHaveLength(1);
    const otherSession = sessions.find((s) => !s.isCurrent)!;

    // Cross-user revocation MUST fail closed
    const bobRevokeRes = await bob.fetch(`${baseUrl}/api/v1/account/sessions/${otherSession.id}`, {
      method: "DELETE",
    });
    expect(bobRevokeRes.status).toBe(404);
    expect((await aliceSecondary.fetch(`${baseUrl}/api/v1/whoami`)).status).toBe(200);

    // Alice revokes her own secondary session
    const revokeOwnRes = await alicePrimary.fetch(
      `${baseUrl}/api/v1/account/sessions/${otherSession.id}`,
      { method: "DELETE" },
    );
    expect(revokeOwnRes.status).toBe(200);
    expect(await revokeOwnRes.json()).toEqual({ revoked: true, sessionId: otherSession.id });
    expect((await aliceSecondary.fetch(`${baseUrl}/api/v1/whoami`)).status).toBe(401);

    // Wrong current password rejected
    const wrongPwRes = await alicePrimary.fetch(`${baseUrl}/api/v1/account/change-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        currentPassword: "WrongCurrentPassword!",
        newPassword: "RotatedPassword2!",
      }),
    });
    expect(wrongPwRes.status).toBe(400);

    // Valid password change succeeds, rotates session cleanly, old password rejected, new password works
    const changePwRes = await alicePrimary.fetch(`${baseUrl}/api/v1/account/change-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        currentPassword: "InitialPassword1!",
        newPassword: "RotatedPassword2!",
        revokeOtherSessions: true,
      }),
    });
    expect(changePwRes.status).toBe(200);
    expect(await changePwRes.json()).toEqual({ changed: true });

    // Primary session stays valid via rotated Set-Cookie
    expect((await alicePrimary.fetch(`${baseUrl}/api/v1/whoami`)).status).toBe(200);

    // Old password login fails, new password login succeeds
    const oldLogin = await signInUser(baseUrl, {
      email: "alice-acc@example.com",
      password: "InitialPassword1!",
    });
    expect(oldLogin.status).toBe(401);

    const newLogin = await signInUser(baseUrl, {
      email: "alice-acc@example.com",
      password: "RotatedPassword2!",
    });
    expect(newLogin.status).toBe(200);
  });

  test("emits default frame-ancestors/X-Frame-Options, zero inline script, and XSS-safe SSR OG meta on public routes", async () => {
    const webDir = makeTempWebDist();
    const { baseUrl } = await startTestServer({
      prefix: "inkade-saas-seo-csp-",
      localAutoAuth: true,
      seedMode: "full",
      webDistDir: webDir,
    });

    // Default security headers: frame-ancestors 'self' + X-Frame-Options: SAMEORIGIN, zero inline script
    const rootRes = await fetch(`${baseUrl}/daily`);
    expect(rootRes.status).toBe(200);
    expect(rootRes.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
    expect(rootRes.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    const rootHtml = await rootRes.text();
    expect(rootHtml).toContain('<base href="/" />');
    expect(rootHtml).toContain('<meta name="inkade-base-path" content="" />');
    expect(rootHtml).not.toMatch(/<script\b/i);

    // Create a document with XSS characters in title/body
    const docRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        spaceId: "spc_research",
        kind: "article",
        title: 'Launch <script>alert("xss")</script> & "Notes"',
        slug: "launch-notes",
        contentMarkdown: '# Overview\n\nSafe summary with <b>bold</b> & "quotes".',
      }),
    });
    expect(docRes.status).toBe(201);
    const doc = ((await docRes.json()) as { readonly document: { readonly id: string } }).document;

    // Create share link and verify /share/:token SSR title & OG tags are escaped
    const shareRes = await fetch(`${baseUrl}/api/v1/share-links`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ documentId: doc.id }),
    });
    expect(shareRes.status).toBe(201);
    const shareLink = (
      (await shareRes.json()) as { readonly shareLink: { readonly id: string; readonly token: string } }
    ).shareLink;

    const shareHtmlRes = await fetch(`${baseUrl}/share/${shareLink.token}`);
    expect(shareHtmlRes.status).toBe(200);
    const shareHtml = await shareHtmlRes.text();
    expect(shareHtml).toContain(
      "<title>Launch &lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; &quot;Notes&quot; — Inkade</title>",
    );
    expect(shareHtml).toContain('property="og:type" content="article"');
    expect(shareHtml).toContain('name="twitter:card" content="summary"');
    expect(shareHtml).not.toContain('<script>alert("xss")</script>');

    // Revoke share link -> SSR must NOT leak document title
    await fetch(`${baseUrl}/api/v1/share-links/${shareLink.id}`, { method: "DELETE" });
    const revokedHtml = await (await fetch(`${baseUrl}/share/${shareLink.token}`)).text();
    expect(revokedHtml).toContain("<title>Inkade Default</title>");
    expect(revokedHtml).not.toContain("Launch");

    // Publish Digital Garden site and verify /site/:slug and /site/:slug/:docSlug SSR Meta/OG
    const siteRes = await fetch(`${baseUrl}/api/v1/public-sites`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "acme-garden",
        title: 'Acme <Garden> & "Docs"',
        subtitle: "Engineering notes <img onerror=alert(1)>",
        sourceType: "space",
        sourceId: "spc_research",
        enabled: true,
      }),
    });
    expect(siteRes.status).toBe(201);
    const publicSite = (
      (await siteRes.json()) as { readonly site: { readonly id: string } }
    ).site;

    const siteRootHtml = await (await fetch(`${baseUrl}/site/acme-garden`)).text();
    expect(siteRootHtml).toContain(
      "<title>Acme &lt;Garden&gt; &amp; &quot;Docs&quot; — Inkade</title>",
    );
    expect(siteRootHtml).toContain('property="og:type" content="website"');
    expect(siteRootHtml).not.toContain("<img onerror=alert(1)>");

    const siteDocHtml = await (await fetch(`${baseUrl}/site/acme-garden/launch-notes`)).text();
    expect(siteDocHtml).toContain('property="og:type" content="article"');
    expect(siteDocHtml).toContain("Launch &lt;script&gt;alert");
    expect(siteDocHtml).not.toContain('<script>alert("xss")</script>');

    // Disabled public site falls back safely without leaking title
    await fetch(`${baseUrl}/api/v1/public-sites/${publicSite.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    const disabledSiteHtml = await (await fetch(`${baseUrl}/site/acme-garden`)).text();
    expect(disabledSiteHtml).toContain("<title>Inkade Default</title>");
    expect(disabledSiteHtml).not.toContain("Acme");
  });
});
