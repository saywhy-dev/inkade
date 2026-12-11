import type { Principal } from "../../types.ts";
import { handleEntityKernelSyncOp } from "./sync-push-entity-kernel.ts";
import type { SyncEntityHandlerDeps, SyncEntityOp, SyncOpHandledResult } from "./sync-push-entity-types.ts";
import { handlePdfAnnotationDelete, handlePdfAnnotationUpsert } from "./sync-push-pdf-entities.ts";
import { handleTagUpsertMeta } from "./sync-push-tag-attachment.ts";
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
} from "./sync-push-workspace-entities.ts";

export type { SyncEntityHandlerDeps, SyncEntityOp } from "./sync-push-entity-types.ts";

export async function handleEntitySyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncEntityOp,
): Promise<SyncOpHandledResult> {
  switch (op.kind) {
    case "task.create":
    case "task.update":
    case "task.delete":
    case "project.create":
    case "project.update":
    case "project.delete":
    case "project_milestone.upsert":
    case "project_milestone.delete":
    case "workflow_state.upsert":
    case "workflow_state.delete":
      return handleWorkItemSyncOp(deps, principal, op);
    case "entity_comment.create":
    case "entity_comment.update":
    case "entity_comment.delete":
    case "entity_link.create":
    case "entity_link.update":
    case "entity_link.delete":
    case "tag.attach":
    case "tag.detach":
    case "attachment.bind_entity":
    case "attachment.unbind_entity":
    case "entity_property_schema.upsert":
    case "entity_property_schema.delete":
      return handleEntityKernelSyncOp(deps, principal, op);
    case "space.upsert":
      return handleSpaceUpsert(deps, principal, op);
    case "space.archive":
      return handleSpaceArchive(deps, principal, op);
    case "space.delete":
      return handleSpaceDelete(deps, principal, op);
    case "document_template.upsert":
      return handleDocumentTemplateUpsert(deps, principal, op);
    case "document_template.delete":
      return handleDocumentTemplateDelete(deps, principal, op);
    case "saved_view.upsert":
      return handleSavedViewUpsert(deps, principal, op);
    case "saved_view.delete":
      return handleSavedViewDelete(deps, principal, op);
    case "preferences.patch":
      return handlePreferencesPatch(deps, principal, op);
    case "pdf_annotation.upsert":
      return handlePdfAnnotationUpsert(deps, principal, op);
    case "pdf_annotation.delete":
      return handlePdfAnnotationDelete(deps, principal, op);
    case "tag.upsert_meta":
      return handleTagUpsertMeta(deps, principal, op);
  }
}
