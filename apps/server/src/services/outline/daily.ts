import {
  evaluateScopeAccess,
  formatUtcWeekdayName,
  InkadeError,
  isValidDailyDate,
  renderTemplateVariables,
  type DocumentRecord,
  type Space,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { resolveTargetSpaceOrThrow } from "../../lib/default-space-resolver.ts";
import { buildTemplateOutlineCreateOps } from "../../lib/outline-markdown.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import { batchMutateOutlineInTx } from "../outline-tx-workflows.ts";
import { assertScope, getAllWorkspaceSpaces } from "../scope-guard.ts";
import type { DailyOutlineResult, OutlineServiceDeps, PendingOutlineEvent } from "./types.ts";

export async function getDailyOutlineOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  dailyDate: string,
): Promise<DailyOutlineResult> {
  if (!isValidDailyDate(dailyDate)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid dailyDate "${dailyDate}" (expected YYYY-MM-DD)`,
    );
  }

  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  const dailySpace = resolveTargetSpaceOrThrow(allSpaces, {
    preferredPresets: ["daily"],
    fallbackKind: "outline",
    allowFirstActiveFallback: false,
    notFoundMessage: "Daily outline space not found",
  });

  const existingDocId = await deps.repos.documentRepo.findActiveDailyDocumentId(
    principal.workspaceId,
    dailyDate,
  );

  if (existingDocId) {
    const existingDoc = await deps.repos.documentRepo.getDocumentById(
      principal.workspaceId,
      existingDocId,
    );
    if (existingDoc) {
      assertScope(
        principal.scope,
        "read",
        { spaceId: existingDoc.spaceId, kind: existingDoc.kind, tags: existingDoc.tags },
        allSpaces,
      );
      const nodes = await deps.repos.outlineRepo.listOutlineNodes(existingDoc.id);
      return { document: existingDoc, nodes, created: false };
    }
  }

  assertScope(
    principal.scope,
    "read",
    { spaceId: dailySpace.id, kind: "outline", tags: [] },
    allSpaces,
  );

  throw new InkadeError("NOT_FOUND", `Daily outline for "${dailyDate}" not found`);
}

export async function getOrCreateDailyOutlineOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  dailyDate: string,
  pendingEvents?: PendingOutlineEvent[],
  ctx?: ExecutionContext,
): Promise<DailyOutlineResult> {
  if (!isValidDailyDate(dailyDate)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid dailyDate "${dailyDate}" (expected YYYY-MM-DD)`,
    );
  }

  const allSpaces = await getAllWorkspaceSpaces(deps.repos.spaceRepo, principal.workspaceId);
  const dailySpace = resolveTargetSpaceOrThrow(allSpaces, {
    preferredPresets: ["daily"],
    fallbackKind: "outline",
    allowFirstActiveFallback: false,
    notFoundMessage: "Daily outline space not found",
  });

  // Read-only principals never get an implicit write: serve the existing Daily (404 when absent)
  // instead of failing with a 403 that reveals the append requirement.
  const canAppend =
    evaluateScopeAccess(
      principal.scope,
      "append",
      { spaceId: dailySpace.id, kind: "outline", tags: [] },
      allSpaces,
    ).allowed;
  if (!canAppend) {
    return getDailyOutlineOp(deps, principal, dailyDate);
  }

  const existingDocId = await deps.repos.documentRepo.findActiveDailyDocumentId(
    principal.workspaceId,
    dailyDate,
  );

  if (existingDocId) {
    const existingDoc = await deps.repos.documentRepo.getDocumentById(
      principal.workspaceId,
      existingDocId,
    );
    if (existingDoc) {
      assertScope(
        principal.scope,
        "read",
        { spaceId: existingDoc.spaceId, kind: existingDoc.kind, tags: existingDoc.tags },
        allSpaces,
      );
      const nodes = await deps.repos.outlineRepo.listOutlineNodes(existingDoc.id);
      return { document: existingDoc, nodes, created: false };
    }
  }

  assertScope(
    principal.scope,
    "append",
    { spaceId: dailySpace.id, kind: "outline", tags: [] },
    allSpaces,
  );

  const { document, created } = await deps.repos.documentRepo.getOrCreateDailyOutline(
    principal.workspaceId,
    dailySpace.id,
    dailyDate,
    `Daily · ${dailyDate}`,
  );

  if (created) {
    // Daily documents are created implicitly by a GET/resource read, so the creation must be
    // attributable in the audit log (it previously left no trace).
    await deps.auditService?.recordPrincipalEvent(
      principal,
      {
        transport: ctx?.transport ?? "rest",
        action: "daily_outline.create",
        resource: `document:${document.id}`,
        spaceId: document.spaceId,
        documentId: document.id,
        decision: "allowed",
        summary: `Created daily outline "${document.title}"`,
        reversible: true,
        executionMode: "autonomous",
      },
      ctx,
    );
    await applyDefaultDailyTemplate(deps, principal, dailySpace, dailyDate, document);

    const createdEvent: PendingOutlineEvent = {
      doc: document,
      payload: {
        entity: "document",
        action: "created",
        entityId: document.id,
      },
      notifyDocumentChanged: false,
    };
    if (pendingEvents) {
      pendingEvents.push(createdEvent);
    } else {
      publishDocumentEntityChanged(deps.sseHub, principal, document, createdEvent.payload);
    }
  }

  const nodes = await deps.repos.outlineRepo.listOutlineNodes(document.id);
  return { document, nodes, created };
}

/** Renders the workspace's default daily template into a freshly created Daily outline. */
async function applyDefaultDailyTemplate(
  deps: OutlineServiceDeps,
  principal: Principal,
  dailySpace: Space,
  dailyDate: string,
  document: DocumentRecord,
): Promise<void> {
  const defaultTemplate = await deps.repos.workspaceRepo.getDefaultDailyTemplate(
    principal.workspaceId,
  );
  if (!defaultTemplate || defaultTemplate.contentMarkdown.trim().length === 0) return;

  const rendered = renderTemplateVariables(defaultTemplate.contentMarkdown, {
    date: dailyDate,
    weekday: formatUtcWeekdayName(new Date(`${dailyDate}T00:00:00Z`)),
    space: dailySpace.name,
    title: document.title,
  });
  const actorType = principal.actorType === "agent" ? "agent" : "human";
  const ops = buildTemplateOutlineCreateOps(document.id, rendered, actorType, principal.actorId);
  if (ops.length === 0) return;
  await batchMutateOutlineInTx(deps.repos, principal.workspaceId, document, ops, {
    actorType,
    actorId: principal.actorId,
  });
}
