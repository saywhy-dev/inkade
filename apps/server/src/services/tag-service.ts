import {
  attachEntityTagInputSchema,
  deduplicateTags,
  detachEntityTagInputSchema,
  InkadeError,
  listEntityTagsQuerySchema,
  normalizeTagKey,
  upsertWorkspaceTagInputSchema,
  type AttachEntityTagInput,
  type DetachEntityTagInput,
  type DocumentId,
  type EntityRef,
  type EntityTagRecord,
  type EntityType,
  type EntityTypePattern,
  type ListEntityTagsQuery,
  type SavedViewId,
  type ScopeAction,
  type Space,
  type SpaceId,
  type UpsertWorkspaceTagInput,
  type WorkspaceId,
  type WorkspaceTagEntry,
} from "@inkade/core";
import type {
  DocumentRepo,
  EntityPropertyRepo,
  EntityTagRepo,
  OutlineRepo,
  ProjectRepo,
  SpaceRepo,
  TagRepo,
  TaskRepo,
  TransactionRunner,
} from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
  loadAuthorizedProject,
  loadAuthorizedTask,
} from "./scope-guard.ts";

export interface TagServiceDeps {
  readonly tx: TransactionRunner;
  readonly tagRepo: TagRepo;
  readonly entityTagRepo: EntityTagRepo;
  readonly entityPropertyRepo?: EntityPropertyRepo | undefined;
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly taskRepo: TaskRepo;
  readonly projectRepo: ProjectRepo;
  readonly outlineRepo: OutlineRepo;
  readonly sseHub: SseHub;
  readonly auditService?: AuditService | undefined;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, docId: DocumentId) => void) | undefined;
}

export interface UpdateWorkspaceTagResult {
  readonly tag: WorkspaceTagEntry;
  readonly renamedFrom?: string | undefined;
  readonly affectedEntities: readonly EntityRef[];
  readonly affectedEntityCount: number;
  readonly affectedDocumentCount: number;
  readonly updatedSavedViewIds?: readonly SavedViewId[] | undefined;
}

export interface DeleteWorkspaceTagResult {
  readonly deleted: boolean;
  readonly tag: string;
  readonly affectedEntities: readonly EntityRef[];
  readonly affectedEntityCount: number;
  readonly affectedDocumentCount: number;
  readonly updatedSavedViewIds: readonly SavedViewId[];
}

export class TagService {
  constructor(private readonly deps: TagServiceDeps) {}

  private async authorizeEntityTarget(
    principal: Principal,
    entityType: EntityType,
    entityId: string,
    action: ScopeAction,
  ): Promise<{ readonly spaceId: SpaceId; readonly allSpaces: readonly Space[] }> {
    switch (entityType) {
      case "document": {
        const loaded = await loadAuthorizedActiveDocument(
          { documentRepo: this.deps.documentRepo, spaceRepo: this.deps.spaceRepo },
          principal,
          entityId as DocumentId,
          action,
        );
        return { spaceId: loaded.doc.spaceId, allSpaces: loaded.allSpaces };
      }
      case "task": {
        const loaded = await loadAuthorizedTask(
          { taskRepo: this.deps.taskRepo, spaceRepo: this.deps.spaceRepo },
          principal,
          entityId as Parameters<typeof loadAuthorizedTask>[2],
          action,
        );
        return { spaceId: loaded.task.spaceId, allSpaces: loaded.allSpaces };
      }
      case "project": {
        const loaded = await loadAuthorizedProject(
          {
            projectRepo: this.deps.projectRepo,
            spaceRepo: this.deps.spaceRepo,
            entityTagRepo: this.deps.entityTagRepo,
          },
          principal,
          entityId as Parameters<typeof loadAuthorizedProject>[2],
          action,
        );
        return { spaceId: loaded.project.spaceId, allSpaces: loaded.allSpaces };
      }
      case "outline_node": {
        const docId = await this.deps.outlineRepo.findDocumentIdByNodeId(
          principal.workspaceId,
          entityId as Parameters<OutlineRepo["findDocumentIdByNodeId"]>[1],
        );
        if (!docId) {
          throw new InkadeError("NOT_FOUND", `Outline node "${entityId}" not found`);
        }
        const loaded = await loadAuthorizedActiveDocument(
          { documentRepo: this.deps.documentRepo, spaceRepo: this.deps.spaceRepo },
          principal,
          docId,
          action,
        );
        return { spaceId: loaded.doc.spaceId, allSpaces: loaded.allSpaces };
      }
      default:
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Entity tags do not support entityType "${entityType}"`,
        );
    }
  }

  private async assertAllTaggedEntitiesMutable(
    principal: Principal,
    tagKey: string,
    action: string,
  ): Promise<void> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      throw new InkadeError("FORBIDDEN", `Token scope cannot ${action} workspace tags`);
    }
    if (filter.tagAllowlist && !filter.tagAllowlist.includes(tagKey)) {
      throw new InkadeError("FORBIDDEN", `Token scope cannot ${action} tag "${tagKey}"`);
    }
    const entityTypes: readonly EntityTypePattern[] = ["document", "task", "project"];
    const outOfScopeCount = await this.deps.tagRepo.countOutOfScopeTaggedEntities(
      principal.workspaceId,
      tagKey,
      entityTypes,
      filter,
    );
    if (outOfScopeCount > 0) {
      throw new InkadeError(
        "FORBIDDEN",
        `Tag "${tagKey}" applies to ${outOfScopeCount} entity(s) outside token scope`,
      );
    }
  }

  private emitTagEntityEvent(
    principal: Principal,
    spaceId: SpaceId,
    target: EntityRef,
    action: "updated" | "deleted",
    ctx?: ExecutionContext,
  ): void {
    if (ctx?.suppressSse) return;
    this.deps.sseHub.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId,
      entityType: target.entityType,
      entityId: target.entityId,
      ...(target.entityType === "document"
        ? { documentId: target.entityId as DocumentId }
        : {}),
      actorType: principal.actorType,
      payload: {
        entity: target.entityType,
        action,
        entityId: target.entityId,
        target,
      },
    });
    if (target.entityType === "document") {
      this.deps.onDocumentChanged?.(
        principal.workspaceId,
        target.entityId as DocumentId,
      );
    }
  }

  async listTags(
    principal: Principal,
    entityTypes?: readonly EntityTypePattern[],
  ): Promise<readonly WorkspaceTagEntry[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      return [];
    }
    return this.deps.tagRepo.listTags(principal.workspaceId, entityTypes, filter);
  }

  async listEntityTags(
    principal: Principal,
    rawQuery?: ListEntityTagsQuery,
  ): Promise<readonly EntityTagRecord[]> {
    const query = listEntityTagsQuerySchema.parse(rawQuery ?? {});
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    if (query.entityType && query.entityId) {
      await this.authorizeEntityTarget(
        principal,
        query.entityType,
        query.entityId,
        "read",
      );
    }
    if (query.spaceId) {
      if (!allSpaces.some((s) => s.id === query.spaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${query.spaceId}" not found`);
      }
      assertScope(
        principal.scope,
        "read",
        { entityType: query.entityType ?? "document", spaceId: query.spaceId },
        allSpaces,
      );
    }
    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) return [];

    const rows = await this.deps.entityTagRepo.listEntityTags(principal.workspaceId, query);
    return rows.filter((row) => {
      if (filter.spaceIds && !filter.spaceIds.includes(row.spaceId)) return false;
      if (filter.tagAllowlist && !filter.tagAllowlist.includes(row.tagKey)) return false;
      return true;
    });
  }

  async attachTag(
    principal: Principal,
    rawInput: AttachEntityTagInput,
    ctx?: ExecutionContext,
  ): Promise<EntityTagRecord> {
    assertNonEmptyWritePrincipal(principal, "attach entity tag");
    const parsed = attachEntityTagInputSchema.parse(rawInput);
    const tagKey = normalizeTagKey(parsed.tagKey);
    if (!tagKey) {
      throw new InkadeError("VALIDATION_ERROR", "Tag must not be empty");
    }
    const { spaceId, allSpaces } = await this.authorizeEntityTarget(
      principal,
      parsed.entityType,
      parsed.entityId,
      "write",
    );
    assertScope(
      principal.scope,
      "write",
      { entityType: parsed.entityType, spaceId, tags: [tagKey] },
      allSpaces,
    );

    const record = await this.deps.tx.runInTx(() =>
      this.deps.entityTagRepo.attachTag(
        principal.workspaceId,
        spaceId,
        { entityType: parsed.entityType, entityId: parsed.entityId },
        tagKey,
      ),
    );
    this.emitTagEntityEvent(
      principal,
      spaceId,
      { entityType: parsed.entityType, entityId: parsed.entityId },
      "updated",
      ctx,
    );
    return record;
  }

  async detachTag(
    principal: Principal,
    rawInput: DetachEntityTagInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly detached: true }> {
    assertNonEmptyWritePrincipal(principal, "detach entity tag");
    const parsed = detachEntityTagInputSchema.parse(rawInput);
    const tagKey = normalizeTagKey(parsed.tagKey);
    if (!tagKey) {
      throw new InkadeError("VALIDATION_ERROR", "Tag must not be empty");
    }
    const { spaceId } = await this.authorizeEntityTarget(
      principal,
      parsed.entityType,
      parsed.entityId,
      "write",
    );
    await this.deps.tx.runInTx(() =>
      this.deps.entityTagRepo.detachTag(
        principal.workspaceId,
        { entityType: parsed.entityType, entityId: parsed.entityId },
        tagKey,
      ),
    );
    this.emitTagEntityEvent(
      principal,
      spaceId,
      { entityType: parsed.entityType, entityId: parsed.entityId },
      "updated",
      ctx,
    );
    return { detached: true };
  }

  async replaceEntityTags(
    principal: Principal,
    entityType: EntityType,
    entityId: string,
    rawTags: readonly string[],
    ctx?: ExecutionContext,
  ): Promise<readonly string[]> {
    assertNonEmptyWritePrincipal(principal, "replace entity tags");
    const tags = deduplicateTags(rawTags).map(normalizeTagKey).filter(Boolean);
    const { spaceId, allSpaces } = await this.authorizeEntityTarget(
      principal,
      entityType,
      entityId,
      "write",
    );
    assertScope(
      principal.scope,
      "write",
      { entityType, spaceId, tags },
      allSpaces,
    );
    const updated = await this.deps.tx.runInTx(() =>
      this.deps.entityTagRepo.replaceTagsForEntity(
        principal.workspaceId,
        spaceId,
        { entityType, entityId },
        tags,
      ),
    );
    this.emitTagEntityEvent(
      principal,
      spaceId,
      { entityType, entityId },
      "updated",
      ctx,
    );
    return updated;
  }

  async updateTag(
    principal: Principal,
    rawTag: string,
    rawInput: UpsertWorkspaceTagInput,
    ctx?: ExecutionContext,
  ): Promise<UpdateWorkspaceTagResult> {
    assertNonEmptyWritePrincipal(principal, "update workspace tag");
    const sourceTag = normalizeTagKey(rawTag);
    if (!sourceTag) {
      throw new InkadeError("VALIDATION_ERROR", "Tag must not be empty");
    }
    const parsed = upsertWorkspaceTagInputSchema.parse(rawInput);
    await this.assertAllTaggedEntitiesMutable(principal, sourceTag, "rename or update");

    const targetTag = parsed.mergeInto ?? parsed.renameTo ?? sourceTag;
    if (targetTag !== sourceTag) {
      await this.assertAllTaggedEntitiesMutable(principal, targetTag, "merge into");
    }

    const metaPatch = {
      ...(parsed.displayName !== undefined ? { displayName: parsed.displayName } : {}),
      ...(parsed.color !== undefined ? { color: parsed.color } : {}),
      ...(parsed.icon !== undefined ? { icon: parsed.icon } : {}),
      ...(parsed.description !== undefined ? { description: parsed.description } : {}),
    };

    const outcome = await this.deps.tx.runInTx(async () => {
      if (targetTag !== sourceTag) {
        const res = await this.deps.tagRepo.renameOrMergeTag(
          principal.workspaceId,
          sourceTag,
          targetTag,
          metaPatch,
        );
        return {
          affectedEntities: res.affectedEntities,
          updatedSavedViewIds: res.updatedSavedViewIds,
        };
      }
      await this.deps.tagRepo.upsertTagMeta(
        principal.workspaceId,
        sourceTag,
        metaPatch,
      );
      return { affectedEntities: [] as EntityRef[], updatedSavedViewIds: [] as SavedViewId[] };
    });

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "tag.update",
        fallbackResource: `tag:${targetTag}`,
        action: "tag.update",
        resource: `tag:${targetTag}`,
        summary:
          targetTag !== sourceTag
            ? `Rename/merge tag #${sourceTag} -> #${targetTag}`
            : `Update tag metadata #${sourceTag}`,
        reversible: true,
      },
      ctx,
    );

    const visibleTags = await this.listTags(principal);
    const matched = visibleTags.find((t) => t.tagKey === targetTag);
    const meta = await this.deps.tagRepo.getTagMeta(principal.workspaceId, targetTag);
    const docCount = outcome.affectedEntities.filter(
      (e) => e.entityType === "document",
    ).length;

    return {
      tag:
        matched ??
        (meta
          ? { ...meta, count: 0 }
          : {
              workspaceId: principal.workspaceId,
              tagKey: targetTag,
              displayName: parsed.displayName ?? targetTag,
              color: parsed.color ?? null,
              icon: parsed.icon ?? null,
              description: parsed.description ?? "",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              count: 0,
            }),
      ...(targetTag !== sourceTag ? { renamedFrom: sourceTag } : {}),
      affectedEntities: outcome.affectedEntities,
      affectedEntityCount: outcome.affectedEntities.length,
      affectedDocumentCount: docCount,
      updatedSavedViewIds: outcome.updatedSavedViewIds,
    };
  }

  async deleteTag(
    principal: Principal,
    rawTag: string,
    ctx?: ExecutionContext,
  ): Promise<DeleteWorkspaceTagResult> {
    assertNonEmptyWritePrincipal(principal, "delete workspace tag");
    const tagKey = normalizeTagKey(rawTag);
    if (!tagKey) {
      throw new InkadeError("VALIDATION_ERROR", "Tag must not be empty");
    }
    await this.assertAllTaggedEntitiesMutable(principal, tagKey, "delete");

    const res = await this.deps.tx.runInTx(() =>
      this.deps.tagRepo.deleteTag(principal.workspaceId, tagKey),
    );

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "tag.delete",
        fallbackResource: `tag:${tagKey}`,
        action: "tag.delete",
        resource: `tag:${tagKey}`,
        summary: `Delete tag #${tagKey} from workspace`,
        reversible: false,
      },
      ctx,
    );

    return {
      deleted: res.deleted,
      tag: tagKey,
      affectedEntities: res.affectedEntities,
      affectedEntityCount: res.affectedEntities.length,
      affectedDocumentCount: res.affectedEntities.filter(
        (e) => e.entityType === "document",
      ).length,
      updatedSavedViewIds: res.updatedSavedViewIds,
    };
  }
}
