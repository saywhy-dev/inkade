import {
  InkadeError,
  tagMatchesHierarchyFilter,
  tagParamSchema,
  type DocumentId,
  type UpsertWorkspaceTagInput,
  type WorkspaceId,
  type WorkspaceTagEntry,
} from "@inkade/core";
import type { SpaceRepo, TagRepo, WorkspaceTagMetaPatchInput } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { publishWorkspaceEntityChanged } from "../realtime/entity-events.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import { buildScopeFilter, getAllWorkspaceSpaces } from "./scope-guard.ts";

export interface UpdateWorkspaceTagResult {
  readonly tag: WorkspaceTagEntry;
  readonly renamedFrom?: string | undefined;
  readonly affectedDocumentCount?: number | undefined;
}

export interface DeleteWorkspaceTagResult {
  readonly deleted: boolean;
  readonly tag: string;
  readonly affectedDocumentCount: number;
}

function assertWritePermission(principal: Principal): void {
  const perm = principal.scope.permission;
  if (perm !== "write" && perm !== "admin") {
    throw new InkadeError("FORBIDDEN", `Permission "${perm}" does not allow mutating workspace tags`);
  }
}

function assertTagInAllowlist(principal: Principal, tagKey: string): void {
  const allowlist = principal.scope.tagAllowlist;
  if (allowlist === undefined) return;
  const allowed = allowlist.some((pattern) => tagMatchesHierarchyFilter(tagKey, pattern));
  if (!allowed) {
    throw new InkadeError("FORBIDDEN", `Token tagAllowlist does not allow tag "${tagKey}"`);
  }
}

function extractMetaPatch(input: UpsertWorkspaceTagInput): WorkspaceTagMetaPatchInput {
  return {
    ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
    ...(input.color !== undefined ? { color: input.color } : {}),
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
    ...(input.description !== undefined ? { description: input.description } : {}),
  };
}

export class TagService {
  constructor(
    private readonly tagRepo: TagRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly sseHub: SseHub,
    private readonly auditService?: AuditService,
    private readonly onDocumentChanged?: (workspaceId: WorkspaceId, docId: DocumentId) => void,
  ) {}

  async listTags(principal: Principal): Promise<readonly WorkspaceTagEntry[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.spaceRepo, principal.workspaceId);
    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      return [];
    }
    return this.tagRepo.listTags(principal.workspaceId, filter);
  }

  private async assertAllTaggedDocsWritable(principal: Principal, tagKey: string): Promise<void> {
    const allSpaces = await getAllWorkspaceSpaces(this.spaceRepo, principal.workspaceId);
    const filter = buildScopeFilter(principal, allSpaces);
    if (filter.isEmpty) {
      throw new InkadeError("FORBIDDEN", "Token scope cannot mutate workspace documents");
    }
    const restricted =
      filter.spaceIds !== undefined ||
      filter.allowedKinds !== undefined ||
      filter.tagAllowlist !== undefined;
    if (!restricted) return;
    const outOfScopeCount = await this.tagRepo.countOutOfScopeTaggedDocuments(
      principal.workspaceId,
      tagKey,
      filter,
    );
    if (outOfScopeCount > 0) {
      throw new InkadeError(
        "FORBIDDEN",
        "Token scope cannot mutate a tag attached to documents outside your scope",
      );
    }
  }

  async updateTag(
    principal: Principal,
    rawTag: string,
    input: UpsertWorkspaceTagInput,
    ctx?: ExecutionContext,
  ): Promise<UpdateWorkspaceTagResult> {
    assertWritePermission(principal);
    const sourceTag = tagParamSchema.parse(rawTag);
    assertTagInAllowlist(principal, sourceTag);

    const renameRaw = input.renameTo ?? input.mergeInto;
    const targetTag = renameRaw ? tagParamSchema.parse(renameRaw) : sourceTag;
    if (targetTag !== sourceTag) {
      assertTagInAllowlist(principal, targetTag);
    }
    await this.assertAllTaggedDocsWritable(principal, sourceTag);

    const metaPatch = extractMetaPatch(input);
    if (targetTag !== sourceTag) {
      const res = await this.tagRepo.renameOrMergeTag(
        principal.workspaceId,
        sourceTag,
        targetTag,
        metaPatch,
      );
      for (const docId of res.affectedDocumentIds) {
        this.onDocumentChanged?.(principal.workspaceId, docId);
      }
      publishWorkspaceEntityChanged(this.sseHub, principal, {
        entity: "workspace_tag",
        action: "updated",
        entityId: targetTag,
      });
      await this.auditService?.recordCapturedEvent(
        principal,
        {
          action: "tag.rename",
          resource: `tag:${sourceTag}->${targetTag}`,
          summary: `Renamed tag "${sourceTag}" to "${targetTag}" (${res.affectedDocumentIds.length} docs)`,
        },
        ctx,
      );
      return {
        tag: res.tag,
        renamedFrom: sourceTag,
        affectedDocumentCount: res.affectedDocumentIds.length,
      };
    }

    const meta = await this.tagRepo.upsertTagMeta(principal.workspaceId, sourceTag, metaPatch);
    const entries = await this.listTags(principal);
    const matched = entries.find((item) => item.tagKey === sourceTag);
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "workspace_tag",
      action: "updated",
      entityId: sourceTag,
    });
    await this.auditService?.recordCapturedEvent(
      principal,
      {
        action: "tag.update",
        resource: `tag:${sourceTag}`,
        summary: `Updated metadata for tag "${sourceTag}"`,
      },
      ctx,
    );
    return { tag: matched ?? { ...meta, count: 0 } };
  }

  async deleteTag(
    principal: Principal,
    rawTag: string,
    ctx?: ExecutionContext,
  ): Promise<DeleteWorkspaceTagResult> {
    assertWritePermission(principal);
    const tagKey = tagParamSchema.parse(rawTag);
    assertTagInAllowlist(principal, tagKey);
    await this.assertAllTaggedDocsWritable(principal, tagKey);

    const res = await this.tagRepo.deleteTag(principal.workspaceId, tagKey);
    for (const docId of res.affectedDocumentIds) {
      this.onDocumentChanged?.(principal.workspaceId, docId);
    }
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "workspace_tag",
      action: "deleted",
      entityId: tagKey,
    });
    await this.auditService?.recordCapturedEvent(
      principal,
      {
        action: "tag.delete",
        resource: `tag:${tagKey}`,
        summary: `Deleted tag "${tagKey}" (${res.affectedDocumentIds.length} docs)`,
      },
      ctx,
    );
    return {
      deleted: res.deleted,
      tag: tagKey,
      affectedDocumentCount: res.affectedDocumentIds.length,
    };
  }
}
