import {
  formatUtcWeekdayName,
  InkadeError,
  isValidDailyDate,
  renderTemplateVariables,
} from "@inkade/core";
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
    const defaultTemplate = await deps.repos.workspaceRepo.getDefaultDailyTemplate(
      principal.workspaceId,
    );
    if (defaultTemplate && defaultTemplate.contentMarkdown.trim().length > 0) {
      const parsedDate = new Date(`${dailyDate}T00:00:00Z`);
      const rendered = renderTemplateVariables(defaultTemplate.contentMarkdown, {
        date: dailyDate,
        weekday: formatUtcWeekdayName(parsedDate),
        space: dailySpace.name,
        title: document.title,
      });
      const ops = buildTemplateOutlineCreateOps(
        document.id,
        rendered,
        principal.actorType === "agent" ? "agent" : "human",
        principal.actorId,
      );
      if (ops.length > 0) {
        await batchMutateOutlineInTx(deps.repos, principal.workspaceId, document, ops, {
          actorType: principal.actorType === "agent" ? "agent" : "human",
          actorId: principal.actorId,
        });
      }
    }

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
