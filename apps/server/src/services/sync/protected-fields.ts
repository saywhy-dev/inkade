import {
  ACTOR_TYPES,
  findProtectedServerFields,
  InkadeError,
  isCustomEntityType,
  isPlainRecord,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  resolveEffectivePropertySchema,
  type AttachmentId,
  type ObjectTypeRecord,
  type OpenEntityType,
  type PropertyFieldDefinition,
  type Space,
  type SpaceId,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";
import { assertAuthorizedCoverBlob } from "../inline-blob-refs.ts";
import { validateFieldValue } from "../object/object-service.ts";
import {
  assertPrincipalGovernanceAllowed,
  assertScope,
  getAllWorkspaceSpaces,
} from "../scope-guard.ts";

const NESTED_OP_CONTAINERS = ["payload", "patch", "input", "transitionParams"] as const;

/**
 * Defense-in-depth enforcement of D1 Protected Field Matrix at the Sync V3 push service boundary.
 * Mirrors schema validation so direct in-process `SyncPushService.push()` callers cannot smuggle
 * server-owned trust, attestation, authorship, version, syncSeq, built-in, or timestamp fields.
 */
function findProtectedSyncFieldViolations(op: unknown): string[] {
  if (!isPlainRecord(op)) return [];
  const violations: string[] = [...findProtectedServerFields(op)];
  for (const key of NESTED_OP_CONTAINERS) {
    const nested = op[key];
    if (!isPlainRecord(nested)) continue;
    for (const field of findProtectedServerFields(nested)) {
      violations.push(`${key}.${field}`);
    }
  }
  return violations;
}

export function hasProtectedSyncFields(op: unknown): boolean {
  return !isPlainRecord(op) || findProtectedSyncFieldViolations(op).length > 0;
}

export function assertNoProtectedSyncFields(op: unknown): void {
  if (!isPlainRecord(op)) {
    throw new InkadeError("VALIDATION_ERROR", "Sync mutation op must be a plain object");
  }
  const violations = findProtectedSyncFieldViolations(op);
  if (violations.length > 0) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Server-protected fields cannot be written via sync: ${violations.join(", ")}`,
    );
  }
}

/** Requires workspace owner/admin OR token with explicit `allowGovernanceMutation` + scope. */
export async function assertSyncGovernanceMutationAllowed(
  principal: Principal,
  kernel: InkadeDbKernel,
  action: string,
): Promise<readonly Space[]> {
  assertPrincipalGovernanceAllowed(principal, action);
  const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
  assertScope(
    principal.scope,
    "admin",
    { entityType: CORE_ENTITY_TYPES.byKey.ObjectType, spaceId: null },
    allSpaces,
  );
  return allSpaces;
}

/**
 * Requires a live custom `object_type` before writing any `custom:*` instance. Missing or soft-deleted
 * types always reject cleanly with `VALIDATION_ERROR` (never a 500 SQLite FK failure).
 */
export async function requireRegisteredCustomObjectType(
  kernel: InkadeDbKernel,
  workspaceId: WorkspaceId,
  typeId: OpenEntityType,
): Promise<ObjectTypeRecord> {
  if (!isCustomEntityType(typeId)) {
    throw new InkadeError("VALIDATION_ERROR", `Expected custom object type, got "${typeId}"`);
  }
  const typeRow = await kernel.object.getObjectType(workspaceId, typeId);
  if (!typeRow || typeRow.deletedAt !== null) {
    throw new InkadeError("VALIDATION_ERROR", `Object type "${typeId}" is not registered`);
  }
  return typeRow;
}

function buildAncestorSpaceChain(allSpaces: readonly Space[], spaceId: SpaceId): Space[] {
  const byId = new Map(allSpaces.map((space) => [space.id, space]));
  const chain: Space[] = [];
  const visited = new Set<SpaceId>();
  let currentId: SpaceId | null = spaceId;
  while (currentId !== null && !visited.has(currentId)) {
    visited.add(currentId);
    const space = byId.get(currentId);
    if (!space) break;
    chain.push(space);
    currentId = space.parentId;
  }
  return chain.reverse();
}

/** Enforces agent write opt-in and registered property schema constraints on custom object payloads. */
export async function assertCustomObjectWriteAllowed(
  principal: Principal,
  kernel: InkadeDbKernel,
  typeRow: ObjectTypeRecord,
  data: Record<string, unknown>,
  spaceId: SpaceId | null,
  allSpaces: readonly Space[],
): Promise<void> {
  if (!typeRow.allowAgentWrite && principal.actorType === ACTOR_TYPES.byKey.Agent) {
    throw new InkadeError(
      "FORBIDDEN",
      `External agents cannot write unmanaged object type "${typeRow.typeId}" without opt-in`,
    );
  }
  const schemas = await kernel.object.listPropertySchemas(principal.workspaceId, typeRow.typeId);
  const spaceChain = spaceId
    ? buildAncestorSpaceChain(allSpaces, spaceId).map(
        (space) =>
          schemas.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId === space.id)?.fields ?? [],
      )
    : [];
  const fields: readonly PropertyFieldDefinition[] = resolveEffectivePropertySchema({
    workspace: schemas.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace)?.fields,
    spaceChain,
  });
  for (const field of fields) {
    const value = data[field.key];
    if (value === undefined) {
      if (field.requiredByAgent && principal.actorType === ACTOR_TYPES.byKey.Agent) {
        throw new InkadeError("VALIDATION_ERROR", `Field "${field.key}" is required for agents`);
      }
      continue;
    }
    if (!validateFieldValue(field, value)) {
      throw new InkadeError("VALIDATION_ERROR", `Field "${field.key}" has an invalid value`);
    }
  }
}

/** Authorizes a post-alias `coverBlobId` via `assertCanBindExistingAttachment`. */
export async function assertAuthorizedSyncCoverBlob(
  kernel: InkadeDbKernel,
  principal: Principal,
  coverBlobId: AttachmentId | null | undefined,
  allSpaces: readonly Space[],
): Promise<void> {
  if (!coverBlobId) return;
  await assertAuthorizedCoverBlob(kernel, principal, coverBlobId, allSpaces);
}
