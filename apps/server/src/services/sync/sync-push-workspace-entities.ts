import {
  ID_PREFIXES,
  InkadeError,
  isBuiltinSeedSpaceId,
  isSystemSpaceId,
  type CreateDocumentTemplateInput,
  type CreateSavedViewInput,
  type UpdateSavedViewInput,
} from "@inkade/core";
import {
  assertAdminPrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import { assertSyncDeterministicId, type SyncOpHandledResult } from "./sync-push-document.ts";
import type { SyncEntityHandlerDeps, SyncEntityOp } from "./sync-push-entity-types.ts";
import type { Principal } from "../../types.ts";

type SpaceOp = Extract<SyncEntityOp, { kind: "space.upsert" | "space.archive" | "space.delete" }>;

/** Resolves the workspace space list plus the target space (scope-checked by the caller). */
async function loadSpacesAndExisting(
  deps: SyncEntityHandlerDeps,
  workspaceId: Principal["workspaceId"],
  spaceId: string,
) {
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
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
  if (!parentSpace) {
    throw new InkadeError("NOT_FOUND", `Parent space not found: ${parentId}`);
  }
  assertScope(principal.scope, "write", { spaceId: parentSpace.id }, spaces);
}

/** Creates a brand-new space entity (`space.upsert` with an unknown id). */
async function createSpaceFromOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SpaceOp, { kind: "space.upsert" }>,
  spaces: Awaited<ReturnType<typeof getAllWorkspaceSpaces>>,
): Promise<SyncOpHandledResult> {
  if (!isSystemSpaceId(op.entityId) && !isBuiltinSeedSpaceId(op.entityId)) {
    assertSyncDeterministicId(ID_PREFIXES.space, op.entityId, "space.upsert");
  }
  if (op.input.parentId !== undefined && op.input.parentId !== null) {
    assertParentSpaceWritable(principal, spaces, op.input.parentId);
  } else {
    assertScope(principal.scope, "write", { spaceId: "*", resourceType: "space" }, spaces);
  }
  if (!op.input.name) {
    throw new InkadeError("VALIDATION_ERROR", "Space name is required when creating a space");
  }
  const createInput = {
    name: op.input.name,
    parentId: op.input.parentId ?? null,
    ...(op.input.slug !== undefined ? { slug: op.input.slug } : {}),
    ...(op.input.icon ? { icon: op.input.icon } : {}),
    ...(op.input.color ? { color: op.input.color } : {}),
    ...(op.input.defaultKind ? { defaultKind: op.input.defaultKind } : {}),
    ...(op.input.sortOrder !== undefined ? { sortOrder: op.input.sortOrder } : {}),
  };
  const created = await deps.spaceRepo.createSpace(principal.workspaceId, createInput, {
    id: op.entityId,
  });
  return { status: "applied", canonicalEntityId: created.id, entity: created, mutated: true };
}

export async function handleSpaceUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "space.upsert" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const { spaces, existing } = await loadSpacesAndExisting(deps, workspaceId, op.entityId);
  if (!existing) return createSpaceFromOp(deps, principal, op, spaces);

  assertScope(principal.scope, "write", { spaceId: existing.id }, spaces);
  assertParentSpaceWritable(principal, spaces, op.input.parentId);
  const updated = await deps.spaceRepo.updateSpace(workspaceId, existing.id, op.input);
  return { status: "applied", canonicalEntityId: updated.id, entity: updated, mutated: true };
}

export async function handleSpaceArchive(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "space.archive" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const { spaces, existing } = await loadSpacesAndExisting(deps, workspaceId, op.entityId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Space not found: ${op.entityId}`);
  }
  assertScope(principal.scope, "write", { spaceId: existing.id }, spaces);

  if (!op.archived) {
    return {
      status: "applied",
      canonicalEntityId: existing.id,
      entity: existing,
      ...(existing.archivedAt !== null
        ? { warnings: ["Space unarchive is not supported; space remains archived"] }
        : {}),
      mutated: false,
    };
  }
  if (existing.archivedAt !== null) {
    return { status: "applied", canonicalEntityId: existing.id, entity: existing, mutated: false };
  }
  const updated = await deps.spaceRepo.archiveSpace(workspaceId, existing.id);
  return { status: "applied", canonicalEntityId: updated.id, entity: updated, mutated: true };
}

export async function handleSpaceDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "space.delete" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const { spaces, existing } = await loadSpacesAndExisting(deps, workspaceId, op.entityId);
  if (!existing) {
    assertScope(principal.scope, "hard_delete", { spaceId: op.entityId }, spaces);
    return { status: "applied", canonicalEntityId: op.entityId, mutated: false };
  }
  assertScope(principal.scope, "hard_delete", { spaceId: existing.id }, spaces);
  const deleted = await deps.spaceRepo.deleteSpaceIfEmpty(workspaceId, existing.id);
  if (!deleted) throw new InkadeError("CONFLICT", `Space ${existing.id} is not empty`);
  return { status: "applied", canonicalEntityId: existing.id, mutated: true };
}

export async function handleSpacePropertySchemaUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "space_property_schema.upsert" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(
    ID_PREFIXES.spacePropertySchema,
    op.entityId,
    "space_property_schema.upsert",
  );
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  if (op.spaceId) {
    if (!spaces.some((space) => space.id === op.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space not found: ${op.spaceId}`);
    }
    assertScope(principal.scope, "write", { spaceId: op.spaceId }, spaces);
  } else {
    assertAdminPrincipal(principal, spaces);
  }

  const existingByNaturalKey = await deps.propertySchemaRepo.getSpacePropertySchema(workspaceId, {
    spaceId: op.spaceId,
    templateId: op.templateId,
  });
  const normalizedFields = op.fields.map((field) => ({
    ...field,
    options: field.options ?? [],
    showInTable: field.showInTable ?? true,
    showInCard: field.showInCard ?? true,
    requiredByAgent: field.requiredByAgent ?? false,
  }));
  const saved = await deps.propertySchemaRepo.upsertSpacePropertySchema(
    workspaceId,
    { spaceId: op.spaceId, templateId: op.templateId, fields: normalizedFields },
    { id: existingByNaturalKey?.id ?? op.entityId },
  );
  return { status: "applied", canonicalEntityId: saved.id, entity: saved, mutated: true };
}

export async function handleDocumentTemplateUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "document_template.upsert" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  assertAdminPrincipal(principal, spaces);

  const existing = await deps.workspaceRepo.getDocumentTemplateById(workspaceId, op.entityId);
  if (existing) {
    const updated = await deps.workspaceRepo.updateDocumentTemplate(
      workspaceId,
      existing.id,
      op.input,
    );
    return { status: "applied", canonicalEntityId: updated.id, entity: updated, mutated: true };
  }
  assertSyncDeterministicId(ID_PREFIXES.template, op.entityId, "document_template.upsert");
  if (!op.input.name || !op.input.kind) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Template name and kind are required when creating a template",
    );
  }
  const createInput: CreateDocumentTemplateInput = {
    name: op.input.name,
    kind: op.input.kind,
    ...(op.input.description !== undefined ? { description: op.input.description } : {}),
    ...(op.input.contentMarkdown !== undefined
      ? { contentMarkdown: op.input.contentMarkdown }
      : {}),
    ...(op.input.isDefaultDaily !== undefined ? { isDefaultDaily: op.input.isDefaultDaily } : {}),
  };
  const created = await deps.workspaceRepo.createDocumentTemplate(workspaceId, createInput, {
    id: op.entityId,
  });
  return { status: "applied", canonicalEntityId: created.id, entity: created, mutated: true };
}

export async function handleDocumentTemplateDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "document_template.delete" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  assertAdminPrincipal(principal, spaces);

  const existing = await deps.workspaceRepo.getDocumentTemplateById(workspaceId, op.entityId);
  if (!existing) return { status: "applied", canonicalEntityId: op.entityId, mutated: false };
  await deps.workspaceRepo.deleteDocumentTemplate(workspaceId, existing.id);
  return { status: "applied", canonicalEntityId: existing.id, mutated: true };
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
  input: Extract<SyncEntityOp, { kind: "saved_view.upsert" }>["input"],
): UpdateSavedViewInput {
  return {
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
    ...(input.color !== undefined ? { color: input.color } : {}),
    ...(input.filter !== undefined ? { filter: input.filter } : {}),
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
  input: Extract<SyncEntityOp, { kind: "saved_view.upsert" }>["input"],
  name: string,
): CreateSavedViewInput {
  return {
    name,
    ...(input.icon ? { icon: input.icon } : {}),
    ...(input.color ? { color: input.color } : {}),
    filter: input.filter ?? {},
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
  op: Extract<SyncEntityOp, { kind: "saved_view.upsert" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  assertAdminPrincipal(principal, spaces);

  const existing = await deps.workspaceRepo.getSavedViewById(workspaceId, op.entityId);
  if (existing) {
    const updated = await deps.workspaceRepo.updateSavedView(
      workspaceId,
      existing.id,
      buildSavedViewUpdateInput(op.input),
    );
    return { status: "applied", canonicalEntityId: updated.id, entity: updated, mutated: true };
  }
  assertSyncDeterministicId(ID_PREFIXES.savedView, op.entityId, "saved_view.upsert");
  if (!op.input.name) {
    throw new InkadeError("VALIDATION_ERROR", "Saved view name is required when creating a view");
  }
  const created = await deps.workspaceRepo.createSavedView(
    workspaceId,
    buildSavedViewCreateInput(op.input, op.input.name),
    { id: op.entityId },
  );
  return { status: "applied", canonicalEntityId: created.id, entity: created, mutated: true };
}

export async function handleSavedViewDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "saved_view.delete" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  assertAdminPrincipal(principal, spaces);

  const existing = await deps.workspaceRepo.getSavedViewById(workspaceId, op.entityId);
  if (!existing) return { status: "applied", canonicalEntityId: op.entityId, mutated: false };
  await deps.workspaceRepo.deleteSavedView(workspaceId, existing.id);
  return { status: "applied", canonicalEntityId: existing.id, mutated: true };
}

/** Preferences are writable only by the principal that owns them. */
export async function handlePreferencesPatch(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "preferences.patch" }>,
): Promise<SyncOpHandledResult> {
  const callerKey = resolvePrincipalActorKey(principal);
  if (op.entityId !== callerKey) {
    throw new InkadeError(
      "FORBIDDEN",
      `Cannot patch preferences for another principal: ${op.entityId}`,
    );
  }
  const saved = await deps.preferencesRepo.upsertUserPreferences(
    principal.workspaceId,
    callerKey,
    op.patch,
  );
  return { status: "applied", canonicalEntityId: callerKey, entity: saved, mutated: true };
}
