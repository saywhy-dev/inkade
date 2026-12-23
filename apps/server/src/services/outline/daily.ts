import {
  ACTOR_TYPES,
  DOCUMENT_KINDS,
  InkadeError,
  isValidDailyDate,
  PERMISSION_RANK,
  renderTemplateVariables,
  type DocumentRecord,
  type Space,
  type SpaceId,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { resolveTargetSpaceOrThrow } from "../../lib/default-space-resolver.ts";
import { buildTemplateOutlineCreateOps } from "../../lib/outline-markdown.ts";
import type { Principal } from "../../types.ts";
import { batchMutateOutlineInTx } from "../outline-tx-workflows.ts";
import { getAllWorkspaceSpaces } from "../scope-guard.ts";
import {
  assertOutlineDocScope,
  assertOutlineInlineTagsAllowed,
  publishOutlineEventAfterCommit,
  type DailyOutlineResult,
  type OutlineServiceDeps,
  type PendingOutlineEvent,
} from "./types.ts";

/** Optional overrides for `getOrCreateDailyOutline`; every field defaults to legacy behaviour. */
export interface DailyOutlineOptions {
  /** Explicit target space for a newly created Daily outline (template application). */
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  /** `false` skips the workspace default Daily template (a caller already supplies its own). */
  readonly applyDefaultTemplate?: boolean | undefined;
}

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
    deps.kernel.workspaceAuth,
    principal.workspaceId,
  );
  const dailySpace = resolveTargetSpaceOrThrow(allSpaces, {
    preferredPresets: ["daily"],
    fallbackKind: DOCUMENT_KINDS.byKey.Outline,
    notFoundMessage: "No active outline space available for Daily notes",
  });

  const existingId = await deps.kernel.proseTree.findActiveDailyDocumentId(
    principal.workspaceId,
    dailyDate,
  );
  if (existingId) {
    const existingDoc = await deps.kernel.proseTree.getDocumentById(
      principal.workspaceId,
      existingId,
    );
    if (existingDoc) {
      assertOutlineDocScope(principal, "read", existingDoc, allSpaces);
      const nodes = await deps.kernel.proseTree.listOutlineNodes(existingDoc.id);
      return { document: existingDoc, nodes, created: false };
    }
  }

  assertOutlineDocScope(
    principal,
    "read",
    { spaceId: dailySpace.id, kind: DOCUMENT_KINDS.byKey.Outline, tags: [], trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored },
    allSpaces,
  );
  throw new InkadeError("NOT_FOUND", `Daily outline for "${dailyDate}" not found`);
}

export async function assertDailyOutlineWriteAccessOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  dailyDate: string,
): Promise<void> {
  if (!isValidDailyDate(dailyDate)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid dailyDate "${dailyDate}" (expected YYYY-MM-DD)`,
    );
  }
  const allSpaces = await getAllWorkspaceSpaces(
    deps.kernel.workspaceAuth,
    principal.workspaceId,
  );
  const existingId = await deps.kernel.proseTree.findActiveDailyDocumentId(
    principal.workspaceId,
    dailyDate,
  );
  if (existingId !== null) {
    const existingDoc = await deps.kernel.proseTree.getDocumentById(
      principal.workspaceId,
      existingId,
    );
    if (existingDoc) {
      assertOutlineDocScope(principal, "append", existingDoc, allSpaces);
      return;
    }
  }
  const dailySpace = resolveTargetSpaceOrThrow(allSpaces, {
    preferredPresets: ["daily"],
    fallbackKind: DOCUMENT_KINDS.byKey.Outline,
    notFoundMessage: "No active outline space available for Daily notes",
  });
  assertOutlineDocScope(
    principal,
    "append",
    { spaceId: dailySpace.id, kind: DOCUMENT_KINDS.byKey.Outline, tags: [], trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored },
    allSpaces,
  );
}

export async function getOrCreateDailyOutlineOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  dailyDate: string,
  pendingEvents?: PendingOutlineEvent[],
  ctx?: ExecutionContext,
  options?: DailyOutlineOptions,
): Promise<DailyOutlineResult> {
  if (!isValidDailyDate(dailyDate)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid dailyDate "${dailyDate}" (expected YYYY-MM-DD)`,
    );
  }
  // Reject read-only principals before looking up existing daily rows so POST never leaks date existence via 200 vs 403.
  if (PERMISSION_RANK[principal.scope.permission] < PERMISSION_RANK.append) {
    throw new InkadeError(
      "FORBIDDEN",
      `token permission "${principal.scope.permission}" cannot perform "append"`,
    );
  }
  const allSpaces = await getAllWorkspaceSpaces(
    deps.kernel.workspaceAuth,
    principal.workspaceId,
  );

  // Duplicate detection is workspace-wide (matching the store's date-only uniqueness): resolving
  // the target space first would miss an existing Daily outline that lives in another space.
  const existingId = await deps.kernel.proseTree.findActiveDailyDocumentId(
    principal.workspaceId,
    dailyDate,
  );
  if (existingId !== null) {
    const existingDoc = await deps.kernel.proseTree.getDocumentById(
      principal.workspaceId,
      existingId,
    );
    if (existingDoc) {
      assertOutlineDocScope(principal, "append", existingDoc, allSpaces);
      const nodes = await deps.kernel.proseTree.listOutlineNodes(existingDoc.id);
      return { document: existingDoc, nodes, created: false };
    }
  }

  // Only a caller without an explicit target space falls back to the `daily` preset space, so an
  // explicit `options.spaceId` in a workspace without a daily space is still honoured.
  let targetSpace: Space;
  if (options?.spaceId !== undefined) {
    const explicitSpace = allSpaces.find((space) => space.id === options.spaceId);
    if (!explicitSpace) {
      throw new InkadeError("NOT_FOUND", `Space "${options.spaceId}" not found`);
    }
    targetSpace = explicitSpace;
  } else {
    targetSpace = resolveTargetSpaceOrThrow(allSpaces, {
      preferredPresets: ["daily"],
      fallbackKind: DOCUMENT_KINDS.byKey.Outline,
      notFoundMessage: "No active outline space available for Daily notes",
    });
  }

  assertOutlineDocScope(
    principal,
    "append",
    { spaceId: targetSpace.id, kind: DOCUMENT_KINDS.byKey.Outline, tags: [], trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored },
    allSpaces,
  );

  const { document, created } = await deps.kernel.proseTree.getOrCreateDailyOutline(
    principal.workspaceId,
    targetSpace.id,
    dailyDate,
    options?.title ?? `Daily · ${dailyDate}`,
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

    if (options?.applyDefaultTemplate !== false) {
      await applyDefaultDailyTemplate(
        deps,
        principal,
        targetSpace,
        document,
        dailyDate,
        allSpaces,
        ctx,
      );
    }

    const createdEvent: PendingOutlineEvent = {
      doc: document,
      entity: CORE_ENTITY_TYPES.byKey.Document,
      action: "created",
      entityId: document.id,
    };
    if (pendingEvents) {
      pendingEvents.push(createdEvent);
    } else {
      publishOutlineEventAfterCommit(deps, principal, createdEvent, ctx);
    }
  }

  const nodes = await deps.kernel.proseTree.listOutlineNodes(document.id);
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
  allSpaces: readonly Space[],
  ctx?: ExecutionContext,
): Promise<void> {
  const defaultTemplate = await deps.kernel.workspaceAuth.getDefaultDailyTemplate(
    principal.workspaceId,
  );
  if (!defaultTemplate || defaultTemplate.kind !== DOCUMENT_KINDS.byKey.Outline) return;

  const rendered = renderTemplateVariables(defaultTemplate.contentMarkdown, {
    date: dailyDate,
    weekday: formatUtcWeekdayName(new Date(`${dailyDate}T00:00:00Z`)),
    space: dailySpace.name,
    title: document.title,
  });
  const actorType = principal.actorType === ACTOR_TYPES.byKey.Agent ? "agent" : "human";
  const ops = buildTemplateOutlineCreateOps(
    document.id,
    rendered,
    actorType,
    principal.actorId,
  );
  if (ops.length === 0) return;
  for (const op of ops) {
    if (op.op !== "create") continue;
    assertOutlineInlineTagsAllowed(principal, "append", document, allSpaces, [
      op.contentMarkdown,
      op.noteMarkdown,
    ]);
  }
  const batchCtx = deps.auditService?.ensureActiveBatchContext(principal, ctx);
  await batchMutateOutlineInTx(deps.kernel, principal.workspaceId, document, ops, {
    actorType,
    actorId: principal.actorId,
    ...(batchCtx?.batchId !== undefined ? { batchId: batchCtx.batchId } : {}),
    ...(batchCtx?.executionMode !== undefined ? { executionMode: batchCtx.executionMode } : {}),
  });
}
