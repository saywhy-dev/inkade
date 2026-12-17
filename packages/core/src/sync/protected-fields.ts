import type { z } from "zod";
import { isPlainRecord } from "../utils/object.ts";

/**
 * Immutable and server-derived entity fields that sync clients are strictly forbidden from
 * setting or overwriting on generic `object.upsert`, `object.patch`, and `relation.mutate` ops.
 * Consumed by both `@inkade/core` Zod schemas and `apps/server` SyncPushService handlers.
 */
export const SYNC_PROTECTED_SERVER_FIELDS = [
  "trustTier",
  "visibility",
  "ownerAttestedAt",
  "ownerAttestedBy",
  "ownerAttestedHash",
  "syncSeq",
  "sequenceNumber",
  "version",
  "builtIn",
  "built_in",
  "workspaceId",
  "createdByTokenId",
  "created_by_token_id",
  "deletedAt",
  "createdAt",
  "updatedAt",
  "authorType",
  "authorId",
  "authorName",
  "taskKey",
  "treeDepth",
  "lastEditedByType",
  "unreadAgentUpdate",
] as const;

export type SyncProtectedServerField = (typeof SYNC_PROTECTED_SERVER_FIELDS)[number];

export const SYNC_PROTECTED_SERVER_FIELD_SET: ReadonlySet<string> = new Set<string>(
  SYNC_PROTECTED_SERVER_FIELDS,
);

/**
 * Returns every protected server-managed key present directly on `raw`.
 */
export function findProtectedServerFields(raw: unknown): string[] {
  if (!isPlainRecord(raw)) return [];
  const found: string[] = [];
  for (const key of Object.keys(raw)) {
    if (SYNC_PROTECTED_SERVER_FIELD_SET.has(key)) {
      found.push(key);
    }
  }
  return found;
}

/**
 * Adds a custom Zod validation error for every protected server field present on `raw`.
 */
export function addProtectedServerFieldIssues(
  raw: unknown,
  ctx: z.RefinementCtx,
  pathPrefix: readonly (string | number)[] = [],
): void {
  for (const field of findProtectedServerFields(raw)) {
    ctx.addIssue({
      code: "custom",
      path: [...pathPrefix, field],
      message: `Protected server-managed field "${field}" cannot be set by sync clients`,
    });
  }
}
