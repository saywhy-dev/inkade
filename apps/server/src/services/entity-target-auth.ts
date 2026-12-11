import {
  InkadeError,
  type DocumentId,
  type EntityType,
  type ScopeAction,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type {
  DocumentRepo,
  EntityTagRepo,
  OutlineRepo,
  ProjectRepo,
  SpaceRepo,
  TaskRepo,
} from "@inkade/db";
import type { Principal } from "../types.ts";
import {
  loadAuthorizedActiveDocument,
  loadAuthorizedProject,
  loadAuthorizedTask,
} from "./scope-guard.ts";

export interface EntityAuthRepos {
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly taskRepo: TaskRepo;
  readonly projectRepo: ProjectRepo;
  readonly outlineRepo: OutlineRepo;
  readonly entityTagRepo?: EntityTagRepo | undefined;
}

export interface AuthorizedEntityContext {
  readonly spaceId: SpaceId;
  readonly tags: readonly string[];
  readonly title: string;
  readonly allSpaces: readonly Space[];
}

export async function authorizePolymorphicEntity(
  repos: EntityAuthRepos,
  principal: Principal,
  entityType: EntityType,
  entityId: string,
  action: ScopeAction,
  unsupportedContext = "operation",
): Promise<AuthorizedEntityContext> {
  switch (entityType) {
    case "document": {
      const loaded = await loadAuthorizedActiveDocument(
        { documentRepo: repos.documentRepo, spaceRepo: repos.spaceRepo },
        principal,
        entityId as DocumentId,
        action,
      );
      return {
        spaceId: loaded.doc.spaceId,
        tags: loaded.doc.tags,
        title: loaded.doc.title,
        allSpaces: loaded.allSpaces,
      };
    }
    case "outline_node": {
      const nodeId = entityId as Parameters<OutlineRepo["getOutlineNodeById"]>[1];
      const docId = await repos.outlineRepo.findDocumentIdByNodeId(
        principal.workspaceId,
        nodeId,
      );
      if (!docId) {
        throw new InkadeError("NOT_FOUND", `Outline node "${entityId}" not found`);
      }
      const node = await repos.outlineRepo.getOutlineNodeById(docId, nodeId);
      if (!node || node.deletedAt !== null) {
        throw new InkadeError("NOT_FOUND", `Outline node "${entityId}" not found`);
      }
      const loaded = await loadAuthorizedActiveDocument(
        { documentRepo: repos.documentRepo, spaceRepo: repos.spaceRepo },
        principal,
        node.documentId,
        action,
      );
      return {
        spaceId: loaded.doc.spaceId,
        tags: loaded.doc.tags,
        title: node.contentText || loaded.doc.title,
        allSpaces: loaded.allSpaces,
      };
    }
    case "task": {
      const loaded = await loadAuthorizedTask(
        { taskRepo: repos.taskRepo, spaceRepo: repos.spaceRepo },
        principal,
        entityId as Parameters<typeof loadAuthorizedTask>[2],
        action,
      );
      return {
        spaceId: loaded.task.spaceId,
        tags: loaded.task.tags,
        title: loaded.task.title,
        allSpaces: loaded.allSpaces,
      };
    }
    case "project": {
      const loaded = await loadAuthorizedProject(
        {
          projectRepo: repos.projectRepo,
          spaceRepo: repos.spaceRepo,
          entityTagRepo: repos.entityTagRepo,
        },
        principal,
        entityId as Parameters<typeof loadAuthorizedProject>[2],
        action,
      );
      const tags = repos.entityTagRepo
        ? await repos.entityTagRepo.listTagsForEntity(
            principal.workspaceId,
            "project",
            loaded.project.id,
          )
        : [];
      return {
        spaceId: loaded.project.spaceId,
        tags,
        title: loaded.project.name,
        allSpaces: loaded.allSpaces,
      };
    }
    default:
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Entity type "${entityType}" is not supported for ${unsupportedContext}`,
      );
  }
}
