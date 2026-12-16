import { describe, expect, test } from "bun:test";
import { asUserId, type InkadeEvent } from "@inkade/core";
import { createExecutionContext } from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../test/harness.ts";

registerAutoCleanup();

const TOKEN_SCOPE = { permission: "write", spaceIds: "*" } as const;

describe("token & workspace post-commit deferral", () => {
  test("token create/update/revoke queue their SSE frame and revocation notify until commit", async () => {
    const harness = await createTestApp({
      prefix: "inkade-token-deferral-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const tokens = harness.instance.services.token;

    const published: InkadeEvent[] = [];
    harness.instance.sseHub.onPublish((event) => published.push(event));
    const notifications: string[] = [];
    tokens.onTokenChanged((tokenId, action) => {
      notifications.push(`${tokenId}:${action}`);
    });
    const tokenFrames = (action: string): number =>
      published.filter(
        (event) =>
          event.type === "entity.changed" &&
          event.payload.entitySubtype === "token" &&
          event.payload.action === action,
      ).length;
    const flush = (queue: ReturnType<typeof createPostCommitQueue>) =>
      queue.flush({
        syncAudit: harness.instance.kernel.syncAudit,
        publish: (event) => harness.instance.sseHub.publish(event),
      });

    const createQueue = createPostCommitQueue();
    const created = await tokens.createToken(
      owner,
      { name: "deferred token", scope: TOKEN_SCOPE },
      createExecutionContext({ transport: "rest", postCommit: createQueue }),
    );
    expect(tokenFrames("created")).toBe(0);
    expect(createQueue.pendingCounts().sseEvents).toBe(1);
    await flush(createQueue);
    expect(tokenFrames("created")).toBe(1);

    const discardedUpdateQueue = createPostCommitQueue();
    await tokens.updateToken(
      owner,
      created.token.id,
      { name: "rolled back rename" },
      createExecutionContext({ transport: "rest", postCommit: discardedUpdateQueue }),
    );
    discardedUpdateQueue.discard();
    expect(tokenFrames("updated")).toBe(0);
    expect(notifications).toEqual([]);

    const updateQueue = createPostCommitQueue();
    await tokens.updateToken(
      owner,
      created.token.id,
      { name: "committed rename" },
      createExecutionContext({ transport: "rest", postCommit: updateQueue }),
    );
    expect(tokenFrames("updated")).toBe(0);
    expect(notifications).toEqual([]);
    await flush(updateQueue);
    expect(tokenFrames("updated")).toBe(1);
    expect(notifications).toEqual([`${created.token.id}:updated`]);

    const revokeQueue = createPostCommitQueue();
    await tokens.revokeToken(
      owner,
      created.token.id,
      createExecutionContext({ transport: "rest", postCommit: revokeQueue }),
    );
    expect(tokenFrames("revoked")).toBe(0);
    expect(notifications).toHaveLength(1);
    await flush(revokeQueue);
    expect(tokenFrames("revoked")).toBe(1);
    expect(notifications).toEqual([
      `${created.token.id}:updated`,
      `${created.token.id}:revoked`,
    ]);

    // Legacy synchronous fallback outside the pipeline is unchanged.
    const synchronous = await tokens.createToken(owner, {
      name: "synchronous token",
      scope: TOKEN_SCOPE,
    });
    expect(tokenFrames("created")).toBe(2);
    await tokens.revokeToken(owner, synchronous.token.id);
    expect(tokenFrames("revoked")).toBe(2);
    expect(notifications).toContain(`${synchronous.token.id}:revoked`);
  });

  test("workspace delete and member removal revoke live subscribers only after commit", async () => {
    const harness = await createTestApp({
      prefix: "inkade-workspace-revoke-deferral-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const workspace = harness.instance.services.workspaceSaas;
    const sseHub = harness.instance.sseHub;

    const revokedWorkspaces: string[] = [];
    const revokedMembers: string[] = [];
    const realRevokeWorkspace = sseHub.revokeWorkspaceSubscribers.bind(sseHub);
    const realRevokeUser = sseHub.revokeUserSubscribers.bind(sseHub);
    sseHub.revokeWorkspaceSubscribers = (workspaceId) => {
      revokedWorkspaces.push(workspaceId);
      realRevokeWorkspace(workspaceId);
    };
    sseHub.revokeUserSubscribers = (workspaceId, userId) => {
      revokedMembers.push(`${workspaceId}:${userId}`);
      realRevokeUser(workspaceId, userId);
    };
    const flush = (queue: ReturnType<typeof createPostCommitQueue>) =>
      queue.flush({
        syncAudit: harness.instance.kernel.syncAudit,
        publish: () => undefined,
      });

    const second = await workspace.createWorkspace(owner, {
      name: "Deferred Delete",
      slug: "deferred-delete",
    });
    const discardedQueue = createPostCommitQueue();
    await workspace.deleteWorkspace(
      owner,
      second.workspaceId,
      createExecutionContext({ transport: "rest", postCommit: discardedQueue }),
    );
    discardedQueue.discard();
    expect(revokedWorkspaces).toEqual([]);

    const third = await workspace.createWorkspace(owner, {
      name: "Committed Delete",
      slug: "committed-delete",
    });
    const commitQueue = createPostCommitQueue();
    await workspace.deleteWorkspace(
      owner,
      third.workspaceId,
      createExecutionContext({ transport: "rest", postCommit: commitQueue }),
    );
    expect(revokedWorkspaces).toEqual([]);
    await flush(commitQueue);
    expect(revokedWorkspaces).toEqual([third.workspaceId]);

    const otherUserId = asUserId("usr_deferred_member_removal");
    await harness.instance.kernel.workspaceAuth.upsertWorkspaceMember(
      owner.workspaceId,
      otherUserId,
      "viewer",
    );
    const discardedMemberQueue = createPostCommitQueue();
    await workspace.removeMember(
      owner,
      owner.workspaceId,
      otherUserId,
      createExecutionContext({ transport: "rest", postCommit: discardedMemberQueue }),
    );
    discardedMemberQueue.discard();
    expect(revokedMembers).toEqual([]);

    await harness.instance.kernel.workspaceAuth.upsertWorkspaceMember(
      owner.workspaceId,
      otherUserId,
      "viewer",
    );
    const memberQueue = createPostCommitQueue();
    await workspace.removeMember(
      owner,
      owner.workspaceId,
      otherUserId,
      createExecutionContext({ transport: "rest", postCommit: memberQueue }),
    );
    expect(revokedMembers).toEqual([]);
    await flush(memberQueue);
    expect(revokedMembers).toEqual([`${owner.workspaceId}:${otherUserId}`]);

    // Legacy synchronous fallback outside the pipeline is unchanged.
    await harness.instance.kernel.workspaceAuth.upsertWorkspaceMember(
      owner.workspaceId,
      otherUserId,
      "viewer",
    );
    await workspace.removeMember(owner, owner.workspaceId, otherUserId);
    expect(revokedMembers).toHaveLength(2);
  });
});
