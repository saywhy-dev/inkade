import { InkadeError, resolveSyncOpMetadata } from "@inkade/core";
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
    case "space":
      if (op.op === "object.upsert") return handleSpaceUpsert(deps, principal, op);
      if (op.transition === "archive") return handleSpaceArchive(deps, principal, op);
      return handleSpaceDelete(deps, principal, op);
    case "document_template":
      return op.op === "object.upsert"
        ? handleDocumentTemplateUpsert(deps, principal, op)
        : handleDocumentTemplateDelete(deps, principal, op);
    case "saved_view":
      return op.op === "object.upsert"
        ? handleSavedViewUpsert(deps, principal, op)
        : handleSavedViewDelete(deps, principal, op);
    case "user_preferences":
      return handlePreferencesPatch(deps, principal, op);
    case "workspace_tag":
      return handleWorkspaceTagUpsert(deps, principal, op);
    case "document_asset":
      return op.op === "object.upsert"
        ? handlePdfAnnotationUpsert(deps, principal, op)
        : handlePdfAnnotationDelete(deps, principal, op);
    default: {
      throw new InkadeError("VALIDATION_ERROR", `Unsupported workspace root sync entity type`);
    }
  }
}
