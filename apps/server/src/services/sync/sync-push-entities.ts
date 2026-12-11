import type { SyncOpHandledResult } from "./sync-push-document.ts";
import type { SyncEntityHandlerDeps, SyncEntityOp } from "./sync-push-entity-types.ts";
import type { Principal } from "../../types.ts";
import {
  handleHighlightCommentCreate,
  handleHighlightCommentDelete,
  handleHighlightCreate,
  handleHighlightDelete,
  handleHighlightPatch,
} from "./sync-push-highlight-entities.ts";
import {
  handleDocumentTemplateDelete,
  handleDocumentTemplateUpsert,
  handlePreferencesPatch,
  handleSavedViewDelete,
  handleSavedViewUpsert,
  handleSpaceArchive,
  handleSpaceDelete,
  handleSpacePropertySchemaUpsert,
  handleSpaceUpsert,
} from "./sync-push-workspace-entities.ts";
import {
  handlePdfAnnotationDelete,
  handlePdfAnnotationUpsert,
} from "./sync-push-pdf-entities.ts";
import {
  handleAttachmentBindDocument,
  handleTagUpsertMeta,
} from "./sync-push-tag-attachment.ts";

export type { SyncEntityHandlerDeps, SyncEntityOp } from "./sync-push-entity-types.ts";

/**
 * Entity-family dispatcher. Each op is handled by a domain module
 * (highlights / workspace-space / pdf) so no single file owns every entity type.
 */
export async function handleEntitySyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncEntityOp,
): Promise<SyncOpHandledResult> {
  switch (op.kind) {
    case "highlight.create":
      return handleHighlightCreate(deps, principal, op);
    case "highlight.patch":
      return handleHighlightPatch(deps, principal, op);
    case "highlight.delete":
      return handleHighlightDelete(deps, principal, op);
    case "highlight_comment.create":
      return handleHighlightCommentCreate(deps, principal, op);
    case "highlight_comment.delete":
      return handleHighlightCommentDelete(deps, principal, op);
    case "space.upsert":
      return handleSpaceUpsert(deps, principal, op);
    case "space.archive":
      return handleSpaceArchive(deps, principal, op);
    case "space.delete":
      return handleSpaceDelete(deps, principal, op);
    case "space_property_schema.upsert":
      return handleSpacePropertySchemaUpsert(deps, principal, op);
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
    case "attachment.bind_document":
      return handleAttachmentBindDocument(deps, principal, op);
  }
}
