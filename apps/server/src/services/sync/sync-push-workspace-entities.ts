import {
  ID_PREFIXES,
  InkadeError,
  isBuiltinSeedSpaceId,
  isSystemSpaceId,
  normalizeTagKey,
  TOKEN_PERMISSIONS,
  type CreateDocumentTemplateInput,
  type CreateSavedViewInput,
  type EntityTypePattern,
  type UpdateSavedViewInput,
  CORE_ENTITY_TYPES,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import { normalizeSavedViewFilterTags } from "../saved-view-service.ts";
import {
  assertAdminPrincipal,
  assertScope,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import {
  assertSyncDeterministicId,
  assertVisibleThenScope,
} from "./sync-push-document-helpers.ts";
import type {
  SyncEntityHandlerDeps,
  SyncOpHandledResult,
  SyncWorkspaceEntityOp,
} from "./sync-push-entity-types.ts";
import type { Principal } from "../../types.ts";

type SpaceOp = Extract<SyncWorkspaceEntityOp, { entityType: "space" }>;

/** Resolves the workspace space list plus the target space (scope-checked by the caller). */
async function loadSpacesAndExisting(
  deps: SyncEntityHandlerDeps,
  workspaceId: Principal["workspaceId"],
  spaceId: string,
) {
  const spaces = await getAllWorkspaceSpaces(deps.kernel, workspaceId);
  return { spaces, existing: spaces.find((space) => space.id === spaceId) ?? null };
}

/** Validates the requested parent space (it must exist and be writable). */
function assertParentSpaceWritable(
  principal: Principal,
  spaces: Awaited<ReturnType<typeof getAllWorkspaceSpaces>>,
  parentId: string | null | undefined,
): void {
  if (parentId === undefined || parentId === null) return;
  const parentSpace = spaces.find((space) => space.id === parentId);
  if (
    !parentSpace ||
    !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: parentSpace.id }, spaces)
  ) {
    throw new InkadeError("NOT_FOUND", `Parent space not found: ${parentId}`);
  }
  assertScope(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: parentSpace.id }, spaces);
}

/** Creates a brand-new space entity (`space` upsert with an unknown id). */
async function createSpaceFromOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SpaceOp, { op: "object.upsert" }>,
  spaces: Awaited<ReturnType<typeof getAllWorkspaceSpaces>>,
): Promise<SyncOpHandledResult> {
  if (!isSystemSpaceId(op.entityId) && !isBuiltinSeedSpaceId(op.entityId)) {
    assertSyncDeterministicId(ID_PREFIXES.space, op.entityId, "space.upsert");
  }
  if (op.payload.parentId !== undefined && op.payload.parentId !== null) {
    assertParentSpaceWritable(principal, spaces, op.payload.parentId);
  } else {
    assertScope(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: null }, spaces);
  }
  if (!op.payload.name) {
    throw new InkadeError("VALIDATION_ERROR", "Space name is required when creating a space");
  }
  const createInput = {
    name: op.payload.name,
    parentId: op.payload.parentId ?? null,
    ...(op.payload.slug !== undefined ? { slug: op.payload.slug } : {}),
    ...(op.payload.icon ? { icon: op.payload.icon } : {}),
    ...(op.payload.color ? { color: op.payload.color } : {}),
    ...(op.payload.defaultKind ? { defaultKind: op.payload.defaultKind } : {}),
    ...(op.payload.sortOrder !== undefined ? { sortOrder: op.payload.sortOrder } : {}),
  };
  const created = await deps.kernel.workspaceAuth.createSpace(principal.workspaceId, createInput, {
    id: op.entityId,
  });
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: created.id, entity: created, mutated: true };
}

export async function handleSpaceUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SpaceOp, { op: "object.upsert" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const { spaces, existing } = await loadSpacesAndExisting(deps, workspaceId, op.entityId);
  if (!existing) return createSpaceFromOp(deps, principal, op, spaces);

  assertVisibleThenScope(
    principal,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: existing.id },
    spaces,
    `Space not found: ${existing.id}`,
  );
  assertParentSpaceWritable(principal, spaces, op.payload.parentId);
  const updated = await deps.kernel.workspaceAuth.updateSpace(workspaceId, existing.id, op.payload);
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: updated.id, entity: updated, mutated: true };
}

export async function handleSpaceArchive(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SpaceOp, { op: "object.lifecycle" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const { spaces, existing } = await loadSpacesAndExisting(deps, workspaceId, op.entityId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Space not found: ${op.entityId}`);
  }
  assertVisibleThenScope(
    principal,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: existing.id },
    spaces,
    `Space not found: ${existing.id}`,
  );

  if (op.transitionParams?.archived === false) {
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: existing.id,
      entity: existing,
      ...(existing.archivedAt !== null
        ? { warnings: ["Space unarchive is not supported; space remains archived"] }
        : {}),
      mutated: false,
    };
  }
  if (existing.archivedAt !== null) {
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, entity: existing, mutated: false };
  }
  const updated = await deps.kernel.workspaceAuth.archiveSpace(workspaceId, existing.id);
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: updated.id, entity: updated, mutated: true };
}

export async function handleSpaceDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SpaceOp, { op: "object.lifecycle" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const { spaces, existing } = await loadSpacesAndExisting(deps, workspaceId, op.entityId);
  if (!existing) {
    assertVisibleThenScope(
      principal,
      "hard_delete",
      { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: op.entityId },
      spaces,
      `Space not found: ${op.entityId}`,
    );
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId, mutated: false };
  }
  assertVisibleThenScope(
    principal,
    "hard_delete",
    { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: existing.id },
    spaces,
    `Space not found: ${existing.id}`,
  );
  const deleted = await deps.kernel.workspaceAuth.deleteSpaceIfEmpty(workspaceId, existing.id);
  if (!deleted) throw new InkadeError("CONFLICT", `Space ${existing.id} is not empty`);
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, mutated: true };
}

export async function handleDocumentTemplateUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkspaceEntityOp, { op: "object.upsert"; entityType: "document_template" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.kernel, workspaceId);
  assertAdminPrincipal(principal, spaces);

  const existing = await deps.kernel.workspaceAuth.getDocumentTemplateById(workspaceId, op.entityId);
  if (existing) {
    const updated = await deps.kernel.workspaceAuth.updateDocumentTemplate(
      workspaceId,
      existing.id,
      op.payload,
    );
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: updated.id, entity: updated, mutated: true };
  }
  assertSyncDeterministicId(ID_PREFIXES.template, op.entityId, "document_template.upsert");
  if (!op.payload.name || !op.payload.kind) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Template name and kind are required when creating a template",
    );
  }
  const createInput: CreateDocumentTemplateInput = {
    name: op.payload.name,
    kind: op.payload.kind,
    ...(op.payload.description !== undefined ? { description: op.payload.description } : {}),
    ...(op.payload.contentMarkdown !== undefined
      ? { contentMarkdown: op.payload.contentMarkdown }
      : {}),
    ...(op.payload.isDefaultDaily !== undefined ? { isDefaultDaily: op.payload.isDefaultDaily } : {}),
  };
  const created = await deps.kernel.workspaceAuth.createDocumentTemplate(workspaceId, createInput, {
    id: op.entityId,
  });
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: created.id, entity: created, mutated: true };
}

export async function handleDocumentTemplateDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkspaceEntityOp, { op: "object.lifecycle"; entityType: "document_template" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.kernel, workspaceId);
  assertAdminPrincipal(principal, spaces);

  const existing = await deps.kernel.workspaceAuth.getDocumentTemplateById(workspaceId, op.entityId);
  if (!existing) return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId, mutated: false };
  await deps.kernel.workspaceAuth.deleteDocumentTemplate(workspaceId, existing.id);
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, mutated: true };
}

function normalizeSortRules(
  rules:
    | readonly { readonly field: string; readonly dir?: "asc" | "desc" | undefined }[]
    | null
    | undefined,
): { field: string; dir: "asc" | "desc" }[] | null | undefined {
  if (rules === undefined || rules === null) return rules;
  return rules.map((rule) => ({ field: rule.field, dir: rule.dir ?? "desc" }));
}

/** Projects the wire patch onto an `UpdateSavedViewInput` (only the present keys). */
function buildSavedViewUpdateInput(
  input: Extract<SyncWorkspaceEntityOp, { op: "object.upsert"; entityType: "saved_view" }>["payload"],
): UpdateSavedViewInput {
  return {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
    ...(input.color !== undefined ? { color: input.color } : {}),
    ...(input.filter !== undefined ? { filter: normalizeSavedViewFilterTags(input.filter) } : {}),
    ...(input.displayMode !== undefined ? { displayMode: input.displayMode } : {}),
    ...(input.groupByField !== undefined ? { groupByField: input.groupByField } : {}),
    ...(input.visibleColumns !== undefined
      ? { visibleColumns: [...(input.visibleColumns ?? [])] }
      : {}),
    ...(input.columnWidths !== undefined ? { columnWidths: input.columnWidths } : {}),
    ...(input.sortRules !== undefined ? { sortRules: normalizeSortRules(input.sortRules) } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
  };
}

/** Projects the wire patch onto a `CreateSavedViewInput` (defaults applied). */
function buildSavedViewCreateInput(
  input: Extract<SyncWorkspaceEntityOp, { op: "object.upsert"; entityType: "saved_view" }>["payload"],
  name: string,
): CreateSavedViewInput {
  return {
    name,
    ...(input.icon ? { icon: input.icon } : {}),
    ...(input.color ? { color: input.color } : {}),
    filter: normalizeSavedViewFilterTags(input.filter ?? {}),
    ...(input.displayMode !== undefined ? { displayMode: input.displayMode } : {}),
    ...(input.groupByField !== undefined ? { groupByField: input.groupByField } : {}),
    ...(input.visibleColumns !== undefined && input.visibleColumns !== null
      ? { visibleColumns: [...input.visibleColumns] }
      : input.visibleColumns === null
        ? { visibleColumns: null }
        : {}),
    ...(input.columnWidths !== undefined ? { columnWidths: input.columnWidths } : {}),
    ...(input.sortRules !== undefined ? { sortRules: normalizeSortRules(input.sortRules) } : {}),
    ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
  };
}

export async function handleSavedViewUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkspaceEntityOp, { op: "object.upsert"; entityType: "saved_view" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.kernel, workspaceId);
  assertAdminPrincipal(principal, spaces);

  const existing = await deps.kernel.object.getSavedViewById(workspaceId, op.entityId);
  if (existing) {
    const updated = await deps.kernel.object.updateSavedView(
      workspaceId,
      existing.id,
      buildSavedViewUpdateInput(op.payload),
    );
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: updated.id, entity: updated, mutated: true };
  }
  assertSyncDeterministicId(ID_PREFIXES.savedView, op.entityId, "saved_view.upsert");
  if (!op.payload.name) {
    throw new InkadeError("VALIDATION_ERROR", "Saved view name is required when creating a view");
  }
  const created = await deps.kernel.object.createSavedView(
    workspaceId,
    buildSavedViewCreateInput(op.payload, op.payload.name),
    { id: op.entityId },
  );
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: created.id, entity: created, mutated: true };
}

export async function handleSavedViewDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkspaceEntityOp, { op: "object.lifecycle"; entityType: "saved_view" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.kernel, workspaceId);
  assertAdminPrincipal(principal, spaces);

  const existing = await deps.kernel.object.getSavedViewById(workspaceId, op.entityId);
  if (!existing) return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId, mutated: false };
  await deps.kernel.object.deleteSavedView(workspaceId, existing.id);
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, mutated: true };
}

/** Preferences are writable only by the principal that owns them. */
export async function handlePreferencesPatch(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkspaceEntityOp, { op: "object.patch"; entityType: "user_preferences" }>,
): Promise<SyncOpHandledResult> {
  const callerKey = resolvePrincipalActorKey(principal);
  if (op.entityId !== callerKey) {
    throw new InkadeError(
      "FORBIDDEN",
      `Cannot patch preferences for another principal: ${op.entityId}`,
    );
  }
  const saved = await deps.kernel.workspaceAuth.upsertUserPreferences(
    principal.workspaceId,
    callerKey,
    op.patch,
  );
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: callerKey, entity: saved, mutated: true };
}

function assertTagInAllowlist(principal: Principal, tagKey: string): void {
  const allowlist = principal.scope.tagAllowlist;
  if (allowlist === undefined) return;
  const normalizedKey = normalizeTagKey(tagKey);
  if (!allowlist.some((pattern) => normalizeTagKey(pattern) === normalizedKey)) {
    throw new InkadeError("FORBIDDEN", `Token tagAllowlist does not allow tag "${tagKey}"`);
  }
}

export async function handleWorkspaceTagUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkspaceEntityOp, { op: "object.upsert"; entityType: "workspace_tag" }>,
): Promise<SyncOpHandledResult> {
  const perm = principal.scope.permission;
  if (perm !== TOKEN_PERMISSIONS.byKey.Write && perm !== TOKEN_PERMISSIONS.byKey.Admin) {
    throw new InkadeError("FORBIDDEN", `Permission "${perm}" does not allow this sync operation`);
  }
  const sourceTag = normalizeTagKey(op.entityId);
  if (!sourceTag) {
    throw new InkadeError("VALIDATION_ERROR", "Tag key must not be empty");
  }
  assertTagInAllowlist(principal, sourceTag);

  const payload = op.payload;
  const metaPatch = {
    ...(payload.displayName !== undefined ? { displayName: payload.displayName } : {}),
    ...(payload.color !== undefined ? { color: payload.color } : {}),
    ...(payload.icon !== undefined ? { icon: payload.icon } : {}),
    ...(payload.description !== undefined ? { description: payload.description } : {}),
  };

  const rawTargetTag = payload.renameTo ?? payload.mergeInto;
  let targetTag = sourceTag;
  if (rawTargetTag !== undefined) {
    targetTag = normalizeTagKey(rawTargetTag);
    if (!targetTag) {
      throw new InkadeError("VALIDATION_ERROR", "Target tag key must not be empty");
    }
  }
  if (targetTag !== sourceTag) {
    assertTagInAllowlist(principal, targetTag);
    const spaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
    const filter = buildScopeFilter(principal, spaces);
    if (filter.isEmpty) {
      throw new InkadeError("FORBIDDEN", "Token scope cannot mutate workspace entities");
    }
    const entityTypes: readonly EntityTypePattern[] = ["*"];
    const [outOfScopeSource, outOfScopeTarget] = await Promise.all([
      deps.kernel.object.countOutOfScopeTaggedEntities(principal.workspaceId, sourceTag, entityTypes, filter),
      deps.kernel.object.countOutOfScopeTaggedEntities(principal.workspaceId, targetTag, entityTypes, filter),
    ]);
    if (outOfScopeSource > 0 || outOfScopeTarget > 0) {
      throw new InkadeError("FORBIDDEN", "Tag rename/merge affects entities outside token scope");
    }
    const res = await deps.kernel.object.renameOrMergeTag(
      principal.workspaceId,
      sourceTag,
      targetTag,
      metaPatch,
    );
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: res.tag.tagKey,
      entity: res.tag,
      mutated: true,
    };
  }

  const meta = await deps.kernel.object.upsertTagMeta(principal.workspaceId, sourceTag, metaPatch);
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: meta.tagKey,
    entity: meta,
    mutated: true,
  };
}
