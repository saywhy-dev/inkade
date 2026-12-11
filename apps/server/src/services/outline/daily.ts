import {
  InkadeError,
  isValidDailyDate,
  renderTemplateVariables,
  type DocumentRecord,
  type Space,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { resolveTargetSpaceOrThrow } from "../../lib/default-space-resolver.ts";
import { buildTemplateOutlineCreateOps } from "../../lib/outline-markdown.ts";
import type { Principal } from "../../types.ts";
import { batchMutateOutlineInTx } from "../outline-tx-workflows.ts";
import { getAllWorkspaceSpaces } from "../scope-guard.ts";
import {
  assertOutlineDocScope,
  publishOutlineChanged,
  type DailyOutlineResult,
  type OutlineServiceDeps,
  type PendingOutlineEvent,
} from "./types.ts";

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
  const allSpaces = await getAllWorkspaceSpaces(
    deps.repos.spaceRepo,
    principal.workspaceId,
  );
  const dailySpace = resolveTargetSpaceOrThrow(allSpaces, {
    preferredPresets: ["daily"],
    fallbackKind: "outline",
    notFoundMessage: "No active outline space available for Daily notes",
  });

  const existingDocs = await deps.repos.documentRepo.listDocumentSummaries(
    principal.workspaceId,
    {
      spaceId: dailySpace.id,
      kind: "outline",
      limit: 50,
    },
  );
  const existingSummary = existingDocs.find((d) => d.dailyDate === dailyDate);
  if (existingSummary) {
    const existingDoc = await deps.repos.documentRepo.getDocumentById(
      principal.workspaceId,
      existingSummary.id,
    );
    if (existingDoc) {
      assertOutlineDocScope(principal, "read", existingDoc, allSpaces);
      const nodes = await deps.repos.outlineRepo.listOutlineNodes(existingDoc.id);
      return { document: existingDoc, nodes, created: false };
    }
  }

  assertOutlineDocScope(
    principal,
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
  const allSpaces = await getAllWorkspaceSpaces(
    deps.repos.spaceRepo,
    principal.workspaceId,
  );
  const dailySpace = resolveTargetSpaceOrThrow(allSpaces, {
    preferredPresets: ["daily"],
    fallbackKind: "outline",
    notFoundMessage: "No active outline space available for Daily notes",
  });

  const existingDocs = await deps.repos.documentRepo.listDocumentSummaries(
    principal.workspaceId,
    {
      spaceId: dailySpace.id,
      kind: "outline",
      limit: 50,
    },
  );
  const existingSummary = existingDocs.find((d) => d.dailyDate === dailyDate);
  if (existingSummary) {
    const existingDoc = await deps.repos.documentRepo.getDocumentById(
      principal.workspaceId,
      existingSummary.id,
    );
    if (existingDoc) {
      assertOutlineDocScope(principal, "read", existingDoc, allSpaces);
      const nodes = await deps.repos.outlineRepo.listOutlineNodes(existingDoc.id);
      return { document: existingDoc, nodes, created: false };
    }
  }

  assertOutlineDocScope(
    principal,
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
    await deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "daily_outline.create",
        fallbackResource: `document:${document.id}`,
        action: "daily_outline.create",
        resource: `document:${document.id}`,
        spaceId: document.spaceId,
        documentId: document.id,
        summary: `Auto-create Daily outline ${dailyDate}`,
        reversible: true,
      },
      ctx,
    );

    await applyDefaultDailyTemplate(deps, principal, dailySpace, document, dailyDate);
    if (pendingEvents) {
      pendingEvents.push({
        doc: document,
        entity: "document",
        action: "created",
        entityId: document.id,
      });
    } else {
      publishOutlineChanged(deps.sseHub, principal, document, {
        entity: "document",
        action: "created",
        entityId: document.id,
      });
    }
  }

  const nodes = await deps.repos.outlineRepo.listOutlineNodes(document.id);
  return { document, nodes, created };
}

function formatUtcWeekdayName(date: Date): string {
  const names = [
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
  ] as const;
  return names[date.getUTCDay()] ?? "";
}

async function applyDefaultDailyTemplate(
  deps: OutlineServiceDeps,
  principal: Principal,
  dailySpace: Space,
  document: DocumentRecord,
  dailyDate: string,
): Promise<void> {
  const defaultTemplate = await deps.repos.workspaceRepo.getDefaultDailyTemplate(
    principal.workspaceId,
  );
  if (!defaultTemplate || defaultTemplate.kind !== "outline") return;

  const rendered = renderTemplateVariables(defaultTemplate.contentMarkdown, {
    date: dailyDate,
    weekday: formatUtcWeekdayName(new Date(`${dailyDate}T00:00:00Z`)),
    space: dailySpace.name,
    title: document.title,
  });
  const actorType = principal.actorType === "agent" ? "agent" : "human";
  const ops = buildTemplateOutlineCreateOps(
    document.id,
    rendered,
    actorType,
    principal.actorId,
  );
  if (ops.length === 0) return;
  await batchMutateOutlineInTx(deps.repos, principal.workspaceId, document, ops, {
    actorType,
    actorId: principal.actorId,
  });
}
