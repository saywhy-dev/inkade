import type {
  DocumentArtifactId,
  DocumentAssetId,
  InkadeEntityKind,
  InkadeEvent,
} from "@inkade/core";
import { inkadeInvalidations, type InvalidationSink } from "./query-invalidations.ts";

export type EntityInvalidationHandler = (
  sink: InvalidationSink,
  event: InkadeEvent<"entity.changed">,
) => void;

export const ENTITY_INVALIDATION_DISPATCH: Readonly<
  Record<InkadeEntityKind, EntityInvalidationHandler>
> = {
  space: (sink) => {
    inkadeInvalidations.spaceChanged(sink);
  },
  space_schema: (sink) => {
    inkadeInvalidations.spaceSchemaChanged(sink);
  },
  document: (sink, event) => {
    inkadeInvalidations.documentChanged(sink, {
      ...(event.documentId ? { documentId: event.documentId } : {}),
      ...(event.documentKind ? { kind: event.documentKind } : {}),
    });
  },
  calendar_subscription: (sink) => {
    inkadeInvalidations.calendarChanged(sink);
  },
  outline: (sink, event) => {
    inkadeInvalidations.outlineChanged(sink, event.documentId);
  },
  thread_binding: (sink) => {
    inkadeInvalidations.threadBindingChanged(sink);
  },
  highlight: (sink, event) => {
    const { action, highlightId } = event.payload;
    inkadeInvalidations.highlightChanged(sink, {
      ...(event.documentId ? { documentId: event.documentId } : {}),
      ...((action === "commented" || action === "resolved") && highlightId
        ? { highlightId }
        : {}),
    });
  },
  template: (sink) => {
    inkadeInvalidations.templateChanged(sink);
  },
  share_link: (sink) => {
    inkadeInvalidations.shareLinkChanged(sink);
  },
  saved_view: (sink) => {
    inkadeInvalidations.savedViewChanged(sink);
  },
  token: (sink) => {
    inkadeInvalidations.tokenChanged(sink);
  },
  preferences: (sink) => {
    inkadeInvalidations.preferencesChanged(sink);
  },
  context_pack: (sink) => {
    inkadeInvalidations.contextPackChanged(sink);
  },
  document_asset: (sink, event) => {
    const targetDocId = event.payload.relatedDocumentId ?? event.documentId;
    inkadeInvalidations.pdfAssetChanged(sink, {
      ...(event.payload.entityId ? { assetId: event.payload.entityId as DocumentAssetId } : {}),
      ...(targetDocId ? { documentId: targetDocId } : {}),
    });
  },
  document_artifact: (sink, event) => {
    const targetDocId = event.payload.relatedDocumentId ?? event.documentId;
    inkadeInvalidations.artifactChanged(sink, {
      ...(event.payload.entityId
        ? { artifactId: event.payload.entityId as DocumentArtifactId }
        : {}),
      ...(targetDocId ? { documentId: targetDocId } : {}),
    });
  },
  rss_feed: (sink) => {
    inkadeInvalidations.rssFeedChanged(sink);
  },
  ingest_webhook: (sink) => {
    inkadeInvalidations.ingestWebhookChanged(sink);
  },
  briefing_job: (sink) => {
    inkadeInvalidations.briefingChanged(sink);
  },
  workspace_tag: (sink) => {
    inkadeInvalidations.tagsChanged(sink);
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
