import type {
  CustomEntityType,
  DocumentArtifactId,
  DocumentAssetId,
  DocumentId,
  InkadeEntityKind,
  InkadeEvent,
  ProjectId,
  SpaceId,
  TaskId,
} from "@inkade/core";
import { inkadeInvalidations, type InvalidationSink } from "./query-invalidations.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core/pure";

function isCustomEntityKind(entity: InkadeEntityKind): entity is CustomEntityType {
  return entity.startsWith("custom:");
}

export type EntityInvalidationHandler = (
  sink: InvalidationSink,
  event: InkadeEvent<"entity.changed">,
) => void;

function handleArtifactChanged(
  sink: InvalidationSink,
  event: InkadeEvent<"entity.changed">,
): void {
  const targetDocId = event.payload.relatedDocumentId ?? event.documentId;
  inkadeInvalidations.artifactChanged(sink, {
    ...(event.payload.entityId ? { artifactId: event.payload.entityId as DocumentArtifactId } : {}),
    ...(targetDocId ? { documentId: targetDocId } : {}),
  });
}

export type BuiltinInkadeEntityKind = Exclude<InkadeEntityKind, CustomEntityType>;

export const ENTITY_INVALIDATION_DISPATCH: Readonly<
  Record<BuiltinInkadeEntityKind, EntityInvalidationHandler>
> = {
  workspace: (sink) => {
    inkadeInvalidations.workspacesChanged(sink);
    inkadeInvalidations.workspaceCounters(sink);
  },
  object_type: (sink) => {
    inkadeInvalidations.objectTypeChanged(sink);
  },
  space: (sink, event) => {
    inkadeInvalidations.spaceChanged(
      sink,
      event.payload.entityId ? (event.payload.entityId as SpaceId) : undefined,
    );
  },
  workflow_state: (sink) => {
    inkadeInvalidations.workflowStateChanged(sink);
  },
  project: (sink, event) => {
    inkadeInvalidations.projectChanged(
      sink,
      event.payload.projectId ??
        (event.payload.entityId ? (event.payload.entityId as ProjectId) : undefined),
    );
  },
  project_milestone: (sink, event) => {
    inkadeInvalidations.projectChanged(sink, event.payload.projectId ?? undefined);
  },
  document: (sink, event) => {
    const docId =
      event.documentId ??
      (event.payload.target?.entityType === CORE_ENTITY_TYPES.byKey.Document
        ? (event.payload.target.entityId as DocumentId)
        : undefined);
    inkadeInvalidations.documentChanged(sink, {
      ...(docId ? { documentId: docId } : {}),
      ...(event.documentKind ? { kind: event.documentKind } : {}),
    });
  },
  outline_node: (sink, event) => {
    inkadeInvalidations.outlineChanged(
      sink,
      event.payload.relatedDocumentId ?? event.documentId,
    );
  },
  task: (sink, event) => {
    inkadeInvalidations.taskChanged(
      sink,
      event.payload.taskId ??
        (event.payload.entityId ? (event.payload.entityId as TaskId) : undefined),
    );
  },
  task_reminder: (sink, event) => {
    inkadeInvalidations.taskChanged(sink, event.payload.taskId ?? undefined);
  },
  focus_session: (sink, event) => {
    inkadeInvalidations.taskChanged(sink, event.payload.taskId ?? undefined);
  },
  entity_tag: (sink) => {
    inkadeInvalidations.tagsChanged(sink);
  },
  entity_comment: (sink, event) => {
    inkadeInvalidations.entityCommentChanged(sink, {
      ...(event.payload.target ? { targetType: event.payload.target.entityType, targetId: event.payload.target.entityId } : {}),
      ...(event.payload.commentId ? { commentId: event.payload.commentId } : {}),
    });
  },
  entity_link: (sink, event) => {
    inkadeInvalidations.entityLinkChanged(
      sink,
      event.payload.relatedDocumentId ?? event.documentId,
    );
  },
  object_blob: (sink, event) => {
    inkadeInvalidations.attachmentBound(sink, event.payload.target ?? undefined);
  },
  attachment_meta: (sink, event) => {
    inkadeInvalidations.attachmentBound(sink, event.payload.target ?? undefined);
  },
  entity_property_schema: (sink) => {
    inkadeInvalidations.propertySchemaChanged(sink);
  },
  entity_property_index: (sink) => {
    inkadeInvalidations.propertySchemaChanged(sink);
  },
  document_template: (sink) => {
    inkadeInvalidations.templateChanged(sink);
  },
  template: (sink) => {
    inkadeInvalidations.templateChanged(sink);
  },
  saved_view: (sink) => {
    inkadeInvalidations.savedViewChanged(sink);
  },
  workspace_tag: (sink) => {
    inkadeInvalidations.tagsChanged(sink);
  },
  user_preferences: (sink) => {
    inkadeInvalidations.preferencesChanged(sink);
  },
  preferences: (sink) => {
    inkadeInvalidations.preferencesChanged(sink);
  },
  context_pack: (sink) => {
    inkadeInvalidations.contextPackChanged(sink);
  },
  calendar_event: (sink) => {
    inkadeInvalidations.calendarChanged(sink);
  },
  thread_binding: (sink) => {
    inkadeInvalidations.threadBindingChanged(sink);
  },
  document_asset: (sink, event) => {
    const targetDocId = event.payload.relatedDocumentId ?? event.documentId;
    inkadeInvalidations.pdfAssetChanged(sink, {
      ...(event.payload.entityId ? { assetId: event.payload.entityId as DocumentAssetId } : {}),
      ...(targetDocId ? { documentId: targetDocId } : {}),
    });
  },
  document_artifact: handleArtifactChanged,
  artifact: handleArtifactChanged,
  rss_feed: (sink) => {
    inkadeInvalidations.rssFeedChanged(sink);
  },
  ingest_webhook: (sink) => {
    inkadeInvalidations.ingestWebhookChanged(sink);
  },
  briefing_job: (sink) => {
    inkadeInvalidations.briefingChanged(sink);
  },
  briefing_run: (sink, event) => {
    inkadeInvalidations.briefingChanged(sink);
    if (event.payload.action === "succeeded") {
      inkadeInvalidations.documentChanged(sink, {
        ...(event.documentId ? { documentId: event.documentId } : {}),
      });
      inkadeInvalidations.outlineChanged(sink, event.documentId);
      inkadeInvalidations.auditChanged(sink);
    } else if (event.payload.action === "failed") {
      inkadeInvalidations.auditChanged(sink);
    }
  },
};

/** Dispatches query invalidations for `entity.changed`, including dynamic `custom:*` entity types. */
export function dispatchEntityInvalidation(
  sink: InvalidationSink,
  event: InkadeEvent<"entity.changed">,
): void {
  const entity = event.payload.entity;
  if (isCustomEntityKind(entity)) {
    inkadeInvalidations.customObjectChanged(sink);
    return;
  }
  const dispatch = ENTITY_INVALIDATION_DISPATCH[entity];
  dispatch?.(sink, event);
}
