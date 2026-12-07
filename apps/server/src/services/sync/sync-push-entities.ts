import {
  type CreateDocumentTemplateInput,
  type CreateSavedViewInput,
  type CreateSpaceInput,
  type DocumentId,
  type OutlineNode,
  type OutlineNodeId,
  type PdfAnnotation,
  type SyncMutationOp,
  type UpdateSavedViewInput,
  ID_PREFIXES,
  InkadeError,
  buildPdfCitationUri,
  createNormalizedTextIndex,
  isBuiltinSeedSpaceId,
  isSystemSpaceId,
  markdownToPlainText,
} from "@inkade/core";
import type {
  AttachmentRepo,
  DocumentRepo,
  OutlineRepo,
  PreferencesRepo,
  PropertySchemaRepo,
  RevisionLinkRepo,
  SpaceRepo,
  WorkspaceRepo,
} from "@inkade/db";
import type { Principal } from "../../types.ts";
import {
  assertAdminPrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import {
  type SyncOpHandledResult,
  assertDocumentScopeAccess,
  assertSyncDeterministicId,
  isHighlightMatchedInText,
  resolveSyncActorMeta,
} from "./sync-push-document.ts";

export interface SyncEntityHandlerDeps {
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionLinkRepo: RevisionLinkRepo;
  readonly propertySchemaRepo: PropertySchemaRepo;
  readonly workspaceRepo: WorkspaceRepo;
  readonly preferencesRepo: PreferencesRepo;
  readonly attachmentRepo: AttachmentRepo;
}

export type SyncEntityOp = Extract<
  SyncMutationOp,
  {
    kind:
      | "highlight.create"
      | "highlight.patch"
      | "highlight.delete"
      | "highlight_comment.create"
      | "highlight_comment.delete"
      | "space.upsert"
      | "space.archive"
      | "space.delete"
      | "space_property_schema.upsert"
      | "document_template.upsert"
      | "document_template.delete"
      | "saved_view.upsert"
      | "saved_view.delete"
      | "preferences.patch"
      | "pdf_annotation.upsert"
      | "pdf_annotation.delete";
  }
>;

async function handleHighlightCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "highlight.create" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(ID_PREFIXES.highlight, op.entityId, "highlight.create");

  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.documentId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.documentId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "write");

  const existing = await deps.revisionLinkRepo.getDocumentHighlightById(workspaceId, op.entityId);
  if (existing) {
    if (existing.documentId !== doc.id) {
      throw new InkadeError(
        "CONFLICT",
        `Highlight "${op.entityId}" already belongs to another document`,
      );
    }
    return {
      status: "applied",
      canonicalEntityId: existing.id,
      canonicalDocumentId: doc.id,
      entity: existing,
      mutated: false,
    };
  }

  let isOrphaned = false;
  if (doc.version > op.baseDocVersion) {
    const index = createNormalizedTextIndex(doc.contentText);
    const matched = isHighlightMatchedInText(index, {
      quote: op.input.quote,
      prefixContext: op.input.prefixContext ?? "",
      suffixContext: op.input.suffixContext ?? "",
    });
    isOrphaned = !matched;
  }

  let created = await deps.revisionLinkRepo.createDocumentHighlight(
    workspaceId,
    doc.id,
    op.input,
    { id: op.entityId },
  );
  if (isOrphaned) {
    created = await deps.revisionLinkRepo.updateDocumentHighlight(workspaceId, created.id, {
      anchorStatus: "orphaned",
    });
  }

  return {
    status: "applied",
    canonicalEntityId: created.id,
    canonicalDocumentId: doc.id,
    entity: created,
    mutated: true,
  };
}

async function handleHighlightPatch(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "highlight.patch" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const targetDoc = await deps.documentRepo.getDocumentById(workspaceId, op.documentId);
  if (!targetDoc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.documentId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, targetDoc, "write");

  const existing = await deps.revisionLinkRepo.getDocumentHighlightById(workspaceId, op.entityId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Highlight not found: ${op.entityId}`);
  }
  if (existing.documentId !== targetDoc.id) {
    throw new InkadeError(
      "FORBIDDEN",
      `Highlight ${op.entityId} does not belong to document ${targetDoc.id}`,
    );
  }
  const doc = targetDoc;

  let updated = existing;
  if (op.patch.color !== undefined || op.patch.noteMarkdown !== undefined) {
    updated = await deps.revisionLinkRepo.updateDocumentHighlight(workspaceId, existing.id, {
      ...(op.patch.color !== undefined ? { color: op.patch.color } : {}),
      ...(op.patch.noteMarkdown !== undefined ? { noteMarkdown: op.patch.noteMarkdown } : {}),
    });
  }
  if (op.patch.status !== undefined) {
    const { actorType } = resolveSyncActorMeta(principal);
    updated = await deps.revisionLinkRepo.updateHighlightStatus(workspaceId, existing.id, {
      status: op.patch.status,
      resolvedAt: op.patch.status === "resolved" ? new Date().toISOString() : null,
      resolvedByType: op.patch.status === "resolved" ? actorType : null,
    });
  }

  return {
    status: "applied",
    canonicalEntityId: updated.id,
    canonicalDocumentId: doc.id,
    entity: updated,
    mutated: true,
  };
}

async function handleHighlightDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "highlight.delete" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.documentId);
  if (doc) {
    await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "write");
  } else if (principal.scope.permission === "read") {
    throw new InkadeError("FORBIDDEN", "Read-only principal cannot delete highlights");
  }

  const existing = await deps.revisionLinkRepo.getDocumentHighlightById(workspaceId, op.entityId);
  if (!existing) {
    return {
      status: "applied",
      canonicalEntityId: op.entityId,
      canonicalDocumentId: op.documentId,
      mutated: false,
    };
  }
  if (!doc || existing.documentId !== doc.id) {
    throw new InkadeError(
      "FORBIDDEN",
      `Highlight ${op.entityId} does not belong to target document`,
    );
  }
  await deps.revisionLinkRepo.deleteDocumentHighlight(workspaceId, existing.id);
  return {
    status: "applied",
    canonicalEntityId: existing.id,
    canonicalDocumentId: existing.documentId,
    mutated: true,
  };
}

async function handleHighlightCommentCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "highlight_comment.create" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(
    ID_PREFIXES.highlightComment,
    op.entityId,
    "highlight_comment.create",
  );

  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.documentId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.documentId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "write");

  const highlight = await deps.revisionLinkRepo.getDocumentHighlightById(
    workspaceId,
    op.highlightId,
  );
  if (!highlight) {
    throw new InkadeError("NOT_FOUND", `Highlight not found: ${op.highlightId}`);
  }
  if (highlight.documentId !== doc.id) {
    throw new InkadeError(
      "FORBIDDEN",
      `Highlight ${op.highlightId} does not belong to document ${doc.id}`,
    );
  }

  const existingComments = await deps.revisionLinkRepo.listHighlightComments(
    workspaceId,
    highlight.id,
  );
  const dup = existingComments.find((c) => c.id === op.entityId);
  if (dup) {
    return {
      status: "applied",
      canonicalEntityId: dup.id,
      canonicalDocumentId: doc.id,
      entity: dup,
      mutated: false,
    };
  }

  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const authorName = principal.kind === "token" ? principal.tokenName : actorId;
  const created = await deps.revisionLinkRepo.createHighlightComment(workspaceId, {
    id: op.entityId,
    highlightId: highlight.id,
    documentId: doc.id,
    authorType: actorType,
    authorId: actorId,
    authorName,
    bodyMarkdown: op.bodyMarkdown,
  });

  return {
    status: "applied",
    canonicalEntityId: created.id,
    canonicalDocumentId: doc.id,
    entity: created,
    mutated: true,
  };
}

async function handleHighlightCommentDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "highlight_comment.delete" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.documentId);
  if (doc) {
    await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "write");
  } else if (principal.scope.permission === "read") {
    throw new InkadeError("FORBIDDEN", "Read-only principal cannot delete highlight comments");
  }

  const highlight = await deps.revisionLinkRepo.getDocumentHighlightById(
    workspaceId,
    op.highlightId,
  );
  if (highlight && (!doc || highlight.documentId !== doc.id)) {
    throw new InkadeError(
      "FORBIDDEN",
      `Highlight ${op.highlightId} does not belong to target document`,
    );
  }

  const comments = await deps.revisionLinkRepo.listHighlightComments(workspaceId, op.highlightId);
  const target = comments.find((c) => c.id === op.entityId);
  if (!target) {
    return {
      status: "applied",
      canonicalEntityId: op.entityId,
      canonicalDocumentId: op.documentId,
      mutated: false,
    };
  }
  if (
    !doc ||
    !highlight ||
    target.highlightId !== highlight.id ||
    target.documentId !== doc.id
  ) {
    throw new InkadeError(
      "FORBIDDEN",
      `Highlight comment ${op.entityId} does not belong to target document`,
    );
  }
  await deps.revisionLinkRepo.deleteHighlightComment(workspaceId, target.id);
  return {
    status: "applied",
    canonicalEntityId: target.id,
    canonicalDocumentId: doc.id,
    mutated: true,
  };
}

async function handleSpaceUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "space.upsert" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  const existing = spaces.find((s) => s.id === op.entityId) ?? null;

  if (!existing) {
    if (!isSystemSpaceId(op.entityId) && !isBuiltinSeedSpaceId(op.entityId)) {
      assertSyncDeterministicId(ID_PREFIXES.space, op.entityId, "space.upsert");
    }
    if (op.input.parentId !== undefined && op.input.parentId !== null) {
      const parentSpace = spaces.find((s) => s.id === op.input.parentId);
      if (!parentSpace) {
        throw new InkadeError("NOT_FOUND", `Parent space not found: ${op.input.parentId}`);
      }
      assertScope(principal.scope, "write", { spaceId: parentSpace.id }, spaces);
    } else {
      assertScope(principal.scope, "write", { spaceId: "*", resourceType: "space" }, spaces);
    }

    if (!op.input.name) {
      throw new InkadeError("VALIDATION_ERROR", "Space name is required when creating a space");
    }

    const createInput: CreateSpaceInput = {
      name: op.input.name,
      parentId: op.input.parentId ?? null,
      ...(op.input.slug !== undefined ? { slug: op.input.slug } : {}),
      ...(op.input.icon ? { icon: op.input.icon } : {}),
      ...(op.input.color ? { color: op.input.color } : {}),
      ...(op.input.defaultKind ? { defaultKind: op.input.defaultKind } : {}),
      ...(op.input.sortOrder !== undefined ? { sortOrder: op.input.sortOrder } : {}),
    };
    const created = await deps.spaceRepo.createSpace(workspaceId, createInput, {
      id: op.entityId,
    });
    return {
      status: "applied",
      canonicalEntityId: created.id,
      entity: created,
      mutated: true,
    };
  }

  assertScope(principal.scope, "write", { spaceId: existing.id }, spaces);
  if (op.input.parentId !== undefined && op.input.parentId !== null) {
    const parentSpace = spaces.find((s) => s.id === op.input.parentId);
    if (!parentSpace) {
      throw new InkadeError("NOT_FOUND", `Parent space not found: ${op.input.parentId}`);
    }
    assertScope(principal.scope, "write", { spaceId: parentSpace.id }, spaces);
  }

  const updated = await deps.spaceRepo.updateSpace(workspaceId, existing.id, op.input);
  return {
    status: "applied",
    canonicalEntityId: updated.id,
    entity: updated,
    mutated: true,
  };
}

async function handleSpaceArchive(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "space.archive" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  const existing = spaces.find((s) => s.id === op.entityId);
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
    return {
      status: "applied",
      canonicalEntityId: existing.id,
      entity: existing,
      mutated: false,
    };
  }

  const updated = await deps.spaceRepo.archiveSpace(workspaceId, existing.id);
  return {
    status: "applied",
    canonicalEntityId: updated.id,
    entity: updated,
    mutated: true,
  };
}

async function handleSpaceDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "space.delete" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  const existing = spaces.find((s) => s.id === op.entityId);
  if (!existing) {
    assertScope(principal.scope, "hard_delete", { spaceId: op.entityId }, spaces);
    return {
      status: "applied",
      canonicalEntityId: op.entityId,
      mutated: false,
    };
  }
  assertScope(principal.scope, "hard_delete", { spaceId: existing.id }, spaces);
  const deleted = await deps.spaceRepo.deleteSpaceIfEmpty(workspaceId, existing.id);
  if (!deleted) {
    throw new InkadeError("CONFLICT", `Space ${existing.id} is not empty`);
  }
  return {
    status: "applied",
    canonicalEntityId: existing.id,
    mutated: true,
  };
}

async function handleSpacePropertySchemaUpsert(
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
    const spaceExists = spaces.some((s) => s.id === op.spaceId);
    if (!spaceExists) {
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
    {
      spaceId: op.spaceId,
      templateId: op.templateId,
      fields: normalizedFields,
    },
    { id: existingByNaturalKey?.id ?? op.entityId },
  );

  return {
    status: "applied",
    canonicalEntityId: saved.id,
    entity: saved,
    mutated: true,
  };
}

async function handleDocumentTemplateUpsert(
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
    return {
      status: "applied",
      canonicalEntityId: updated.id,
      entity: updated,
      mutated: true,
    };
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
  return {
    status: "applied",
    canonicalEntityId: created.id,
    entity: created,
    mutated: true,
  };
}

async function handleDocumentTemplateDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "document_template.delete" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  assertAdminPrincipal(principal, spaces);

  const existing = await deps.workspaceRepo.getDocumentTemplateById(workspaceId, op.entityId);
  if (!existing) {
    return {
      status: "applied",
      canonicalEntityId: op.entityId,
      mutated: false,
    };
  }
  await deps.workspaceRepo.deleteDocumentTemplate(workspaceId, existing.id);
  return {
    status: "applied",
    canonicalEntityId: existing.id,
    mutated: true,
  };
}

function normalizeSortRules(
  rules: readonly { readonly field: string; readonly dir?: "asc" | "desc" | undefined }[] | null | undefined,
): { field: string; dir: "asc" | "desc" }[] | null | undefined {
  if (rules === undefined || rules === null) {
    return rules;
  }
  return rules.map((r) => ({ field: r.field, dir: r.dir ?? "desc" }));
}

async function handleSavedViewUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "saved_view.upsert" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  assertAdminPrincipal(principal, spaces);

  const existing = await deps.workspaceRepo.getSavedViewById(workspaceId, op.entityId);
  if (existing) {
    const updateInput: UpdateSavedViewInput = {
      ...(op.input.name !== undefined ? { name: op.input.name } : {}),
      ...(op.input.icon !== undefined ? { icon: op.input.icon } : {}),
      ...(op.input.color !== undefined ? { color: op.input.color } : {}),
      ...(op.input.filter !== undefined ? { filter: op.input.filter } : {}),
      ...(op.input.displayMode !== undefined ? { displayMode: op.input.displayMode } : {}),
      ...(op.input.groupByField !== undefined ? { groupByField: op.input.groupByField } : {}),
      ...(op.input.visibleColumns !== undefined
        ? { visibleColumns: [...(op.input.visibleColumns ?? [])] }
        : {}),
      ...(op.input.columnWidths !== undefined ? { columnWidths: op.input.columnWidths } : {}),
      ...(op.input.sortRules !== undefined
        ? { sortRules: normalizeSortRules(op.input.sortRules) }
        : {}),
      ...(op.input.sortOrder !== undefined ? { sortOrder: op.input.sortOrder } : {}),
    };
    const updated = await deps.workspaceRepo.updateSavedView(
      workspaceId,
      existing.id,
      updateInput,
    );
    return {
      status: "applied",
      canonicalEntityId: updated.id,
      entity: updated,
      mutated: true,
    };
  }

  assertSyncDeterministicId(ID_PREFIXES.savedView, op.entityId, "saved_view.upsert");
  if (!op.input.name) {
    throw new InkadeError("VALIDATION_ERROR", "Saved view name is required when creating a view");
  }
  const createInput: CreateSavedViewInput = {
    name: op.input.name,
    ...(op.input.icon ? { icon: op.input.icon } : {}),
    ...(op.input.color ? { color: op.input.color } : {}),
    filter: op.input.filter ?? {},
    ...(op.input.displayMode !== undefined ? { displayMode: op.input.displayMode } : {}),
    ...(op.input.groupByField !== undefined ? { groupByField: op.input.groupByField } : {}),
    ...(op.input.visibleColumns !== undefined && op.input.visibleColumns !== null
      ? { visibleColumns: [...op.input.visibleColumns] }
      : op.input.visibleColumns === null
        ? { visibleColumns: null }
        : {}),
    ...(op.input.columnWidths !== undefined ? { columnWidths: op.input.columnWidths } : {}),
    ...(op.input.sortRules !== undefined
      ? { sortRules: normalizeSortRules(op.input.sortRules) }
      : {}),
    ...(op.input.sortOrder !== undefined ? { sortOrder: op.input.sortOrder } : {}),
  };
  const created = await deps.workspaceRepo.createSavedView(workspaceId, createInput, {
    id: op.entityId,
  });
  return {
    status: "applied",
    canonicalEntityId: created.id,
    entity: created,
    mutated: true,
  };
}

async function handleSavedViewDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "saved_view.delete" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, workspaceId);
  assertAdminPrincipal(principal, spaces);

  const existing = await deps.workspaceRepo.getSavedViewById(workspaceId, op.entityId);
  if (!existing) {
    return {
      status: "applied",
      canonicalEntityId: op.entityId,
      mutated: false,
    };
  }
  await deps.workspaceRepo.deleteSavedView(workspaceId, existing.id);
  return {
    status: "applied",
    canonicalEntityId: existing.id,
    mutated: true,
  };
}

async function handlePreferencesPatch(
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
  return {
    status: "applied",
    canonicalEntityId: callerKey,
    entity: saved,
    mutated: true,
  };
}

function buildCompanionPdfNoteMarkdown(
  docId: DocumentId,
  annotation: PdfAnnotation,
): string {
  const citation = buildPdfCitationUri(docId, annotation.page, annotation.rects);
  return `> ${annotation.quote.trim() || "(PDF annotation)"} ([p.${annotation.page}](${citation}))`;
}

async function syncCompanionPdfOutlineNode(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  docId: DocumentId,
  noteNodeId: OutlineNodeId,
  contentMarkdown: string,
  now: string,
): Promise<void> {
  const { actorType, actorId } = resolveSyncActorMeta(principal);
  const existingNode = await deps.outlineRepo.getOutlineNodeById(docId, noteNodeId);

  if (!existingNode) {
    await deps.outlineRepo.createOutlineNode(
      principal.workspaceId,
      {
        documentId: docId,
        parentNodeId: null,
        contentMarkdown,
      },
      { id: noteNodeId, actorType, actorId, recordRevision: true, timestamp: now },
    );
    return;
  }

  if (existingNode.deletedAt !== null) {
    const resurrected: OutlineNode = {
      ...existingNode,
      parentNodeId: null,
      deletedAt: null,
    };
    const safeNoteMarkdown = existingNode.noteMarkdown ?? "";
    await deps.outlineRepo.upsertOutlineNodeFromSnapshot(docId, resurrected, {
      contentText: markdownToPlainText(existingNode.contentMarkdown),
      noteMarkdown: safeNoteMarkdown,
      noteText: safeNoteMarkdown ? markdownToPlainText(safeNoteMarkdown) : "",
      updatedAt: now,
    });
  }

  await deps.outlineRepo.updateOutlineNode(
    principal.workspaceId,
    docId,
    noteNodeId,
    { contentMarkdown },
    { actorType, actorId, recordRevision: true, timestamp: now },
  );
}

async function handlePdfAnnotationUpsert(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "pdf_annotation.upsert" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  assertSyncDeterministicId(ID_PREFIXES.pdfAnnotation, op.entityId, "pdf_annotation.upsert");
  if (op.noteNodeId !== undefined) {
    assertSyncDeterministicId(
      ID_PREFIXES.outlineNode,
      op.noteNodeId,
      "pdf_annotation.upsert.noteNodeId",
    );
  }

  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.documentId);
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document not found: ${op.documentId}`);
  }
  await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "write");

  const asset = await deps.attachmentRepo.getDocumentAssetById(workspaceId, op.assetId);
  if (!asset) {
    throw new InkadeError("NOT_FOUND", `Document asset not found: ${op.assetId}`);
  }
  if (asset.companionDocumentId !== doc.id) {
    throw new InkadeError(
      "FORBIDDEN",
      `Document asset ${op.assetId} does not belong to document ${doc.id}`,
    );
  }

  const now = new Date().toISOString();
  const existing = asset.annotations.find((ann) => ann.id === op.entityId);
  const inputRecord = op.input as Partial<PdfAnnotation>;

  const page = inputRecord.page ?? existing?.page;
  const rects = inputRecord.rects ?? existing?.rects;
  const quote = inputRecord.quote ?? existing?.quote;

  if (page === undefined || !rects || rects.length === 0 || !quote) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Missing required fields (page, rects, quote) for new PDF annotation ${op.entityId}`,
    );
  }

  const resolvedNoteNodeId = op.noteNodeId ?? existing?.noteNodeId ?? null;
  const nextAnnotation: PdfAnnotation = {
    id: op.entityId,
    page,
    rects: [...rects],
    quote,
    color: inputRecord.color ?? existing?.color ?? "amber",
    ...(resolvedNoteNodeId !== null ? { noteNodeId: resolvedNoteNodeId } : {}),
    ...(existing?.noteDocumentId !== undefined
      ? { noteDocumentId: existing.noteDocumentId }
      : { noteDocumentId: doc.id }),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };

  const nextAnnotations = existing
    ? asset.annotations.map((ann) => (ann.id === op.entityId ? nextAnnotation : ann))
    : [...asset.annotations, nextAnnotation];

  await deps.attachmentRepo.updateDocumentAsset(workspaceId, asset.id, {
    annotations: nextAnnotations,
  });

  if (resolvedNoteNodeId && doc.kind === "outline") {
    await deps.revisionLinkRepo.ensureOutlineBaselineRevision(doc);
    const markdown = buildCompanionPdfNoteMarkdown(doc.id, nextAnnotation);
    await syncCompanionPdfOutlineNode(deps, principal, doc.id, resolvedNoteNodeId, markdown, now);
  }

  return {
    status: "applied",
    canonicalEntityId: nextAnnotation.id,
    canonicalDocumentId: doc.id,
    entity: nextAnnotation,
    mutated: true,
  };
}

async function handlePdfAnnotationDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncEntityOp, { kind: "pdf_annotation.delete" }>,
): Promise<SyncOpHandledResult> {
  const workspaceId = principal.workspaceId;
  const doc = await deps.documentRepo.getDocumentById(workspaceId, op.documentId);
  if (doc) {
    await assertDocumentScopeAccess(deps.spaceRepo, workspaceId, principal, doc, "write");
  } else if (principal.scope.permission === "read") {
    throw new InkadeError("FORBIDDEN", "Read-only principal cannot delete PDF annotations");
  }
  const asset = await deps.attachmentRepo.getDocumentAssetById(workspaceId, op.assetId);
  if (!asset) {
    return {
      status: "applied",
      canonicalEntityId: op.entityId,
      canonicalDocumentId: op.documentId,
      mutated: false,
    };
  }
  if (!doc || asset.companionDocumentId !== doc.id) {
    throw new InkadeError(
      "FORBIDDEN",
      `Document asset ${op.assetId} does not belong to target document`,
    );
  }
  const target = asset.annotations.find((ann) => ann.id === op.entityId);
  if (!target) {
    return {
      status: "applied",
      canonicalEntityId: op.entityId,
      canonicalDocumentId: doc.id,
      mutated: false,
    };
  }

  const remaining = asset.annotations.filter((ann) => ann.id !== op.entityId);
  await deps.attachmentRepo.updateDocumentAsset(workspaceId, asset.id, {
    annotations: remaining,
  });

  if (target.noteNodeId && doc.kind === "outline") {
    const companionNode = await deps.outlineRepo.getOutlineNodeById(doc.id, target.noteNodeId);
    if (companionNode && companionNode.deletedAt === null) {
      const { actorType, actorId } = resolveSyncActorMeta(principal);
      await deps.outlineRepo.softDeleteOutlineNode(workspaceId, doc.id, companionNode.id, {
        actorType,
        actorId,
        recordRevision: true,
      });
    }
  }

  return {
    status: "applied",
    canonicalEntityId: op.entityId,
    canonicalDocumentId: doc.id,
    mutated: true,
  };
}

export async function handleEntitySyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncEntityOp,
): Promise<SyncOpHandledResult> {
  switch (op.kind) {
    case "highlight.create":
      return handleHighlightCreate(deps, principal, op);
    case "highlight.patch":
      return handleHighlightPatch(deps, principal, op);
    case "highlight.delete":
      return handleHighlightDelete(deps, principal, op);
    case "highlight_comment.create":
      return handleHighlightCommentCreate(deps, principal, op);
    case "highlight_comment.delete":
      return handleHighlightCommentDelete(deps, principal, op);
    case "space.upsert":
      return handleSpaceUpsert(deps, principal, op);
    case "space.archive":
      return handleSpaceArchive(deps, principal, op);
    case "space.delete":
      return handleSpaceDelete(deps, principal, op);
    case "space_property_schema.upsert":
      return handleSpacePropertySchemaUpsert(deps, principal, op);
    case "document_template.upsert":
      return handleDocumentTemplateUpsert(deps, principal, op);
    case "document_template.delete":
      return handleDocumentTemplateDelete(deps, principal, op);
    case "saved_view.upsert":
      return handleSavedViewUpsert(deps, principal, op);
    case "saved_view.delete":
      return handleSavedViewDelete(deps, principal, op);
    case "preferences.patch":
      return handlePreferencesPatch(deps, principal, op);
    case "pdf_annotation.upsert":
      return handlePdfAnnotationUpsert(deps, principal, op);
    case "pdf_annotation.delete":
      return handlePdfAnnotationDelete(deps, principal, op);
  }
}
