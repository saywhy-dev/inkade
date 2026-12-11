import type { SyncMutationOp } from "@inkade/core";
import type {
  AttachmentRepo,
  DocumentRepo,
  OutlineRepo,
  PreferencesRepo,
  PropertySchemaRepo,
  RevisionLinkRepo,
  SpaceRepo,
  TagRepo,
  WorkspaceRepo,
} from "@inkade/db";

/** Repository ports every entity-family sync handler needs. */
export interface SyncEntityHandlerDeps {
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionLinkRepo: RevisionLinkRepo;
  readonly propertySchemaRepo: PropertySchemaRepo;
  readonly workspaceRepo: WorkspaceRepo;
  readonly preferencesRepo: PreferencesRepo;
  readonly attachmentRepo: AttachmentRepo;
  readonly tagRepo: TagRepo;
}

export type SyncEntityOp = Extract<
  SyncMutationOp,
  {
    kind:
      | "highlight.create"
      | "highlight.patch"
      | "highlight.delete"
      | "highlight_comment.create"
      | "highlight_comment.delete"
      | "space.upsert"
      | "space.archive"
      | "space.delete"
      | "space_property_schema.upsert"
      | "document_template.upsert"
      | "document_template.delete"
      | "saved_view.upsert"
      | "saved_view.delete"
      | "preferences.patch"
      | "pdf_annotation.upsert"
      | "pdf_annotation.delete"
      | "tag.upsert_meta"
      | "attachment.bind_document";
  }
>;

