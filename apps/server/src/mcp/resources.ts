import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  asLinkId,
  asTaskId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  documentIdSchema,
  entityCommentIdSchema,
  entityTypeSchema,
  InkadeError,
  linkIdSchema,
  projectIdSchema,
  resolveDocumentDisplayTitle,
  spaceIdSchema,
  taskIdSchema,
  todayLocalDateString,
  type EntityType,
  type ProjectId,
} from "@inkade/core";
import { buildSpacePathIndex } from "../lib/space-tree-utils.ts";
import type { InkadeServices } from "../services/index.ts";
import type { Principal } from "../types.ts";
import {
  projectDocumentReadForMcp,
  projectOutlineNodeForMcp,
  projectSpaceForMcp,
} from "./projections.ts";
import { projectWhoAmIScopeForMcp } from "./projections-docs.ts";
import {
  projectEntityCommentForMcp,
  projectEntityLinkForMcp,
  projectMilestoneForMcp,
  projectProjectForMcp,
  projectTaskForMcp,
} from "./projections-entities.ts";

function firstVar(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function jsonResourceResult(uriHref: string, data: unknown) {
  return {
    contents: [
      {
        uri: uriHref,
        mimeType: "application/json",
        text: JSON.stringify(data),
      },
    ],
  };
}

async function loadAuthorizedEntityResource(
  principal: Principal,
  services: InkadeServices,
  entityType: EntityType,
  entityId: string,
): Promise<Record<string, unknown>> {
  switch (entityType) {
    case CORE_ENTITY_TYPES.byKey.Document: {
      const parsed = documentIdSchema.safeParse(entityId);
      if (!parsed.success) throw new InkadeError("VALIDATION_ERROR", "Invalid document id");
      const doc = await services.document.getDocument(principal, parsed.data);
      const nodes =
        doc.kind === DOCUMENT_KINDS.byKey.Outline
          ? (await services.outline.listNodes(principal, doc.id)).map((n) =>
              projectOutlineNodeForMcp(n, "detailed"),
            )
          : undefined;
      return {
        entityType: "document",
        entity: projectDocumentReadForMcp(doc, { format: "detailed", maxChars: 200_000 }),
        ...(nodes ? { nodes } : {}),
      };
    }
    case CORE_ENTITY_TYPES.byKey.Task: {
      const parsed = taskIdSchema.safeParse(entityId);
      if (!parsed.success) throw new InkadeError("VALIDATION_ERROR", "Invalid task id");
      const task = await services.task.getTask(principal, asTaskId(parsed.data));
      return { entityType: "task", entity: projectTaskForMcp(task, "detailed") };
    }
    case CORE_ENTITY_TYPES.byKey.Project: {
      const parsed = projectIdSchema.safeParse(entityId);
      if (!parsed.success) throw new InkadeError("VALIDATION_ERROR", "Invalid project id");
      const project = await services.project.getProject(principal, parsed.data);
      return { entityType: "project", entity: projectProjectForMcp(project, "detailed") };
    }
    case CORE_ENTITY_TYPES.byKey.EntityComment: {
      const parsed = entityCommentIdSchema.safeParse(entityId);
      if (!parsed.success) throw new InkadeError("VALIDATION_ERROR", "Invalid entity_comment id");
      const comment = await services.entityComment.getComment(principal, parsed.data);
      return { entityType: "entity_comment", entity: projectEntityCommentForMcp(comment, "detailed") };
    }
    case CORE_ENTITY_TYPES.byKey.EntityLink: {
      const parsed = linkIdSchema.safeParse(entityId);
      if (!parsed.success) throw new InkadeError("VALIDATION_ERROR", "Invalid entity_link id");
      const links = await services.entityLink.listLinks(principal, { limit: 500 });
      const found = links.find((l) => l.id === asLinkId(parsed.data));
      if (!found) throw new InkadeError("NOT_FOUND", `Entity link "${entityId}" not found`);
      return { entityType: "entity_link", entity: projectEntityLinkForMcp(found, "detailed") };
    }
    case CORE_ENTITY_TYPES.byKey.Space: {
      const parsed = spaceIdSchema.safeParse(entityId);
      if (!parsed.success) throw new InkadeError("VALIDATION_ERROR", "Invalid space id");
      const [space, spaces] = await Promise.all([
        services.space.getSpace(principal, parsed.data),
        services.space.listSpaces(principal, { includeArchived: true }),
      ]);
      const pathById = buildSpacePathIndex(spaces);
      return { entityType: "space", entity: projectSpaceForMcp(space, pathById, "detailed") };
    }
    default:
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Unsupported inkade://entity resource type "${entityType}"`,
      );
  }
}

async function readProjectContextResource(
  principal: Principal,
  services: InkadeServices,
  projectId: ProjectId,
): Promise<Record<string, unknown>> {
  const project = await services.project.getProject(principal, projectId);
  const [milestones, tasksPage, guidance] = await Promise.all([
    services.project.listMilestones(principal, project.id),
    services.task.listTasksPage(principal, { projectId: project.id, limit: 100 }),
    services.guidance.resolveGuidance(principal, {
      projectId: project.id,
      spaceId: project.spaceId,
    }),
  ]);
  return {
    project: projectProjectForMcp(project, "detailed"),
    milestones: milestones.map((m) => projectMilestoneForMcp(m, "detailed")),
    tasksSummary: {
      total: tasksPage.total,
      returned: tasksPage.tasks.length,
      hasMore: tasksPage.hasMore,
      tasks: tasksPage.tasks.map((t) => projectTaskForMcp(t, "concise")),
    },
    guidance: {
      layers: guidance.layers,
      rejections: guidance.rejections,
      dropped: guidance.dropped,
      totalTokens: guidance.totalTokens,
      maxTokensPerLayer: guidance.maxTokensPerLayer,
      maxTotalTokens: guidance.maxTotalTokens,
      renderedMarkdown: guidance.renderedMarkdown,
    },
  };
}

export function registerInkadeMcpResources(
  server: McpServer,
  principal: Principal,
  services: InkadeServices,
  activeToolsets: readonly string[],
): void {
  server.registerResource(
    "scope",
    "inkade://scope",
    {
      title: "Current Scope",
      description: "Effective workspace scope and visible spaces for the authenticated caller.",
      mimeType: "application/json",
    },
    async (uri) => {
      const scopeInfo = await services.token.whoamiScope(principal);
      return jsonResourceResult(uri.href, projectWhoAmIScopeForMcp(scopeInfo, activeToolsets));
    },
  );

  server.registerResource(
    "daily-today",
    "inkade://daily/today",
    {
      title: "Today's Daily Outline",
      description: "Today's daily outline document and all active outline nodes.",
      mimeType: "application/json",
    },
    async (uri) => {
      const daily = await services.outline.getDailyOutline(principal, todayLocalDateString());
      return jsonResourceResult(uri.href, {
        document: projectDocumentReadForMcp(daily.document, {
          format: "detailed",
          maxChars: 200_000,
        }),
        nodes: daily.nodes.map((node) => projectOutlineNodeForMcp(node, "detailed")),
        created: daily.created,
      });
    },
  );

  server.registerResource(
    "document-by-id",
    new ResourceTemplate("inkade://doc/{id}", {
      list: async () => {
        const docs = await services.document.listDocuments(principal, { limit: 100 });
        return {
          resources: docs.map((doc) => ({
            uri: `inkade://doc/${doc.id}`,
            name: resolveDocumentDisplayTitle(doc),
            description: `${doc.kind} in ${doc.spaceId}`,
            mimeType: "application/json",
          })),
        };
      },
    }),
    {
      title: "Inkade Document",
      description: "Read any authorized Inkade document by ID.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const parsedDocId = documentIdSchema.safeParse(firstVar(variables.id));
      if (!parsedDocId.success) {
        throw new InkadeError("VALIDATION_ERROR", "Missing or invalid document id");
      }
      const payload = await loadAuthorizedEntityResource(
        principal,
        services,
        "document",
        parsedDocId.data,
      );
      return jsonResourceResult(uri.href, {
        document: payload.entity,
        ...(payload.nodes ? { nodes: payload.nodes } : {}),
      });
    },
  );

  server.registerResource(
    "context-pack-by-slug",
    new ResourceTemplate("inkade://pack/{slug}", {
      list: async () => {
        const packs = await services.contextPack.listPacks(principal);
        return {
          resources: packs.map((pack) => ({
            uri: `inkade://pack/${pack.slug}`,
            name: pack.name,
            description: pack.description || `Max ${pack.maxTokens} tokens`,
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "Inkade Context Pack",
      description: "Scope-enforced, BPE-budgeted workspace Context Pack.",
      mimeType: "text/markdown",
    },
    async (uri, variables) => {
      const slug = firstVar(variables.slug);
      if (!slug) {
        throw new InkadeError("VALIDATION_ERROR", "Missing context pack slug");
      }
      const rendered = await services.contextPack.renderPackBySlug(principal, slug);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: rendered.renderedMarkdown,
          },
        ],
      };
    },
  );

  server.registerResource(
    "entity-by-type-and-id",
    new ResourceTemplate("inkade://entity/{entityType}/{entityId}", { list: undefined }),
    {
      title: "Inkade Entity",
      description: "Read any scope-authorized first-class Inkade entity by entityType and entityId.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const parsedType = entityTypeSchema.safeParse(firstVar(variables.entityType));
      const rawId = firstVar(variables.entityId)?.trim();
      if (!parsedType.success || !rawId) {
        throw new InkadeError("VALIDATION_ERROR", "Missing or invalid entityType or entityId");
      }
      const payload = await loadAuthorizedEntityResource(principal, services, parsedType.data, rawId);
      return jsonResourceResult(uri.href, payload);
    },
  );

  server.registerResource(
    "project-context",
    new ResourceTemplate("inkade://projects/{projectId}/context", {
      list: async () => {
        const projects = await services.project.listProjects(principal, { includeArchived: false });
        return {
          resources: projects.map((p) => ({
            uri: `inkade://projects/${p.id}/context`,
            name: `${p.keyPrefix}: ${p.name}`,
            description: p.summary || `Project context in ${p.spaceId}`,
            mimeType: "application/json",
          })),
        };
      },
    }),
    {
      title: "Project Context & Guidance",
      description:
        "Project metadata, milestones, tasks summary, and owner-attested hierarchical guidance.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const parsedProjId = projectIdSchema.safeParse(firstVar(variables.projectId));
      if (!parsedProjId.success) {
        throw new InkadeError("VALIDATION_ERROR", "Missing or invalid projectId");
      }
      return jsonResourceResult(
        uri.href,
        await readProjectContextResource(principal, services, parsedProjId.data),
      );
    },
  );

  server.registerResource(
    "project-context-singular",
    new ResourceTemplate("inkade://project/{id}/context", { list: undefined }),
    {
      title: "Project Context & Guidance (Alias)",
      description: "Alias for inkade://projects/{projectId}/context.",
      mimeType: "application/json",
    },
    async (uri, variables) => {
      const parsedProjId = projectIdSchema.safeParse(firstVar(variables.id));
      if (!parsedProjId.success) {
        throw new InkadeError("VALIDATION_ERROR", "Missing or invalid project id");
      }
      return jsonResourceResult(
        uri.href,
        await readProjectContextResource(principal, services, parsedProjId.data),
      );
    },
  );

  server.registerResource(
    "tasks-focus",
    "inkade://tasks/focus",
    {
      title: "Focused & Open Tasks",
      description: "Authorized tasks list ordered by workflow and priority.",
      mimeType: "application/json",
    },
    async (uri) => {
      const page = await services.task.listTasksPage(principal, { limit: 50 });
      return jsonResourceResult(uri.href, {
        tasks: page.tasks.map((t) => projectTaskForMcp(t, "concise")),
        total: page.total,
        hasMore: page.hasMore,
      });
    },
  );
}
