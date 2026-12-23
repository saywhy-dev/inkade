import {
  ACTOR_TYPES,
  DOCUMENT_KINDS,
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
  type HumanAgentActorType,
  type OutlineNode,
  type TemplateId,
  type UpdateDocumentTemplateInput,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import {
  withSuppressedAudit,
  type ExecutionContext,
} from "../application/execution-context.ts";
import { resolveFallbackSpace } from "../lib/default-space-resolver.ts";
import { deriveDocumentTrustTier } from "../lib/trust.ts";
import { buildTemplateOutlineCreateOps } from "../lib/outline-markdown.ts";
import type { OutlineBatchOperation } from "@inkade/core";
import type { EntityChange } from "../realtime/entity-events.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import type { DocumentService } from "./document-service.ts";
import type { OutlineService } from "./outline-service.ts";
import { assertAdminPrincipal, assertScope, getAllWorkspaceSpaces, isWorkspaceOwnerPrincipal } from "./scope-guard.ts";
import { publishWorkspaceEntityChanged } from "../realtime/entity-events.ts";

export class TemplateService {
  constructor(
    private readonly kernel: InkadeDbKernel,
    private readonly sseHub: SseHub,
    private readonly documentService: DocumentService,
    private readonly outlineService: OutlineService,
    private readonly auditService?: AuditService,
  ) {}

  async listTemplates(
    principal: Principal,
    kind?: DocumentKind,
  ): Promise<readonly DocumentTemplate[]> {
    return this.kernel.workspaceAuth.listDocumentTemplates(principal.workspaceId, kind);
  }

  /**
   * Template CRUD events carry no document payload, so they only need the post-commit SSE hop:
   * inside a `CommandPipeline` a rolled-back template write must publish nothing.
   */
  private publishTemplateChange(
    principal: Principal,
    change: EntityChange,
    ctx?: ExecutionContext,
  ): void {
    const publish = (): void => {
      publishWorkspaceEntityChanged(this.sseHub, principal, change);
    };
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      if (!ctx?.suppressSse) postCommit.enqueueSse(publish);
      return;
    }
    publish();
  }

  async createTemplate(
    principal: Principal,
    input: CreateDocumentTemplateInput,
    ctx?: ExecutionContext,
  ): Promise<DocumentTemplate> {
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    const template = await this.kernel.workspaceAuth.createDocumentTemplate(
      principal.workspaceId,
      input,
    );
    this.publishTemplateChange(
      principal,
      { entity: "template", action: "created", entityId: template.id },
      ctx,
    );
    return template;
  }

  async updateTemplate(
    principal: Principal,
    templateId: TemplateId,
    input: UpdateDocumentTemplateInput,
    ctx?: ExecutionContext,
  ): Promise<DocumentTemplate> {
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    const template = await this.kernel.workspaceAuth.updateDocumentTemplate(
      principal.workspaceId,
      templateId,
      input,
    );
    this.publishTemplateChange(
      principal,
      { entity: "template", action: "updated", entityId: template.id },
      ctx,
    );
    return template;
  }

  async deleteTemplate(
    principal: Principal,
    templateId: TemplateId,
    ctx?: ExecutionContext,
  ): Promise<void> {
    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    await this.kernel.workspaceAuth.deleteDocumentTemplate(principal.workspaceId, templateId);
    this.publishTemplateChange(
      principal,
      { entity: "template", action: "deleted", entityId: templateId },
      ctx,
    );
  }

  async applyTemplate(
    principal: Principal,
    templateId: TemplateId,
    input: ApplyDocumentTemplateInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly document: DocumentRecord; readonly nodes?: readonly OutlineNode[] | undefined }> {
    const template = await this.kernel.workspaceAuth.getDocumentTemplateById(
      principal.workspaceId,
      templateId,
    );
    if (!template) {
      throw new InkadeError("NOT_FOUND", `Document template "${templateId}" not found`);
    }

    const allSpaces = await getAllWorkspaceSpaces(this.kernel, principal.workspaceId);
    const preferredPreset =
      template.kind === DOCUMENT_KINDS.byKey.Outline
        ? "daily"
        : template.kind === DOCUMENT_KINDS.byKey.Clip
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
    const templateTrustTier = deriveDocumentTrustTier(
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        kind: template.kind,
        sourceUrl: null,
        sourceMeta: null,
        properties: null,
        lastEditedByType: principal.actorType,
      },
      { isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal) },
    );
    assertScope(
      principal.scope,
      "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: targetSpaceId,
        tags,
        trustTier: templateTrustTier,
      },
      allSpaces,
    );

    const dateStr = input.dailyDate ?? formatUtcIsoDate(new Date());
    const parsedDate = new Date(`${dateStr}T00:00:00Z`);
    const weekday = formatUtcWeekdayName(parsedDate);
    const resolvedTitle =
      input.title ??
      (template.kind === DOCUMENT_KINDS.byKey.Outline && input.dailyDate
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

    if (template.kind === DOCUMENT_KINDS.byKey.Outline) {
      const doc = input.dailyDate
        ? (
            await this.outlineService.getOrCreateDailyOutline(
              principal,
              input.dailyDate,
              withSuppressedAudit(ctx),
              {
                spaceId: targetSpaceId,
                title: resolvedTitle,
                applyDefaultTemplate: false,
              },
            )
          ).document
        : await this.documentService.createDocument(
            principal,
            {
              spaceId: targetSpaceId,
              kind: DOCUMENT_KINDS.byKey.Outline,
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
        principal.actorType === ACTOR_TYPES.byKey.Agent ? "agent" : "human",
        principal.actorId,
        templateId,
      );
      let nodes: readonly OutlineNode[] = await this.kernel.proseTree.listOutlineNodes(doc.id);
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
      this.stampAuditTarget(ctx, doc);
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
    this.stampAuditTarget(ctx, document);
    return { document };
  }

  /**
   * Fills the resolved target ids into the caller's audit sink.
   *
   * `action` and `reversible` stay owned by the enclosing command (`create_from_template`): a
   * template-applied Daily outline must not turn into a generic `daily_outline.create` row or an
   * invalid `reversible: true`.
   */
  private stampAuditTarget(ctx: ExecutionContext | undefined, document: DocumentRecord): void {
    const sink = ctx?.auditSink;
    if (!sink) return;
    sink.spaceId = document.spaceId;
    sink.documentId = document.id;
    sink.resource = `document:${document.id}`;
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
  actorType: HumanAgentActorType,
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
