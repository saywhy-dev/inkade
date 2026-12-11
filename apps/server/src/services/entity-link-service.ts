import {
  asDocumentId,
  asProjectId,
  asTaskId,
  createEntityLinkInputSchema,
  InkadeError,
  listEntityLinksQuerySchema,
  updateEntityLinkInputSchema,
  type CreateEntityLinkInput,
  type EntityLinkRecord,
  type EntityLinkRelationKind,
  type EntityType,
  type LinkId,
  type ParsedListEntityLinksQuery,
  type ScopeAction,
  type Space,
  type SpaceId,
  type UpdateEntityLinkInput,
} from "@inkade/core";
import type {
  DocumentRepo,
  EntityLinkRepo,
  EntityRootRepo,
  EntityTagRepo,
  OutlineRepo,
  ProjectRepo,
  SpaceRepo,
  TaskRepo,
  TransactionRunner,
} from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import { authorizePolymorphicEntity } from "./entity-target-auth.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  hasScopeAccess,
} from "./scope-guard.ts";

export interface EntityLinkServiceDeps {
  readonly tx: TransactionRunner;
  readonly entityLinkRepo: EntityLinkRepo;
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly taskRepo: TaskRepo;
  readonly projectRepo: ProjectRepo;
  readonly outlineRepo: OutlineRepo;
  readonly entityTagRepo: EntityTagRepo;
  readonly entityRootRepo: EntityRootRepo;
  readonly sseHub: SseHub;
  readonly auditService?: AuditService | undefined;
}

interface EntityVisibilityCheck {
  readonly exists: boolean;
  readonly readable: boolean;
}

export class EntityLinkService {
  constructor(private readonly deps: EntityLinkServiceDeps) {}

  private async authorizeTarget(
    principal: Principal,
    entityType: EntityType,
    entityId: string,
    targetAction: ScopeAction,
    linkAction: ScopeAction,
  ) {
    const ctx = await authorizePolymorphicEntity(
      this.deps,
      principal,
      entityType,
      entityId,
      targetAction,
      "links",
    );
    assertScope(
      principal.scope,
      linkAction,
      { entityType: "entity_link", spaceId: ctx.spaceId, tags: ctx.tags },
      ctx.allSpaces,
      { hideUnseen: true },
    );
    return ctx;
  }

  private async checkEntityReadable(
    principal: Principal,
    allSpaces: readonly Space[],
    cache: Map<string, EntityVisibilityCheck>,
    entityType: EntityType,
    entityId: string,
    hintSpaceId?: SpaceId | null,
  ): Promise<EntityVisibilityCheck> {
    const key = `${entityType}:${entityId}`;
    const cached = cache.get(key);
    if (cached) return cached;

    let result: EntityVisibilityCheck = { exists: false, readable: false };
    if (entityType === "document") {
      const doc = await this.deps.documentRepo.getDocumentById(
        principal.workspaceId,
        asDocumentId(entityId),
      );
      if (doc && doc.trashedAt === null && doc.visibility !== "system_hidden") {
        result = {
          exists: true,
          readable: hasScopeAccess(
            principal.scope,
            "read",
            { entityType: "document", spaceId: doc.spaceId, tags: doc.tags },
            allSpaces,
          ),
        };
      }
    } else if (entityType === "task") {
      const task = await this.deps.taskRepo.getTaskById(
        principal.workspaceId,
        asTaskId(entityId),
      );
      if (task && task.trashedAt === null) {
        result = {
          exists: true,
          readable: hasScopeAccess(
            principal.scope,
            "read",
            { entityType: "task", spaceId: task.spaceId, tags: task.tags },
            allSpaces,
          ),
        };
      }
    } else if (entityType === "project") {
      const project = await this.deps.projectRepo.getProjectById(
        principal.workspaceId,
        asProjectId(entityId),
      );
      if (project && project.archivedAt === null) {
        result = {
          exists: true,
          readable: hasScopeAccess(
            principal.scope,
            "read",
            { entityType: "project", spaceId: project.spaceId },
            allSpaces,
          ),
        };
      }
    } else {
      const root = await this.deps.entityRootRepo.get(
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
          { entityType: "entity_link", spaceId: link.srcSpaceId },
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

  private publishLinkEvent(
    principal: Principal,
    action: "created" | "updated" | "deleted",
    link: EntityLinkRecord,
    ctx?: ExecutionContext,
  ): void {
    if (ctx?.suppressSse) return;
    this.deps.sseHub.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId: link.srcSpaceId,
      entityType: "entity_link",
      entityId: link.id,
      actorType: principal.actorType,
      payload: {
        entity: "entity_link",
        action,
        entityId: link.id,
        target: { entityType: link.srcType, entityId: link.srcId },
      },
    });
  }

  async listLinks(
    principal: Principal,
    rawQuery?: Partial<ParsedListEntityLinksQuery>,
  ): Promise<readonly EntityLinkRecord[]> {
    const query = listEntityLinksQuerySchema.parse(rawQuery ?? {});
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const pushdown = buildEntityScopePushdown(principal, allSpaces, "entity_link");
    if (pushdown.isEmpty) return [];
    const rows = await this.deps.entityLinkRepo.listLinks(principal.workspaceId, {
      ...query,
      scope: pushdown.filter,
    });
    return this.filterAndRedactLinks(principal, allSpaces, rows);
  }

  async listOutgoingLinks(
    principal: Principal,
    srcType: EntityType,
    srcId: string,
    relationKind?: EntityLinkRelationKind,
  ): Promise<readonly EntityLinkRecord[]> {
    const { allSpaces } = await this.authorizeTarget(principal, srcType, srcId, "read", "read");
    const links = await this.deps.entityLinkRepo.listOutgoingLinks(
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
    dstType: EntityType,
    dstId: string,
    relationKind?: EntityLinkRelationKind,
  ): Promise<readonly EntityLinkRecord[]> {
    const { allSpaces } = await this.authorizeTarget(principal, dstType, dstId, "read", "read");
    const pushdown = buildEntityScopePushdown(principal, allSpaces, "entity_link");
    if (pushdown.isEmpty) return [];
    const links = await this.deps.entityLinkRepo.listBacklinks(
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
    entityType: EntityType,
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
    const { spaceId: srcSpaceId } = await this.authorizeTarget(
      principal,
      parsed.srcType,
      parsed.srcId,
      "write",
      "write",
    );
    const dstSpaceId = parsed.dstId
      ? (await this.authorizeTarget(principal, parsed.dstType, parsed.dstId, "read", "read")).spaceId
      : null;

    const created = await this.deps.tx.runInTx(() =>
      this.deps.entityLinkRepo.createLink(principal.workspaceId, {
        ...parsed,
        srcSpaceId,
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
    const existing = await this.deps.entityLinkRepo.getLinkById(principal.workspaceId, linkId);
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Entity link "${linkId}" not found`);
    }
    await this.authorizeTarget(principal, existing.srcType, existing.srcId, "write", "write");
    const dstSpaceId =
      parsed.dstId !== undefined
        ? parsed.dstId === null
          ? null
          : (await this.authorizeTarget(principal, existing.dstType, parsed.dstId, "read", "read"))
              .spaceId
        : undefined;

    const updated = await this.deps.tx.runInTx(() =>
      this.deps.entityLinkRepo.updateLink(principal.workspaceId, linkId, {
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
    const existing = await this.deps.entityLinkRepo.getLinkById(principal.workspaceId, linkId);
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Entity link "${linkId}" not found`);
    }
    await this.authorizeTarget(
      principal,
      existing.srcType,
      existing.srcId,
      "write",
      "soft_delete",
    );
    await this.deps.tx.runInTx(() =>
      this.deps.entityLinkRepo.deleteLink(principal.workspaceId, linkId),
    );
    this.publishLinkEvent(principal, "deleted", existing, ctx);
    return { deleted: true, id: linkId };
  }
}
