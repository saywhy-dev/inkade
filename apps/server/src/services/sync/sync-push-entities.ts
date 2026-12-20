import { CORE_ENTITY_TYPES, InkadeError, resolveSyncOpMetadata, SYNC_LIFECYCLE_TRANSITIONS, SYNC_OP_NAMES } from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import {
  handleEntityKernelSyncOp,
  type SyncEntityKernelOp,
} from "./sync-push-entity-kernel.ts";
import type {
  SyncEntityHandlerDeps,
  SyncEntityOp,
  SyncOpHandledResult,
  SyncPdfEntityOp,
  SyncWorkItemOp,
  SyncWorkspaceEntityOp,
} from "./sync-push-entity-types.ts";
import { handlePdfAnnotationDelete, handlePdfAnnotationUpsert } from "./sync-push-pdf-entities.ts";
import { handleWorkItemSyncOp } from "./sync-push-work-items.ts";
import {
  handleDocumentTemplateDelete,
  handleDocumentTemplateUpsert,
  handlePreferencesPatch,
  handleSavedViewDelete,
  handleSavedViewUpsert,
  handleSpaceArchive,
  handleSpaceDelete,
  handleSpaceUpsert,
  handleWorkspaceTagUpsert,
} from "./sync-push-workspace-entities.ts";

export type { SyncEntityHandlerDeps, SyncEntityOp } from "./sync-push-entity-types.ts";

export async function handleEntitySyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncEntityOp,
  execCtx?: ExecutionContext,
): Promise<SyncOpHandledResult> {
  const serverGroup = resolveSyncOpMetadata(op).serverGroup;
  if (serverGroup === "work_item") {
    return handleWorkItemSyncOp(deps, principal, op as SyncWorkItemOp);
  }
  if (serverGroup === "kernel") {
    return handleEntityKernelSyncOp(deps, principal, op as SyncEntityKernelOp, execCtx);
  }
  return handleWorkspaceRootSyncOp(
    deps,
    principal,
    op as SyncWorkspaceEntityOp | SyncPdfEntityOp,
  );
}

function handleWorkspaceRootSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncWorkspaceEntityOp | SyncPdfEntityOp,
): Promise<SyncOpHandledResult> {
  switch (op.entityType) {
    case CORE_ENTITY_TYPES.byKey.Space:
      if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) return handleSpaceUpsert(deps, principal, op);
      if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Archive) return handleSpaceArchive(deps, principal, op);
      return handleSpaceDelete(deps, principal, op);
    case CORE_ENTITY_TYPES.byKey.DocumentTemplate:
      return op.op === SYNC_OP_NAMES.byKey.ObjectUpsert
        ? handleDocumentTemplateUpsert(deps, principal, op)
        : handleDocumentTemplateDelete(deps, principal, op);
    case CORE_ENTITY_TYPES.byKey.SavedView:
      return op.op === SYNC_OP_NAMES.byKey.ObjectUpsert
        ? handleSavedViewUpsert(deps, principal, op)
        : handleSavedViewDelete(deps, principal, op);
    case CORE_ENTITY_TYPES.byKey.UserPreferences:
      return handlePreferencesPatch(deps, principal, op);
    case CORE_ENTITY_TYPES.byKey.WorkspaceTag:
      return handleWorkspaceTagUpsert(deps, principal, op);
    case CORE_ENTITY_TYPES.byKey.DocumentAsset:
      return op.op === SYNC_OP_NAMES.byKey.ObjectUpsert
        ? handlePdfAnnotationUpsert(deps, principal, op)
        : handlePdfAnnotationDelete(deps, principal, op);
    default: {
      throw new InkadeError("VALIDATION_ERROR", `Unsupported workspace root sync entity type`);
    }
  }
}
