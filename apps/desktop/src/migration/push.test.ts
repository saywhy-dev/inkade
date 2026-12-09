import { describe, expect, test } from "bun:test";
import {
  asWorkspaceId,
  type SyncMutationEnvelope,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import { pushTierEnvelopes } from "./push.ts";
import { LocalToRemoteMigrationError, type MigrationClientLike, type MutableMigrationState } from "./types.ts";

function makeState(): MutableMigrationState {
  return {
    mode: "blank_remote",
    clientId: "cli_migration_test",
    targetWorkspaceId: asWorkspaceId("ws_target"),
    idMap: new Map(),
    redirectedDocuments: new Map(),
    completedBlobSha256s: new Set(),
    completedMutationIds: new Set(),
    completedAttachmentIds: new Set(),
    skippedAttachmentIds: new Set(),
    nextClientSeq: 1,
  };
}

function makeEnvelope(mutationId: string, entityId: string): SyncMutationEnvelope {
  return {
    mutationId,
    clientId: "cli_migration_test",
    clientSeq: 1,
    partitionKey: `space:${entityId}`,
    createdAt: "2026-12-01T00:00:00.000Z",
    op: {
      kind: "space.upsert",
      entityId,
      input: { name: "Migrated Space", slug: "migrated-space" },
    },
  } as SyncMutationEnvelope;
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
    newEntityId: entityId,
  } as SyncPushMutationResult;
}

describe("@inkade/desktop local→remote migration push results", () => {
  test("S11-F13: a mutation missing from the push response is reported as failed, not completed", async () => {
    const state = makeState();
    const envelopes = [makeEnvelope("mut_missing", "spc_1")];

    const failure = await pushTierEnvelopes(
      "space",
      envelopes,
      clientReturning(() => ({ results: [] }) as unknown as SyncPushResponse),
      state,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LocalToRemoteMigrationError);
    expect(state.completedMutationIds.has("mut_missing")).toBe(false);
  });

  test("S11-F13: a partially answered batch never marks the unanswered mutation complete", async () => {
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
        results: ids
          .filter((id) => id === "mut_ok")
          .map((id) => appliedResult(id, "spc_1")),
      }) as unknown as SyncPushResponse),
      state,
      (envelope) => applied.push(envelope.mutationId),
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(LocalToRemoteMigrationError);
    expect((failure as Error).message).toContain("missing from the sync push response");

    expect(applied).toEqual(["mut_ok"]);
    expect(state.completedMutationIds.has("mut_ok")).toBe(true);
    expect(state.completedMutationIds.has("mut_absent")).toBe(false);
  });

  test("fully answered batches still migrate and record every mutation", async () => {
    const state = makeState();
    const envelopes = [makeEnvelope("mut_a", "spc_a"), makeEnvelope("mut_b", "spc_b")];
    const applied: string[] = [];

    const migrated = await pushTierEnvelopes(
      "space",
      envelopes,
      clientReturning((ids) => ({
        results: ids.map((id, index) => appliedResult(id, `spc_${index}`)),
      }) as unknown as SyncPushResponse),
      state,
      (envelope) => applied.push(envelope.mutationId),
    );

    expect(migrated).toBe(2);
    expect(applied).toEqual(["mut_a", "mut_b"]);
    expect([...state.completedMutationIds].sort()).toEqual(["mut_a", "mut_b"]);
  });
});
