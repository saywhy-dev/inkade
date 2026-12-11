import {
  formatUtcIsoDate,
  formatUtcWeekdayName,
  InkadeError,
  isInkadeError,
  renderTemplateVariables,
  type ApplyDocumentTemplateInput,
  type CreateDocumentTemplateInput,
  type DocumentKind,
  type DocumentRecord,
  type DocumentTemplate,
  type OutlineNode,
  type TemplateId,
  type UpdateDocumentTemplateInput,
} from "@inkade/core";
import type {
  DocumentRepo,
  OutlineRepo,
  SpaceRepo,
  WorkspaceRepo,
} from "@inkade/db";
import {
  withSuppressedAudit,
  type ExecutionContext,
} from "../application/execution-context.ts";
import { resolveFallbackSpace } from "../lib/default-space-resolver.ts";
import { buildTemplateOutlineCreateOps } from "../lib/outline-markdown.ts";
import type { OutlineBatchOperation } from "@inkade/core";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import type { DocumentService } from "./document-service.ts";
import type { OutlineService } from "./outline-service.ts";
import { assertAdminPrincipal, assertScope, getAllWorkspaceSpaces } from "./scope-guard.ts";
import { publishWorkspaceEntityChanged } from "../realtime/entity-events.ts";

export interface TemplateServiceRepos {
  readonly workspaceRepo: WorkspaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly spaceRepo: SpaceRepo;
}

export class TemplateService {
  constructor(
    private readonly repos: TemplateServiceRepos,
    private readonly sseHub: SseHub,
    private readonly documentService: DocumentService,
    private readonly outlineService: OutlineService,
    private readonly auditService?: AuditService,
  ) {}

  async listTemplates(
    principal: Principal,
    kind?: DocumentKind,
  ): Promise<readonly DocumentTemplate[]> {
    return this.repos.workspaceRepo.listDocumentTemplates(principal.workspaceId, kind);
  }

  async createTemplate(
    principal: Principal,
    input: CreateDocumentTemplateInput,
  ): Promise<DocumentTemplate> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    const template = await this.repos.workspaceRepo.createDocumentTemplate(
      principal.workspaceId,
      input,
    );
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "template",
      action: "created",
      entityId: template.id,
    });
    return template;
  }

  async updateTemplate(
    principal: Principal,
    templateId: TemplateId,
    input: UpdateDocumentTemplateInput,
  ): Promise<DocumentTemplate> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    const template = await this.repos.workspaceRepo.updateDocumentTemplate(
      principal.workspaceId,
      templateId,
      input,
    );
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "template",
      action: "updated",
      entityId: template.id,
    });
    return template;
  }

  async deleteTemplate(principal: Principal, templateId: TemplateId): Promise<void> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);
    await this.repos.workspaceRepo.deleteDocumentTemplate(principal.workspaceId, templateId);
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "template",
      action: "deleted",
      entityId: templateId,
    });
  }

  async applyTemplate(
    principal: Principal,
    templateId: TemplateId,
    input: ApplyDocumentTemplateInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly document: DocumentRecord; readonly nodes?: readonly OutlineNode[] | undefined }> {
    const template = await this.repos.workspaceRepo.getDocumentTemplateById(
      principal.workspaceId,
      templateId,
    );
    if (!template) {
      throw new InkadeError("NOT_FOUND", `Document template "${templateId}" not found`);
    }

    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );
    const preferredPreset =
      template.kind === "outline"
        ? "daily"
        : template.kind === "clip"
          ? "inbox"
          : "research";

    let targetSpace = input.spaceId
      ? allSpaces.find((s) => s.id === input.spaceId)
      : undefined;
    if (input.spaceId && !targetSpace) {
      throw new InkadeError("NOT_FOUND", `Space "${input.spaceId}" not found`);
    }
    if (!targetSpace) {
      targetSpace =
        resolveFallbackSpace(allSpaces, {
          preferredPresets: [preferredPreset],
          fallbackKind: template.kind,
        }) ?? undefined;
    }
    if (!targetSpace) {
      throw new InkadeError("NOT_FOUND", "No target space available for template");
    }
    const targetSpaceId = targetSpace.id;

    const tags = input.tags ?? [];
    assertScope(
      principal.scope,
      "write",
      { entityType: "document", spaceId: targetSpaceId, tags },
      allSpaces,
    );

    const dateStr = input.dailyDate ?? formatUtcIsoDate(new Date());
    const parsedDate = new Date(`${dateStr}T00:00:00Z`);
    const weekday = formatUtcWeekdayName(parsedDate);
    const resolvedTitle =
      input.title ??
      (template.kind === "outline" && input.dailyDate
        ? `Daily · ${input.dailyDate}`
        : `${template.name} · ${dateStr}`);

    const renderedMarkdown = renderTemplateOrThrowValidation(
      template.contentMarkdown,
      {
        date: dateStr,
        weekday,
        space: targetSpace.name,
        title: resolvedTitle,
        ...(input.variables ?? {}),
      },
      templateId,
    );

    if (template.kind === "outline") {
      const doc = input.dailyDate
        ? (
            await this.repos.documentRepo.getOrCreateDailyOutline(
              principal.workspaceId,
              targetSpaceId,
              input.dailyDate,
              resolvedTitle,
            )
          ).document
        : await this.documentService.createDocument(
            principal,
            {
              spaceId: targetSpaceId,
              kind: "outline",
              title: resolvedTitle,
              contentMarkdown: "",
              tags,
              pinned: false,
            },
            ctx,
          );

      const ops = buildOutlineOpsOrThrowValidation(
        doc.id,
        renderedMarkdown,
        principal.actorType === "agent" ? "agent" : "human",
        principal.actorId,
        templateId,
      );
      let nodes: readonly OutlineNode[] = await this.repos.outlineRepo.listOutlineNodes(doc.id);
      if (ops.length > 0) {
        const batchRes = await this.outlineService.batchMutate(
          principal,
          {
            documentId: doc.id,
            operations: ops,
          },
          withSuppressedAudit(ctx),
        );
        nodes = batchRes.nodes;
      }
      return { document: doc, nodes };
    }

    const document = await this.documentService.createDocument(
      principal,
      {
        spaceId: targetSpaceId,
        kind: template.kind,
        title: resolvedTitle,
        contentMarkdown: renderedMarkdown,
        tags,
        pinned: false,
      },
      ctx,
    );
    return { document };
  }
}

/**
 * Renders a template body and converts any non-domain render failure into `400 VALIDATION_ERROR`.
 *
 * A malformed template (invalid syntax) is a caller-input problem, not a server fault: surfacing it
 * as `INTERNAL_ERROR 500` leaks a noisy stack-free 5xx for a request that can never succeed.
 */
function renderTemplateOrThrowValidation(
  template: string,
  variables: Readonly<Record<string, string | number | boolean | null | undefined>>,
  templateId: TemplateId,
): string {
  try {
    return renderTemplateVariables(template, variables);
  } catch (err) {
    throw asInvalidTemplateSyntax(templateId, err);
  }
}

function buildOutlineOpsOrThrowValidation(
  documentId: DocumentRecord["id"],
  markdown: string,
  actorType: "human" | "agent",
  actorId: Parameters<typeof buildTemplateOutlineCreateOps>[3],
  templateId: TemplateId,
): OutlineBatchOperation[] {
  try {
    return buildTemplateOutlineCreateOps(documentId, markdown, actorType, actorId);
  } catch (err) {
    throw asInvalidTemplateSyntax(templateId, err);
  }
}

function asInvalidTemplateSyntax(templateId: TemplateId, err: unknown): unknown {
  if (isInkadeError(err)) return err;
  return new InkadeError(
    "VALIDATION_ERROR",
    `Template "${templateId}" contains invalid template syntax`,
    {
      templateId,
      ...(err instanceof Error ? { reason: err.message } : {}),
    },
  );
}
