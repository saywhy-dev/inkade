import type { DocumentId, DocumentRecord, SpaceId } from "@inkade/core";
import type { InspectorPrimaryTab } from "../../shell/route-meta.ts";

interface InspectorQueryPlanOptions {
  readonly open: boolean;
  readonly doc: DocumentRecord | null;
  readonly docId: DocumentId | null;
  readonly activeTab: InspectorPrimaryTab;
  readonly backlinksView: "links" | "graph";
  readonly shareOpen?: boolean | undefined;
  readonly pendingCreate: boolean;
}

interface InspectorQueryPlan {
  readonly spacesEnabled: boolean;
  readonly spaceSchemasParams:
    | { readonly entityType: "document"; readonly scopeType: "space"; readonly scopeId: SpaceId }
    | Record<string, never>;
  readonly spaceSchemasEnabled: boolean;
  readonly bindingsParams:
    | { readonly targetType: "document"; readonly targetId: DocumentId }
    | Record<string, never>;
  readonly bindingsEnabled: boolean;
  readonly backlinksDocId: DocumentId | undefined;
  readonly unlinkedMentionsDocId: DocumentId | undefined;
  readonly graphDocId: DocumentId | undefined;
  readonly allDocsEnabled: boolean;
  readonly relatedDocId: DocumentId | undefined;
  readonly attachmentsParams:
    | { readonly entityType: "document"; readonly entityId: DocumentId }
    | Record<string, never>;
  readonly attachmentsEnabled: boolean;
  readonly revisionsDocId: DocumentId | undefined;
  readonly auditLogsParams:
    | { readonly entityType: "document"; readonly entityId: DocumentId; readonly limit: number }
    | Record<string, never>;
  readonly auditLogsEnabled: boolean;
  readonly shareLinksDocId: DocumentId | undefined;
  readonly shareLinksEnabled: boolean;
}

function allOf(...conditions: readonly boolean[]): boolean {
  return conditions.every(Boolean);
}

function when<T>(condition: boolean, value: () => T): T | undefined {
  return condition ? value() : undefined;
}

function optionalDocId(value: DocumentId | null): DocumentId | undefined {
  return value ?? undefined;
}

export function resolveInspectorLiveDocId(
  open: boolean,
  documentId: DocumentId | null,
): DocumentId | undefined {
  return open && documentId ? documentId : undefined;
}

export function resolveInspectorDoc(
  liveDoc: DocumentRecord | undefined,
  fallbackDoc: DocumentRecord | null,
): DocumentRecord | null {
  return liveDoc ?? fallbackDoc ?? null;
}

export function resolveInspectorDocId(
  doc: DocumentRecord | null,
  documentId: DocumentId | null,
): DocumentId | null {
  return doc?.id ?? documentId ?? null;
}

function buildSpaceSchemasParams(
  spaceId: SpaceId | undefined,
): InspectorQueryPlan["spaceSchemasParams"] {
  return spaceId
    ? { entityType: "document", scopeType: "space", scopeId: spaceId }
    : {};
}

function buildDocumentTargetParams(
  docId: DocumentId | null,
): InspectorQueryPlan["bindingsParams"] {
  return docId ? { targetType: "document", targetId: docId } : {};
}

function buildAttachmentParams(
  docId: DocumentId | null,
): InspectorQueryPlan["attachmentsParams"] {
  return docId ? { entityType: "document", entityId: docId } : {};
}

function buildAuditLogParams(
  docId: DocumentId | null,
): InspectorQueryPlan["auditLogsParams"] {
  return docId ? { entityType: "document", entityId: docId, limit: 100 } : {};
}

export function buildInspectorQueryPlan(
  options: InspectorQueryPlanOptions,
): InspectorQueryPlan {
  const { open, doc, docId, activeTab, backlinksView, shareOpen = false, pendingCreate } = options;
  const hasDoc = doc !== null;
  const hasDocId = docId !== null;
  const hasSpaceId = Boolean(doc?.spaceId);
  const activeRelations = activeTab === "relations";
  const activeActivity = activeTab === "activity";
  const linksView = backlinksView === "links";
  const graphView = backlinksView === "graph";
  const ready = !pendingCreate;

  return {
    spacesEnabled: allOf(open, hasDoc),
    spaceSchemasParams: buildSpaceSchemasParams(doc?.spaceId),
    spaceSchemasEnabled: allOf(open, hasSpaceId),
    bindingsParams: buildDocumentTargetParams(docId),
    bindingsEnabled: allOf(open, hasDocId, ready),
    backlinksDocId: when(allOf(open, ready), () => optionalDocId(docId)),
    unlinkedMentionsDocId: when(allOf(open, activeRelations, linksView, ready), () =>
      optionalDocId(docId),
    ),
    graphDocId: when(allOf(open, activeRelations, graphView), () => optionalDocId(docId)),
    allDocsEnabled: allOf(open, hasDocId),
    relatedDocId: when(allOf(open, activeRelations, ready), () => optionalDocId(docId)),
    attachmentsParams: buildAttachmentParams(docId),
    attachmentsEnabled: allOf(open, hasDocId, ready),
    revisionsDocId: when(allOf(open, activeActivity, ready), () => optionalDocId(docId)),
    auditLogsParams: buildAuditLogParams(docId),
    auditLogsEnabled: allOf(open, hasDocId, activeActivity),
    shareLinksDocId: optionalDocId(docId),
    shareLinksEnabled: allOf(open, shareOpen, hasDocId, ready),
  };
}
