import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  attachEntityTagInputSchema,
  CORE_ENTITY_TYPES,
  createEntityChangedPayload,
  deduplicateTags,
  detachEntityTagInputSchema,
  InkadeError,
  isCustomEntityType,
  listEntityTagsQuerySchema,
  normalizeTagKey,
  upsertWorkspaceTagInputSchema,
  type AttachEntityTagInput,
  type DetachEntityTagInput,
  type DocumentId,
  type EntityRef,
  type EntityTagRecord,
  type EntityTypePattern,
  type ListEntityTagsQuery,
  type OpenEntityType,
  type SavedViewId,
  type ScopeAction,
  type Space,
  type SpaceId,
  type UpsertWorkspaceTagInput,
  type WorkspaceId,
  type WorkspaceTagEntry,
  type WorkspaceTagImpactResponse,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import { authorizeTargetEntity } from "./entity-target-auth.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
  loadAuthorizedProject,
  loadAuthorizedTask,
} from "./scope-guard.ts";
import { computeWorkspaceTagImpact } from "./tag-impact.ts";

export interface TagServiceDeps {
  readonly kernel: InkadeDbKernel;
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
    entityType: OpenEntityType,
    entityId: string,
    action: ScopeAction,
  ): Promise<{ readonly spaceId: SpaceId; readonly allSpaces: readonly Space[] }> {
    switch (entityType) {
      case CORE_ENTITY_TYPES.byKey.Document: {
        const loaded = await loadAuthorizedActiveDocument(
          this.deps.kernel,
          principal,
          asDocumentId(entityId),
          action,
        );
        return { spaceId: loaded.doc.spaceId, allSpaces: loaded.allSpaces };
      }
      case CORE_ENTITY_TYPES.byKey.Task: {
        const loaded = await loadAuthorizedTask(
          this.deps.kernel,
          principal,
          asTaskId(entityId),
          action,
        );
        return { spaceId: loaded.task.spaceId, allSpaces: loaded.allSpaces };
      }
      case CORE_ENTITY_TYPES.byKey.Project: {
        const loaded = await loadAuthorizedProject(
          this.deps.kernel,
          principal,
          asProjectId(entityId),
          action,
        );
        return { spaceId: loaded.project.spaceId, allSpaces: loaded.allSpaces };
      }
      case CORE_ENTITY_TYPES.byKey.OutlineNode: {
        const docId = await this.deps.kernel.proseTree.findDocumentIdByNodeId(
          principal.workspaceId,
          asOutlineNodeId(entityId),
        );
        if (!docId) {
          throw new InkadeError("NOT_FOUND", `Outline node "${entityId}" not found`);
        }
        const loaded = await loadAuthorizedActiveDocument(
          this.deps.kernel,
          principal,
          docId,
          action,
        );
        return { spaceId: loaded.doc.spaceId, allSpaces: loaded.allSpaces };
      }
      default: {
        if (!isCustomEntityType(entityType)) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            `Entity tags do not support entityType "${entityType}"`,
          );
        }
        const { loaded, allSpaces } = await authorizeTargetEntity(
          this.deps.kernel,
          principal,
          { entityType, entityId },
          action,
        );
        return { spaceId: loaded.spaceId, allSpaces };
      }
    }
  }

  private assertTagsWithinAllowlist(
    principal: Principal,
    tags: readonly string[],
    action: string,
  ): void {
    const allowlist = principal.scope.tagAllowlist;
    if (allowlist === undefined) return;
    const allowed = new Set(allowlist.map(normalizeTagKey).filter((t) => t.length > 0));
    if (allowed.size === 0) {
      throw new InkadeError("FORBIDDEN", `Token scope cannot ${action} any tag`);
    }
    const disallowed = tags.find((tag) => !allowed.has(normalizeTagKey(tag)));
    if (disallowed !== undefined) {
      throw new InkadeError(
        "FORBIDDEN",
        `Token scope cannot ${action} tag "${disallowed}" outside tagAllowlist`,
      );
    }
  }

  private async assertAllTaggedEntitiesMutable(
    principal: Principal,
    tagKey: string,
    action: string,
  ): Promise<void> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      throw new InkadeError("FORBIDDEN", `Token scope cannot ${action} workspace tags`);
    }
    const normalizedTag = normalizeTagKey(tagKey);
    if (
      filter.tagAllowlist &&
      !filter.tagAllowlist.some((allowed) => normalizeTagKey(allowed) === normalizedTag)
    ) {
      throw new InkadeError("FORBIDDEN", `Token scope cannot ${action} tag "${tagKey}"`);
    }
    const entityTypes: readonly EntityTypePattern[] = ["*"];
    const outOfScopeCount = await this.deps.kernel.object.countOutOfScopeTaggedEntities(
      principal.workspaceId,
      normalizedTag,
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

  /**
   * Emits one tag-driven entity-change frame plus its semantic/vector reindex trigger.
   *
   * Inside a `CommandPipeline` (`ctx.postCommit` present) both effects are queued and fire only
   * after the outermost transaction commits, so a rolled-back tag write emits zero SSE frames and
   * zero reindex triggers. Direct service calls outside the pipeline keep the original behaviour.
   */
  private emitTagEntityEvent(
    principal: Principal,
    spaceId: SpaceId,
    target: EntityRef,
    action: "updated" | "deleted",
    ctx?: ExecutionContext,
  ): void {
    if (ctx?.suppressSse) return;
    const documentId =
      target.entityType === CORE_ENTITY_TYPES.byKey.Document ? asDocumentId(target.entityId) : undefined;
    const publish = (): void => {
      this.deps.sseHub.publish({
        type: "entity.changed",
        workspaceId: principal.workspaceId,
        spaceId,
        entityType: target.entityType,
        entityId: target.entityId,
        ...(documentId !== undefined ? { documentId } : {}),
        actorType: principal.actorType,
        payload: createEntityChangedPayload({
          entity: target.entityType,
          action,
          entityId: target.entityId,
          target,
        }),
      });
    };
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueSse(publish);
      if (documentId !== undefined) {
        postCommit.enqueueDocumentIndex(principal.workspaceId, documentId);
      }
      return;
    }
    publish();
    if (documentId !== undefined) {
      this.deps.onDocumentChanged?.(principal.workspaceId, documentId);
    }
  }

  async listTags(
    principal: Principal,
    entityTypes?: readonly EntityTypePattern[],
  ): Promise<readonly WorkspaceTagEntry[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      return [];
    }
    return this.deps.kernel.object.listTags(principal.workspaceId, entityTypes, filter);
  }

  async getTagImpact(
    principal: Principal,
    rawTag: string,
  ): Promise<WorkspaceTagImpactResponse> {
    return computeWorkspaceTagImpact(this.deps.kernel, principal, rawTag);
  }

  async listEntityTags(
    principal: Principal,
    rawQuery?: ListEntityTagsQuery,
  ): Promise<readonly EntityTagRecord[]> {
    const query = listEntityTagsQuerySchema.parse(rawQuery ?? {});
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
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

    const rows = await this.deps.kernel.object.listEntityTags(principal.workspaceId, {
      ...query,
      allowedTrustTiers: filter.allowedTrustTiers,
    });
    const allowedTags = filter.tagAllowlist
      ? new Set(filter.tagAllowlist.map(normalizeTagKey).filter((t) => t.length > 0))
      : undefined;
    return rows.filter((row) => {
      if (filter.spaceIds && !filter.spaceIds.includes(row.spaceId)) return false;
      if (allowedTags && !allowedTags.has(normalizeTagKey(row.tagKey))) return false;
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

    const record = await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.attachTag(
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
    const { spaceId, allSpaces } = await this.authorizeEntityTarget(
      principal,
      parsed.entityType,
      parsed.entityId,
      "write",
    );
    this.assertTagsWithinAllowlist(principal, [tagKey], "detach");
    assertScope(
      principal.scope,
      "write",
      { entityType: parsed.entityType, spaceId, tags: [tagKey] },
      allSpaces,
    );
    await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.detachTag(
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
    entityType: OpenEntityType,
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
    this.assertTagsWithinAllowlist(principal, tags, "replace");
    assertScope(
      principal.scope,
      "write",
      { entityType, spaceId, tags },
      allSpaces,
    );
    const updated = await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.replaceTagsForEntity(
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

    const rawTargetTag = parsed.mergeInto ?? parsed.renameTo ?? sourceTag;
    const targetTag = normalizeTagKey(rawTargetTag);
    if (!targetTag) {
      throw new InkadeError("VALIDATION_ERROR", "Tag must not be empty");
    }
    if (targetTag !== sourceTag) {
      await this.assertAllTaggedEntitiesMutable(principal, targetTag, "merge into");
    }

    const metaPatch = {
      ...(parsed.displayName !== undefined ? { displayName: parsed.displayName } : {}),
      ...(parsed.color !== undefined ? { color: parsed.color } : {}),
      ...(parsed.icon !== undefined ? { icon: parsed.icon } : {}),
      ...(parsed.description !== undefined ? { description: parsed.description } : {}),
    };

    const outcome = await this.deps.kernel.withTx(async () => {
      if (targetTag !== sourceTag) {
        const res = await this.deps.kernel.object.renameOrMergeTag(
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
      await this.deps.kernel.object.upsertTagMeta(
        principal.workspaceId,
        sourceTag,
        metaPatch,
      );
      return { affectedEntities: [] as EntityRef[], updatedSavedViewIds: [] as SavedViewId[] };
    });
    if (outcome.affectedEntities.length > 0) {
      this.notifyAffectedDocumentsChanged(principal.workspaceId, outcome.affectedEntities, ctx);
    }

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
    const matched = visibleTags.find((t) => normalizeTagKey(t.tagKey) === targetTag);
    const meta = await this.deps.kernel.object.getTagMeta(principal.workspaceId, targetTag);
    const docCount = outcome.affectedEntities.filter(
      (e) => e.entityType === CORE_ENTITY_TYPES.byKey.Document,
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

  private notifyAffectedDocumentsChanged(
    workspaceId: WorkspaceId,
    affectedEntities: readonly EntityRef[],
    ctx?: ExecutionContext,
  ): void {
    const postCommit = ctx?.postCommit;
    for (const entity of affectedEntities) {
      if (entity.entityType !== CORE_ENTITY_TYPES.byKey.Document) continue;
      const docId = asDocumentId(entity.entityId);
      if (postCommit !== undefined) {
        postCommit.enqueueDocumentIndex(workspaceId, docId);
      } else {
        this.deps.onDocumentChanged?.(workspaceId, docId);
      }
    }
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

    const res = await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.deleteTag(principal.workspaceId, tagKey),
    );
    if (res.affectedEntities.length > 0) {
      this.notifyAffectedDocumentsChanged(principal.workspaceId, res.affectedEntities, ctx);
    }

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
        (e) => e.entityType === CORE_ENTITY_TYPES.byKey.Document,
      ).length,
      updatedSavedViewIds: res.updatedSavedViewIds,
    };
  }
}
