import type { OpenEntityType, SyncMutationOp } from "@inkade/core";
import { resolveSyncOpMetadata } from "@inkade/core/pure";
import { rewriteDocOrOutlineOp, type DocOrOutlineOp } from "./alias-rewriter-helpers.ts";
import {
  rewriteCollabOrTagOp,
  rewriteOtherRootOp,
  rewriteWorkItemOp,
  type CollabOrTagOp,
  type WorkItemOp,
} from "./alias-rewriter-ops.ts";

export { buildAliasMap, resolveEntityRefAlias } from "./alias-rewriter-helpers.ts";

/**
 * Rewrites entity IDs inside any `SyncMutationOp` using a `clientEntityId -> canonicalEntityId` map.
 */
export function rewriteOpWithAliases(
  op: SyncMutationOp,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  if (aliases.size === 0) return op;
  const rewriteGroup = resolveSyncOpMetadata(op).clientRewriteGroup;
  if (rewriteGroup === "doc_or_outline") {
    return rewriteDocOrOutlineOp(op as DocOrOutlineOp, aliases);
  }
  if (rewriteGroup === "work_item") {
    return rewriteWorkItemOp(op as WorkItemOp, aliases);
  }
  if (rewriteGroup === "collab_or_tag") {
    return rewriteCollabOrTagOp(op as CollabOrTagOp, aliases);
  }
  return rewriteOtherRootOp(
    op as Exclude<SyncMutationOp, DocOrOutlineOp | WorkItemOp | CollabOrTagOp>,
    aliases,
  );
}

/**
 * Maps a `SyncMutationOp` variant to its canonical `OpenEntityType`.
 */
export function inferSyncEntityTypeFromOp(op: SyncMutationOp): OpenEntityType {
  return resolveSyncOpMetadata(op).entityType;
}
