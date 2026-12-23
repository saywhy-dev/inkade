import {
  CORE_ENTITY_TYPES,
  createSavedViewInputSchema,
  InkadeError,
  normalizeTagKey,
  SAVED_VIEW_TARGETS,
  updateSavedViewInputSchema,
  type CreateSavedViewInput,
  type OpenEntityType,
  type SavedView,
  type SavedViewFilter,
  type SavedViewId,
  type ScopeAction,
  type Space,
  type UpdateSavedViewInput,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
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
  readonly kernel: InkadeDbKernel;
  readonly sseHub?: SseHub | undefined;
  readonly auditService?: AuditService | undefined;
}

export interface ListSavedViewsOptions {
  readonly targetEntityType?: OpenEntityType | undefined;
}

export interface DeleteSavedViewResult {
  readonly deleted: true;
  readonly id: SavedViewId;
}

function resolveViewSpaceId(filter: SavedViewFilter) {
  return filter.spaceId ?? filter.taskFilter?.spaceId;
}

function normalizeTagFilterValue(raw: string): string {
  const normalized = normalizeTagKey(raw);
  if (!normalized) {
    throw new InkadeError("VALIDATION_ERROR", "Saved view tag filter must not be empty");
  }
  return normalized;
}

function normalizeFilterRulesTagValues(
  rules: SavedViewFilter["rules"],
): SavedViewFilter["rules"] {
  if (!rules) return rules;
  return rules.map((rule) => {
    if (rule.dimId !== "tag") return rule;
    const values = [...new Set(rule.values.map(normalizeTagFilterValue))];
    return { ...rule, values };
  });
}

export function normalizeSavedViewFilterTags(filter: SavedViewFilter): SavedViewFilter {
  const nextTaskFilter = filter.taskFilter
    ? {
        ...filter.taskFilter,
        ...(filter.taskFilter.tag !== undefined
          ? { tag: normalizeTagFilterValue(filter.taskFilter.tag) }
          : {}),
        ...(filter.taskFilter.rules !== undefined
          ? { rules: normalizeFilterRulesTagValues(filter.taskFilter.rules) }
          : {}),
      }
    : undefined;
  return {
    ...filter,
    ...(filter.tag !== undefined ? { tag: normalizeTagFilterValue(filter.tag) } : {}),
    ...(filter.rules !== undefined ? { rules: normalizeFilterRulesTagValues(filter.rules) } : {}),
    ...(nextTaskFilter !== undefined ? { taskFilter: nextTaskFilter } : {}),
  };
}

function resolveViewTargetEntityType(
  explicitEntityType: OpenEntityType | undefined,
  filter: SavedViewFilter,
): OpenEntityType {
  if (explicitEntityType) return explicitEntityType;
  if (filter.targetEntityType) return filter.targetEntityType;
  if (filter.target === SAVED_VIEW_TARGETS.byKey.Tasks || filter.taskFilter) return CORE_ENTITY_TYPES.byKey.Task;
  if (filter.target === SAVED_VIEW_TARGETS.byKey.Projects) return CORE_ENTITY_TYPES.byKey.Project;
  return CORE_ENTITY_TYPES.byKey.Document;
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
    entityType: OpenEntityType,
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
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const views = await this.deps.kernel.object.listSavedViews(
      principal.workspaceId,
      options,
    );
    return views.filter((view) => this.isViewReadable(principal, view, allSpaces));
  }

  async getView(principal: Principal, viewId: SavedViewId): Promise<SavedView> {
    const view = await this.deps.kernel.object.getSavedViewById(
      principal.workspaceId,
      viewId,
    );
    if (!view) {
      throw new InkadeError("NOT_FOUND", `Saved view "${viewId}" not found`);
    }
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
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
    const normalizedFilter = normalizeSavedViewFilterTags(parsed.filter);
    const targetEntityType = resolveViewTargetEntityType(
      rawInput.targetEntityType,
      normalizedFilter,
    );
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    this.assertViewWriteScope(
      principal,
      targetEntityType,
      normalizedFilter,
      "write",
      allSpaces,
    );

    const created = await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.createSavedView(principal.workspaceId, {
        ...parsed,
        filter: normalizedFilter,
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
    const normalizedInput =
      parsed.filter !== undefined
        ? { ...parsed, filter: normalizeSavedViewFilterTags(parsed.filter) }
        : parsed;
    const existing = await this.getView(principal, viewId);
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const nextEntityType = normalizedInput.targetEntityType ?? existing.targetEntityType;
    const nextFilter = normalizedInput.filter ?? existing.filter;
    this.assertViewWriteScope(principal, nextEntityType, nextFilter, "write", allSpaces);

    const updated = await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.updateSavedView(principal.workspaceId, viewId, normalizedInput),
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
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    this.assertViewWriteScope(
      principal,
      existing.targetEntityType,
      existing.filter,
      "soft_delete",
      allSpaces,
    );

    await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.deleteSavedView(principal.workspaceId, viewId),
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
