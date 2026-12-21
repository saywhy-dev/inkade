import { describe, expect, test } from "bun:test";
import {
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  type SyncMutationEnvelope,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import { pushTierEnvelopes } from "./push.ts";
import { asMutableState } from "./state.ts";
import {
  LocalToRemoteMigrationError,
  type MigrationClientLike,
  type MutableMigrationState,
} from "./types.ts";

function makeState(): MutableMigrationState {
  return asMutableState({
    mode: "blank_remote",
    clientId: "cli_migration_test",
    targetWorkspaceId: asWorkspaceId("ws_target"),
    localClient: {} as MigrationClientLike,
    remoteClient: {} as MigrationClientLike,
  });
}

function makeEnvelope(mutationId: string, entityId: string): SyncMutationEnvelope {
  return {
    mutationId,
    clientId: "cli_migration_test",
    clientSeq: 1,
    partitionKey: `space:${entityId}`,
    createdAt: "2026-12-01T00:00:00.000Z",
    op: {
      op: "object.upsert",
      entityType: "space",
      entityId: asSpaceId(entityId),
      payload: { name: "Migrated Space", slug: "migrated-space" },
    },
  };
}

function clientReturning(
  respond: (mutationIds: readonly string[]) => SyncPushResponse,
): MigrationClientLike {
  return {
    sync: {
      push: (input: SyncPushRequest) =>
        Promise.resolve(respond(input.mutations.map((mutation) => mutation.mutationId))),
    },
  } as unknown as MigrationClientLike;
}

function appliedResult(mutationId: string, entityId: string): SyncPushMutationResult {
  return {
    mutationId,
    status: "applied",
    canonicalEntityId: entityId,
  };
}

describe("@inkade/desktop local->remote migration push results (V3)", () => {
  test("a mutation missing from the push response is reported as failed, not completed", async () => {
    const state = makeState();
    const envelopes = [makeEnvelope("mut_missing", "spc_1")];

    const failure = await pushTierEnvelopes(
      "space",
      envelopes,
      clientReturning(() => ({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        syncEpoch: "ep_1",
        serverCurrentSeq: 0,
        results: [],
      })),
      state,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((failure as LocalToRemoteMigrationError).code).toBe("SYNC_MUTATION_REJECTED");
    expect(state.completedMutationIds.has("mut_missing")).toBe(false);
  });

  test("a partially answered batch never marks the unanswered mutation complete", async () => {
    const state = makeState();
    const envelopes = [
      makeEnvelope("mut_ok", "spc_1"),
      makeEnvelope("mut_absent", "spc_2"),
    ];
    const applied: string[] = [];

    const failure = await pushTierEnvelopes(
      "space",
      envelopes,
      clientReturning((ids) => ({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 2,
        syncEpoch: "ep_1",
        serverCurrentSeq: 1,
        results: ids
          .filter((id) => id === "mut_ok")
          .map((id) => appliedResult(id, "spc_1")),
      })),
      state,
      (envelope) => applied.push(envelope.mutationId),
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((failure as Error).message).toContain("missing from the sync push response");

    expect(applied).toEqual(["mut_ok"]);
    expect(state.completedMutationIds.has("mut_ok")).toBe(true);
    expect(state.completedMutationIds.has("mut_absent")).toBe(false);
  });

  test("rejects protocolVersion != current, invalid workspaceSchemaVersion, or mismatched entityTypeManifestHash fail-closed", async () => {
    const state = makeState();
    const envelopes = [makeEnvelope("mut_v1", "spc_1")];

    const versionErr = await pushTierEnvelopes(
      "space",
      envelopes,
      clientReturning((ids) => ({
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION - 1,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 1,
        syncEpoch: "ep_1",
        serverCurrentSeq: 1,
        results: ids.map((id) => appliedResult(id, "spc_1")),
      })),
      state,
    ).catch((error: unknown) => error);
    expect(versionErr).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((versionErr as LocalToRemoteMigrationError).code).toBe("SYNC_PROTOCOL_MISMATCH");

    const hashErr = await pushTierEnvelopes(
      "space",
      envelopes,
      clientReturning((ids) => ({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        entityTypeManifestHash: "0000000000000000000000000000000000000000000000000000000000000000",
        workspaceSchemaVersion: 1,
        syncEpoch: "ep_1",
        serverCurrentSeq: 1,
        results: ids.map((id) => appliedResult(id, "spc_1")),
      })),
      state,
    ).catch((error: unknown) => error);
    expect(hashErr).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((hashErr as LocalToRemoteMigrationError).code).toBe("SYNC_PROTOCOL_MISMATCH");

    const schemaVersionErr = await pushTierEnvelopes(
      "space",
      envelopes,
      clientReturning((ids) => ({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: -1,
        syncEpoch: "ep_1",
        serverCurrentSeq: 1,
        results: ids.map((id) => appliedResult(id, "spc_1")),
      })),
      state,
    ).catch((error: unknown) => error);
    expect(schemaVersionErr).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((schemaVersionErr as LocalToRemoteMigrationError).code).toBe("SYNC_PROTOCOL_MISMATCH");
  });

  test("fully answered batches capture assignedFields for tasks and track workspaceSchemaVersion", async () => {
    const state = makeState();
    const taskId = asTaskId("tsk_01abcdefghijklmnopqrst");
    const taskEnvelope: SyncMutationEnvelope = {
      mutationId: "mut_tsk_1",
      clientId: "cli_migration_test",
      clientSeq: 1,
      partitionKey: `task:${taskId}`,
      createdAt: "2026-12-01T00:00:00.000Z",
      op: {
        op: "object.upsert",
        entityType: "task",
        entityId: taskId,
        payload: {
          spaceId: asSpaceId("spc_01abcdefghijklmnopqrst"),
          title: "Migrated task",
          parseQuickSyntax: false,
        },
      },
    };

    const migrated = await pushTierEnvelopes(
      "task",
      [taskEnvelope],
      clientReturning(() => ({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 5,
        syncEpoch: "ep_1",
        serverCurrentSeq: 1,
        results: [
          {
            mutationId: "mut_tsk_1",
            status: "applied",
            entityType: "task",
            entityId: taskId,
            canonicalEntityId: taskId,
            assignedFields: { sequenceNumber: 42, taskKey: "INK-42" },
          },
        ],
      })),
      state,
    );

    expect(migrated).toBe(1);
    expect(state.completedMutationIds.has("mut_tsk_1")).toBe(true);
    expect(state.workspaceSchemaVersion).toBe(5);
    expect(state.assignedTaskFields.get(taskId)).toEqual({
      sequenceNumber: 42,
      taskKey: "INK-42",
    });
  });
});
