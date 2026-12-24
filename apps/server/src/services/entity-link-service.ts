import {
  asDocumentId,
  asProjectId,
  asTaskId,
  CORE_ENTITY_TYPES,
  createEntityChangedPayload,
  createEntityLinkInputSchema,
  DOCUMENT_VISIBILITIES,
  INKADE_ERROR_CODES,
  InkadeError,
  isInkadeError,
  listEntityLinksQuerySchema,
  updateEntityLinkInputSchema,
  type CreateEntityLinkInput,
  type EntityLinkRecord,
  type EntityLinkRelationKind,
  type LinkId,
  type OpenEntityType,
  type ParsedListEntityLinksQuery,
  type ScopeAction,
  type Space,
  type SpaceId,
  type UpdateEntityLinkInput,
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
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  hasScopeAccess,
} from "./scope-guard.ts";

export interface EntityLinkServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly sseHub: SseHub;
  readonly auditService?: AuditService | undefined;
}

interface EntityVisibilityCheck {
  readonly exists: boolean;
  readonly readable: boolean;
}

function isHiddenOrMissingSourceError(err: unknown): boolean {
  return (
    isInkadeError(err) &&
    (err.code === INKADE_ERROR_CODES.byKey.NotFound || err.details?.hiddenResource === true)
  );
}

function entityLinkNotFound(linkId: LinkId): InkadeError {
  return new InkadeError("NOT_FOUND", `Entity link "${linkId}" not found`);
}

export class EntityLinkService {
  constructor(private readonly deps: EntityLinkServiceDeps) {}

  private async authorizeTarget(
    principal: Principal,
    entityType: OpenEntityType,
    entityId: string,
    targetAction: ScopeAction,
    linkAction: ScopeAction,
  ) {
    const { loaded, allSpaces } = await authorizeTargetEntity(
      this.deps.kernel,
      principal,
      { entityType, entityId },
      targetAction,
      { unsupportedContext: "links" },
    );
    assertScope(
      principal.scope,
      linkAction,
      { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: loaded.spaceId, tags: loaded.tags },
      allSpaces,
      { hideUnseen: true },
    );
    return { loaded, allSpaces };
  }

  private async checkEntityReadable(
    principal: Principal,
    allSpaces: readonly Space[],
    cache: Map<string, EntityVisibilityCheck>,
    entityType: OpenEntityType,
    entityId: string,
    hintSpaceId?: SpaceId | null,
  ): Promise<EntityVisibilityCheck> {
    const key = `${entityType}:${entityId}`;
    const cached = cache.get(key);
    if (cached) return cached;

    let result: EntityVisibilityCheck = { exists: false, readable: false };
    if (entityType === CORE_ENTITY_TYPES.byKey.Document) {
      const doc = await this.deps.kernel.proseTree.getDocumentById(
        principal.workspaceId,
        asDocumentId(entityId),
      );
      if (doc && doc.trashedAt === null && doc.visibility !== DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
        result = {
          exists: true,
          readable: hasScopeAccess(
            principal.scope,
            "read",
            { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags, trustTier: doc.trustTier },
            allSpaces,
          ),
        };
      }
    } else if (entityType === CORE_ENTITY_TYPES.byKey.Task) {
      const task = await this.deps.kernel.work.getTaskById(
        principal.workspaceId,
        asTaskId(entityId),
      );
      if (task && task.trashedAt === null) {
        result = {
          exists: true,
          readable: hasScopeAccess(
            principal.scope,
            "read",
            { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: task.spaceId, tags: task.tags, trustTier: task.trustTier },
            allSpaces,
          ),
        };
      }
    } else if (entityType === CORE_ENTITY_TYPES.byKey.Project) {
      const project = await this.deps.kernel.work.getProjectById(
        principal.workspaceId,
        asProjectId(entityId),
      );
      if (project && project.archivedAt === null) {
        result = {
          exists: true,
          readable: hasScopeAccess(
            principal.scope,
            "read",
            { entityType: CORE_ENTITY_TYPES.byKey.Project, spaceId: project.spaceId },
            allSpaces,
          ),
        };
      }
    } else {
      const root = await this.deps.kernel.object.get(
        principal.workspaceId,
        entityType,
        entityId,
      );
      const sp = root?.spaceId ?? hintSpaceId ?? null;
      if (root && root.trashedAt === null && sp) {
        result = {
          exists: true,
          readable: hasScopeAccess(principal.scope, "read", { entityType, spaceId: sp }, allSpaces),
        };
      }
    }
    cache.set(key, result);
    return result;
  }

  private async filterAndRedactLinks(
    principal: Principal,
    allSpaces: readonly Space[],
    links: readonly EntityLinkRecord[],
  ): Promise<readonly EntityLinkRecord[]> {
    if (links.length === 0) return [];
    const cache = new Map<string, EntityVisibilityCheck>();
    const out: EntityLinkRecord[] = [];

    for (const link of links) {
      if (
        !hasScopeAccess(
          principal.scope,
          "read",
          { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, spaceId: link.srcSpaceId },
          allSpaces,
        )
      ) {
        continue;
      }
      const srcCheck = await this.checkEntityReadable(
        principal,
        allSpaces,
        cache,
        link.srcType,
        link.srcId,
        link.srcSpaceId,
      );
      if (!srcCheck.exists || !srcCheck.readable) continue;

      if (link.dstId !== null) {
        const dstCheck = await this.checkEntityReadable(
          principal,
          allSpaces,
          cache,
          link.dstType,
          link.dstId,
          link.dstSpaceId,
        );
        if (!dstCheck.exists || !dstCheck.readable) {
          out.push({
            ...link,
            dstId: null,
            dstSpaceId: null,
            dstUnresolvedKey: null,
            anchor: null,
          });
          continue;
        }
      }
      out.push(link);
    }
    return out;
  }

  /**
   * Publishes one link entity-change frame.
   *
   * Inside a `CommandPipeline` (`ctx.postCommit` present) the frame is queued and only fires after
   * the outermost transaction commits, so a rolled-back link write emits zero SSE frames.
   */
  private publishLinkEvent(
    principal: Principal,
    action: "created" | "updated" | "deleted",
    link: EntityLinkRecord,
    ctx?: ExecutionContext,
  ): void {
    if (ctx?.suppressSse) return;
    const publish = (): void => {
      this.deps.sseHub.publish({
        type: "entity.changed",
        workspaceId: principal.workspaceId,
        spaceId: link.srcSpaceId,
        entityType: CORE_ENTITY_TYPES.byKey.EntityLink,
        entityId: link.id,
        actorType: principal.actorType,
        payload: createEntityChangedPayload({
          entity: "entity_link",
          action,
          entityId: link.id,
          target: { entityType: link.srcType, entityId: link.srcId },
        }),
      });
    };
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueSse(publish);
      return;
    }
    publish();
  }

  async listLinks(
    principal: Principal,
    rawQuery?: Partial<ParsedListEntityLinksQuery>,
  ): Promise<readonly EntityLinkRecord[]> {
    const query = listEntityLinksQuerySchema.parse(rawQuery ?? {});
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const pushdown = buildEntityScopePushdown(principal, allSpaces, "entity_link");
    if (pushdown.isEmpty) return [];
    const rows = await this.deps.kernel.object.listLinks(principal.workspaceId, {
      ...query,
      scope: pushdown.filter,
    });
    return this.filterAndRedactLinks(principal, allSpaces, rows);
  }

  async listOutgoingLinks(
    principal: Principal,
    srcType: OpenEntityType,
    srcId: string,
    relationKind?: EntityLinkRelationKind,
  ): Promise<readonly EntityLinkRecord[]> {
    const { allSpaces } = await this.authorizeTarget(principal, srcType, srcId, "read", "read");
    const links = await this.deps.kernel.object.listOutgoingLinks(
      principal.workspaceId,
      srcType,
      srcId,
    );
    return this.filterAndRedactLinks(
      principal,
      allSpaces,
      relationKind ? links.filter((l) => l.relationKind === relationKind) : links,
    );
  }

  async listIncomingLinks(
    principal: Principal,
    dstType: OpenEntityType,
    dstId: string,
    relationKind?: EntityLinkRelationKind,
  ): Promise<readonly EntityLinkRecord[]> {
    const { allSpaces } = await this.authorizeTarget(principal, dstType, dstId, "read", "read");
    const pushdown = buildEntityScopePushdown(principal, allSpaces, "entity_link");
    if (pushdown.isEmpty) return [];
    const links = await this.deps.kernel.object.listBacklinks(
      principal.workspaceId,
      dstType,
      dstId,
      pushdown.filter,
    );
    return this.filterAndRedactLinks(
      principal,
      allSpaces,
      relationKind ? links.filter((l) => l.relationKind === relationKind) : links,
    );
  }

  async listLinksByEntity(
    principal: Principal,
    entityType: OpenEntityType,
    entityId: string,
  ): Promise<readonly EntityLinkRecord[]> {
    const [outgoing, incoming] = await Promise.all([
      this.listOutgoingLinks(principal, entityType, entityId),
      this.listIncomingLinks(principal, entityType, entityId),
    ]);
    const byId = new Map<LinkId, EntityLinkRecord>();
    for (const link of [...outgoing, ...incoming]) byId.set(link.id, link);
    return [...byId.values()];
  }

  async createLink(
    principal: Principal,
    rawInput: CreateEntityLinkInput,
    ctx?: ExecutionContext,
  ): Promise<EntityLinkRecord> {
    assertNonEmptyWritePrincipal(principal, "create entity link");
    const parsed = createEntityLinkInputSchema.parse(rawInput);
    const { loaded: src } = await this.authorizeTarget(
      principal,
      parsed.srcType,
      parsed.srcId,
      "write",
      "write",
    );
    const dstSpaceId = parsed.dstId
      ? (await this.authorizeTarget(principal, parsed.dstType, parsed.dstId, "read", "read")).loaded
          .spaceId
      : null;

    const created = await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.createLink(principal.workspaceId, {
        ...parsed,
        srcSpaceId: src.spaceId,
        dstSpaceId,
      }),
    );

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "entity_link.create",
        fallbackResource: "entity_link",
        action: "entity_link.create",
        resource: "entity_link",
        spaceId: created.srcSpaceId,
        summary: `Link ${created.srcType}:${created.srcId} -> ${created.dstType}:${created.dstId ?? created.dstUnresolvedKey ?? "?"}`,
        reversible: true,
      },
      ctx,
    );
    this.publishLinkEvent(principal, "created", created, ctx);
    return created;
  }

  async updateLink(
    principal: Principal,
    linkId: LinkId,
    rawInput: UpdateEntityLinkInput,
    ctx?: ExecutionContext,
  ): Promise<EntityLinkRecord> {
    assertNonEmptyWritePrincipal(principal, "update entity link");
    const parsed = updateEntityLinkInputSchema.parse(rawInput);
    const existing = await this.deps.kernel.object.getLinkById(principal.workspaceId, linkId);
    if (!existing) {
      throw entityLinkNotFound(linkId);
    }
    try {
      await this.authorizeTarget(principal, existing.srcType, existing.srcId, "write", "write");
    } catch (err) {
      if (isHiddenOrMissingSourceError(err)) throw entityLinkNotFound(linkId);
      throw err;
    }
    const effectiveDstType = parsed.dstType ?? existing.dstType;
    const nextDstId = parsed.dstId !== undefined ? parsed.dstId : existing.dstId;
    const dstNeedsAuth =
      parsed.dstId !== undefined ||
      (parsed.dstType !== undefined && parsed.dstType !== existing.dstType);
    let dstSpaceId: null | SpaceId | undefined;
    if (dstNeedsAuth) {
      if (nextDstId === null) {
        dstSpaceId = null;
      } else {
        dstSpaceId = (
          await this.authorizeTarget(principal, effectiveDstType, nextDstId, "read", "read")
        ).loaded.spaceId;
      }
    }

    const updated = await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.updateLink(principal.workspaceId, linkId, {
        ...parsed,
        ...(dstSpaceId !== undefined ? { dstSpaceId } : {}),
      }),
    );
    this.publishLinkEvent(principal, "updated", updated, ctx);
    return updated;
  }

  async deleteLink(
    principal: Principal,
    linkId: LinkId,
    ctx?: ExecutionContext,
  ): Promise<{ readonly deleted: true; readonly id: LinkId }> {
    assertNonEmptyWritePrincipal(principal, "delete entity link");
    const existing = await this.deps.kernel.object.getLinkById(principal.workspaceId, linkId);
    if (!existing) {
      throw entityLinkNotFound(linkId);
    }
    try {
      await this.authorizeTarget(
        principal,
        existing.srcType,
        existing.srcId,
        "write",
        "soft_delete",
      );
    } catch (err) {
      if (isHiddenOrMissingSourceError(err)) throw entityLinkNotFound(linkId);
      throw err;
    }
    await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.deleteLink(principal.workspaceId, linkId),
    );
    this.publishLinkEvent(principal, "deleted", existing, ctx);
    return { deleted: true, id: linkId };
  }
}
