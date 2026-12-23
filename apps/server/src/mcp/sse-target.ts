import {
  asProjectId,
  asTaskId,
  evaluateScopeAccess,
  ID_PREFIXES,
  isPrefixedId,
  type DocumentId,
  type DocumentKind,
  type EntityType,
  type ProjectId,
  type SpaceId,
  type TaskId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ServerLogger } from "../logger.ts";
import type { InkadeServices } from "../services/index.ts";
import { getAllWorkspaceSpaces } from "../services/scope-guard.ts";
import type { Principal } from "../types.ts";

export interface ResolvedMcpSseTarget {
  readonly spaceId: SpaceId | null;
  readonly entityType?: EntityType | undefined;
  readonly entityId?: string | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly documentKind?: DocumentKind | undefined;
  readonly tags?: readonly string[] | undefined;
}

export function extractTaskAndProjectArgIds(rawArgs: Record<string, unknown>): {
  readonly taskId: TaskId | null;
  readonly projectId: ProjectId | null;
} {
  const rawTask = typeof rawArgs.taskId === "string" ? rawArgs.taskId : null;
  const rawProj = typeof rawArgs.projectId === "string" ? rawArgs.projectId : null;
  return {
    taskId: rawTask && isPrefixedId(ID_PREFIXES.task, rawTask) ? asTaskId(rawTask) : null,
    projectId: rawProj && isPrefixedId(ID_PREFIXES.project, rawProj) ? asProjectId(rawProj) : null,
  };
}

export async function resolveMcpToolScopeTarget(
  deps: {
    readonly kernel: Pick<InkadeDbKernel, "proseTree" | "getCachedWorkspaceSpaces">;
    readonly services: InkadeServices;
    readonly principal: Principal;
    readonly logger?: ServerLogger | undefined;
  },
  documentId: DocumentId | null,
  spaceId: SpaceId | null,
  extra?: { readonly taskId: TaskId | null; readonly projectId: ProjectId | null },
): Promise<ResolvedMcpSseTarget> {
  if (!documentId && !spaceId && !extra?.taskId && !extra?.projectId) {
    return { spaceId: null };
  }
  const { principal, services } = deps;
  try {
    const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
    if (documentId) {
      const doc = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, documentId);
      if (
        doc &&
        doc.trashedAt === null &&
        evaluateScopeAccess(
          principal.scope,
          "read",
          { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: doc.spaceId, tags: doc.tags },
          allSpaces,
        ).allowed
      ) {
        return {
          spaceId: doc.spaceId,
          entityType: CORE_ENTITY_TYPES.byKey.Document,
          entityId: doc.id,
          documentId: doc.id,
          documentKind: doc.kind,
          tags: doc.tags,
        };
      }
      return { spaceId: null };
    }
    if (extra?.taskId) {
      const task = await services.task.getTask(principal, extra.taskId);
      return {
        spaceId: task.spaceId,
        entityType: CORE_ENTITY_TYPES.byKey.Task,
        entityId: task.id,
        tags: task.tags,
      };
    }
    if (extra?.projectId) {
      const project = await services.project.getProject(principal, extra.projectId);
      return {
        spaceId: project.spaceId,
        entityType: CORE_ENTITY_TYPES.byKey.Project,
        entityId: project.id,
      };
    }
    if (
      spaceId &&
      evaluateScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId },
        allSpaces,
      ).allowed
    ) {
      return { spaceId, entityType: CORE_ENTITY_TYPES.byKey.Space, entityId: spaceId };
    }
    // SSE metadata enrichment is best-effort and must not fail tool execution
  } catch (err) {
    deps.logger?.warn({ err, documentId, spaceId }, "Failed to enrich MCP SSE metadata");
  }
  return { spaceId: null };
}
