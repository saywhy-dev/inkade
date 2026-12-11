import { tagMatchesHierarchyFilter, type EntityTypePattern } from "@inkade/core";
import type { Principal } from "../../types.ts";
import { buildScopeFilter, getAllWorkspaceSpaces } from "../scope-guard.ts";
import { SyncRejectedError, type SyncOpHandledResult } from "./sync-push-entity-types.ts";
import type { SyncEntityHandlerDeps, SyncEntityOp } from "./sync-push-entity-types.ts";

function assertSyncWritePermission(principal: Principal): void {
  const perm = principal.scope.permission;
  if (perm !== "write" && perm !== "admin") {
    throw new SyncRejectedError("FORBIDDEN", `Permission "${perm}" does not allow this sync operation`);
  }
}

function assertSyncTagInAllowlist(principal: Principal, tagKey: string): void {
  const allowlist = principal.scope.tagAllowlist;
  if (allowlist === undefined) return;
  if (!allowlist.some((pattern) => tagMatchesHierarchyFilter(tagKey, pattern))) {
    throw new SyncRejectedError("FORBIDDEN", `Token tagAllowlist does not allow tag "${tagKey}"`);
  }
}

export async function handleTagUpsertMeta(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "tag.upsert_meta" }>,
): Promise<SyncOpHandledResult> {
  assertSyncWritePermission(principal);
  assertSyncTagInAllowlist(principal, op.entityId);

  const metaPatch = {
    ...(op.input.displayName !== undefined ? { displayName: op.input.displayName } : {}),
    ...(op.input.color !== undefined ? { color: op.input.color } : {}),
    ...(op.input.icon !== undefined ? { icon: op.input.icon } : {}),
    ...(op.input.description !== undefined ? { description: op.input.description } : {}),
  };

  const targetTag = op.input.renameTo ?? op.input.mergeInto ?? op.entityId;
  if (targetTag !== op.entityId) {
    assertSyncTagInAllowlist(principal, targetTag);
    const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
    const filter = buildScopeFilter(principal, spaces);
    if (filter.isEmpty) {
      throw new SyncRejectedError("FORBIDDEN", "Token scope cannot mutate workspace entities");
    }
    const entityTypes: readonly EntityTypePattern[] = ["document", "task", "project"];
    const [outOfScopeSource, outOfScopeTarget] = await Promise.all([
      deps.tagRepo.countOutOfScopeTaggedEntities(principal.workspaceId, op.entityId, entityTypes, filter),
      deps.tagRepo.countOutOfScopeTaggedEntities(principal.workspaceId, targetTag, entityTypes, filter),
    ]);
    if (outOfScopeSource > 0 || outOfScopeTarget > 0) {
      throw new SyncRejectedError(
        "FORBIDDEN",
        "Tag rename/merge affects entities outside token scope",
      );
    }
    const res = await deps.tagRepo.renameOrMergeTag(
      principal.workspaceId,
      op.entityId,
      targetTag,
      metaPatch,
    );
    return {
      status: "applied",
      canonicalEntityId: res.tag.tagKey,
      entity: res.tag,
      mutated: true,
    };
  }

  const meta = await deps.tagRepo.upsertTagMeta(principal.workspaceId, op.entityId, metaPatch);
  return {
    status: "applied",
    canonicalEntityId: meta.tagKey,
    entity: meta,
    mutated: true,
  };
}
