import {
  createSavedViewInputSchema,
  InkadeError,
  updateSavedViewInputSchema,
  type CreateSavedViewInput,
  type EntityType,
  type SavedView,
  type SavedViewFilter,
  type SavedViewId,
  type ScopeAction,
  type Space,
  type UpdateSavedViewInput,
} from "@inkade/core";
import type { SavedViewRepo, SpaceRepo, TransactionRunner } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
} from "./scope-guard.ts";

export interface SavedViewServiceDeps {
  readonly tx: TransactionRunner;
  readonly savedViewRepo: SavedViewRepo;
  readonly spaceRepo: SpaceRepo;
  readonly sseHub?: SseHub | undefined;
  readonly auditService?: AuditService | undefined;
}

export interface ListSavedViewsOptions {
  readonly targetEntityType?: EntityType | undefined;
}

export interface DeleteSavedViewResult {
  readonly deleted: true;
  readonly id: SavedViewId;
}

function resolveViewSpaceId(filter: SavedViewFilter) {
  return filter.spaceId ?? filter.taskFilter?.spaceId;
}

function resolveViewTargetEntityType(
  explicitEntityType: EntityType | undefined,
  filter: SavedViewFilter,
): EntityType {
  if (explicitEntityType) return explicitEntityType;
  if (filter.targetEntityType) return filter.targetEntityType;
  if (filter.target === "tasks" || filter.taskFilter) return "task";
  if (filter.target === "projects") return "project";
  return "document";
}

export class SavedViewService {
  constructor(private readonly deps: SavedViewServiceDeps) {}

  private isViewReadable(
    principal: Principal,
    view: SavedView,
    allSpaces: readonly Space[],
  ): boolean {
    const spaceId = resolveViewSpaceId(view.filter);
    if (!spaceId) {
      return allSpaces.some((s) =>
        hasScopeAccess(
          principal.scope,
          "read",
          { entityType: view.targetEntityType, spaceId: s.id },
          allSpaces,
        ),
      );
    }
    if (!allSpaces.some((s) => s.id === spaceId)) {
      return false;
    }
    return hasScopeAccess(
      principal.scope,
      "read",
      {
        entityType: view.targetEntityType,
        spaceId,
      },
      allSpaces,
    );
  }

  private assertViewWriteScope(
    principal: Principal,
    entityType: EntityType,
    filter: SavedViewFilter,
    action: ScopeAction,
    allSpaces: readonly Space[],
  ): void {
    const spaceId = resolveViewSpaceId(filter);
    if (!spaceId) return;
    if (!allSpaces.some((s) => s.id === spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(
      principal.scope,
      action,
      {
        entityType,
        spaceId,
      },
      allSpaces,
    );
  }

  async listViews(
    principal: Principal,
    options?: ListSavedViewsOptions,
  ): Promise<readonly SavedView[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const views = await this.deps.savedViewRepo.listSavedViews(
      principal.workspaceId,
      options,
    );
    return views.filter((view) => this.isViewReadable(principal, view, allSpaces));
  }

  async getView(principal: Principal, viewId: SavedViewId): Promise<SavedView> {
    const view = await this.deps.savedViewRepo.getSavedViewById(
      principal.workspaceId,
      viewId,
    );
    if (!view) {
      throw new InkadeError("NOT_FOUND", `Saved view "${viewId}" not found`);
    }
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    if (!this.isViewReadable(principal, view, allSpaces)) {
      throw new InkadeError("NOT_FOUND", `Saved view "${viewId}" not found`);
    }
    return view;
  }

  async createView(
    principal: Principal,
    rawInput: CreateSavedViewInput,
    ctx?: ExecutionContext,
  ): Promise<SavedView> {
    assertNonEmptyWritePrincipal(principal, "create saved view");
    const parsed = createSavedViewInputSchema.parse(rawInput);
    const targetEntityType = resolveViewTargetEntityType(
      rawInput.targetEntityType,
      parsed.filter,
    );
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    this.assertViewWriteScope(
      principal,
      targetEntityType,
      parsed.filter,
      "write",
      allSpaces,
    );

    const created = await this.deps.tx.runInTx(() =>
      this.deps.savedViewRepo.createSavedView(principal.workspaceId, {
        ...parsed,
        targetEntityType,
      }),
    );

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "saved_view.create",
        fallbackResource: "saved_view",
        action: "saved_view.create",
        resource: "saved_view",
        spaceId: resolveViewSpaceId(created.filter) ?? null,
        summary: `Create saved view "${created.name}"`,
        reversible: true,
      },
      ctx,
    );
    return created;
  }

  async updateView(
    principal: Principal,
    viewId: SavedViewId,
    rawInput: UpdateSavedViewInput,
    ctx?: ExecutionContext,
  ): Promise<SavedView> {
    assertNonEmptyWritePrincipal(principal, "update saved view");
    const parsed = updateSavedViewInputSchema.parse(rawInput);
    const existing = await this.getView(principal, viewId);
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const nextEntityType = parsed.targetEntityType ?? existing.targetEntityType;
    const nextFilter = parsed.filter ?? existing.filter;
    this.assertViewWriteScope(principal, nextEntityType, nextFilter, "write", allSpaces);

    const updated = await this.deps.tx.runInTx(() =>
      this.deps.savedViewRepo.updateSavedView(principal.workspaceId, viewId, parsed),
    );

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "saved_view.update",
        fallbackResource: "saved_view",
        action: "saved_view.update",
        resource: "saved_view",
        spaceId: resolveViewSpaceId(updated.filter) ?? null,
        summary: `Update saved view "${updated.name}"`,
        reversible: true,
      },
      ctx,
    );
    return updated;
  }

  async deleteView(
    principal: Principal,
    viewId: SavedViewId,
    ctx?: ExecutionContext,
  ): Promise<DeleteSavedViewResult> {
    assertNonEmptyWritePrincipal(principal, "delete saved view");
    const existing = await this.getView(principal, viewId);
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    this.assertViewWriteScope(
      principal,
      existing.targetEntityType,
      existing.filter,
      "soft_delete",
      allSpaces,
    );

    await this.deps.tx.runInTx(() =>
      this.deps.savedViewRepo.deleteSavedView(principal.workspaceId, viewId),
    );

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "saved_view.delete",
        fallbackResource: "saved_view",
        action: "saved_view.delete",
        resource: "saved_view",
        spaceId: resolveViewSpaceId(existing.filter) ?? null,
        summary: `Delete saved view "${existing.name}"`,
        reversible: true,
      },
      ctx,
    );
    return { deleted: true, id: viewId };
  }
}
