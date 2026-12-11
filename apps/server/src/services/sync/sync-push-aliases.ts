import {
  computeScopeHash,
  isInkadeError,
  type InkadeErrorCode,
  type SyncEntityType,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushErrorCode,
  type SyncPushMutationResult,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { resolvePrincipalActorKey } from "../scope-guard.ts";
import { SyncRejectedError } from "./sync-push-entity-types.ts";

export class GroupRollbackSignal extends Error {
  readonly failingIndex: number;
  readonly failedResult: SyncPushMutationResult;

  constructor(failingIndex: number, failedResult: SyncPushMutationResult) {
    super(failedResult.errorMessage ?? "Atomic sync push group failed");
    this.failingIndex = failingIndex;
    this.failedResult = failedResult;
  }
}

export interface PushExecutionUnit {
  readonly kind: "single" | "group";
  readonly groupId?: string | undefined;
  readonly slots: readonly { readonly index: number; readonly envelope: SyncMutationEnvelope }[];
}

export function buildScopedIdempotencyClientKey(principal: Principal, clientId: string): string {
  const actorKey = resolvePrincipalActorKey(principal);
  const scopeHash = computeScopeHash(principal.scope);
  return `${clientId}::${actorKey}::${scopeHash}`;
}

export function partitionMutationsIntoUnits(
  mutations: readonly SyncMutationEnvelope[],
): PushExecutionUnit[] {
  const units: PushExecutionUnit[] = [];
  const groupUnitById = new Map<
    string,
    { index: number; envelope: SyncMutationEnvelope }[]
  >();

  for (let index = 0; index < mutations.length; index += 1) {
    const envelope = mutations[index]!;
    const groupId = envelope.groupId?.trim();
    if (!groupId) {
      units.push({ kind: "single", slots: [{ index, envelope }] });
      continue;
    }
    let bucket = groupUnitById.get(groupId);
    if (!bucket) {
      bucket = [];
      groupUnitById.set(groupId, bucket);
      units.push({ kind: "group", groupId, slots: bucket });
    }
    bucket.push({ index, envelope });
  }
  return units;
}

export const RESULT_ENTITY_TYPE_BY_OP_KIND = {
  "document.create": "document",
  "document.update_content": "document",
  "document.patch_meta": "document",
  "document.trash": "document",
  "document.restore": "document",
  "outline.batch": "document",
  "daily.append": "document",
  "task.create": "task",
  "task.update": "task",
  "task.delete": "task",
  "project.create": "project",
  "project.update": "project",
  "project.delete": "project",
  "project_milestone.upsert": "project_milestone",
  "project_milestone.delete": "project_milestone",
  "workflow_state.upsert": "workflow_state",
  "workflow_state.delete": "workflow_state",
  "entity_comment.create": "entity_comment",
  "entity_comment.update": "entity_comment",
  "entity_comment.delete": "entity_comment",
  "entity_link.create": "entity_link",
  "entity_link.update": "entity_link",
  "entity_link.delete": "entity_link",
  "tag.attach": "entity_tag",
  "tag.detach": "entity_tag",
  "attachment.bind_entity": "entity_attachment",
  "attachment.unbind_entity": "entity_attachment",
  "entity_property_schema.upsert": "entity_property_schema",
  "entity_property_schema.delete": "entity_property_schema",
  "space.upsert": "space",
  "space.archive": "space",
  "space.delete": "space",
  "document_template.upsert": "document_template",
  "document_template.delete": "document_template",
  "saved_view.upsert": "saved_view",
  "saved_view.delete": "saved_view",
  "preferences.patch": "user_preferences",
  "pdf_annotation.upsert": "document_asset",
  "pdf_annotation.delete": "document_asset",
  "tag.upsert_meta": "workspace_tag",
} as const satisfies Record<SyncMutationOp["kind"], SyncEntityType>;

export function extractOpEntityId(op: SyncMutationOp): string {
  return op.kind === "daily.append" ? op.nodeId : op.entityId;
}

function mapInkadeErrorCode(code: InkadeErrorCode): SyncPushErrorCode {
  switch (code) {
    case "NOT_FOUND":
    case "FORBIDDEN":
    case "UNAUTHORIZED":
    case "SESSION_EXPIRED":
    case "TOKEN_REVOKED":
    case "VALIDATION_ERROR":
    case "CONFLICT":
    case "VERSION_CONFLICT":
    case "INVALID_PARENT_CYCLE":
    case "SECTION_NOT_FOUND":
    case "HARD_DELETE_BLOCKED":
    case "RATE_LIMITED":
    case "INTERNAL_ERROR":
      return code;
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

function isSqlitePrimaryKeyCollision(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message;
  const code = (err as { code?: unknown }).code;
  return (
    code === "SQLITE_CONSTRAINT_PRIMARYKEY" ||
    (msg.includes("UNIQUE constraint failed:") && msg.includes(".id")) ||
    msg.includes("PRIMARY KEY constraint failed")
  );
}

export function mapMutationErrorToRejectedResult(
  mutationId: string,
  op: SyncMutationOp,
  err: unknown,
): SyncPushMutationResult {
  const base = {
    mutationId,
    status: "rejected" as const,
    entityType: RESULT_ENTITY_TYPE_BY_OP_KIND[op.kind],
    entityId: extractOpEntityId(op),
  };
  if (err instanceof SyncRejectedError) {
    return { ...base, errorCode: err.errorCode, errorMessage: err.message };
  }
  if (isInkadeError(err)) {
    return { ...base, errorCode: mapInkadeErrorCode(err.code), errorMessage: err.message };
  }
  if (isSqlitePrimaryKeyCollision(err)) {
    return {
      ...base,
      errorCode: "FORBIDDEN",
      errorMessage: "Entity ID belongs to another workspace or conflicts with existing ownership",
    };
  }
  if (err instanceof Error && err.name === "ZodError") {
    return { ...base, errorCode: "VALIDATION_ERROR", errorMessage: err.message };
  }
  return {
    ...base,
    errorCode: "INTERNAL_ERROR",
    errorMessage: err instanceof Error ? err.message : "Unknown sync push error",
  };
}
