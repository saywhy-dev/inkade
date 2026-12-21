import {
  asSpaceId,
  asWorkspaceId,
  DOCUMENT_KINDS,
  formatPropertyScalar,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type OutlineNode,
  type OutlineNodeId,
  type PropertyFieldDefinition,
  type PublicSiteDocDetail,
  type PublicSiteDocSummary,
  type PublicSiteMeta,
  type PublicSiteSpaceInfo,
  type Space,
} from "@inkade/core";

export interface SharedPublicDocumentShape {
  readonly id: DocumentId;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly slug: string;
  readonly dailyDate: string | null;
  readonly contentMarkdown: string;
  readonly excerpt: string;
  readonly tags: readonly string[];
  readonly sourceUrl?: string | null | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type SharedPublicOutlineNodeShape = Pick<
  OutlineNode,
  | "id"
  | "parentNodeId"
  | "orderKey"
  | "contentMarkdown"
  | "contentText"
  | "checked"
  | "collapsed"
  | "noteMarkdown"
  | "noteText"
  | "createdAt"
  | "updatedAt"
> & {
  readonly mirrorOfNodeId?: OutlineNodeId | null | undefined;
  readonly mirrorCount?: number | null | undefined;
  readonly rolledOverToDocId?: DocumentId | null | undefined;
  readonly embeddedEntity?: OutlineNode["embeddedEntity"] | undefined;
};

export interface ExposedPropertyBadge {
  readonly key: string;
  readonly label: string;
  readonly displayValue: string;
}

export function toPublicShareDocumentRecord(doc: SharedPublicDocumentShape): DocumentRecord {
  const base = {
    id: doc.id,
    workspaceId: asWorkspaceId("public"),
    spaceId: asSpaceId("public"),
    visibility: "user" as const,
    trustTier: "owner_authored" as const,
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: doc.title,
    icon: null,
    docStatus: null,
    slug: doc.slug,
    dailyDate: doc.dailyDate,
    contentMarkdown: doc.contentMarkdown,
    contentText: doc.excerpt,
    excerpt: doc.excerpt,
    tags: [...doc.tags],
    sourceUrl: doc.sourceUrl ?? null,
    sourceMeta: null,
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human" as const,
    trashedAt: null,
    trashGeneration: null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline) return { ...base, kind: "outline" };
  if (doc.kind === DOCUMENT_KINDS.byKey.Clip) return { ...base, kind: "clip" };
  return { ...base, kind: "article" };
}

export function toPublicShareOutlineNodes(
  documentId: DocumentId,
  nodes: readonly SharedPublicOutlineNodeShape[],
): readonly OutlineNode[] {
  return nodes.map((node) => ({
    ...node,
    documentId,
    noteMarkdown: node.noteMarkdown,
    noteText: node.noteText,
    mirrorOfNodeId: node.mirrorOfNodeId ?? null,
    mirrorCount: node.mirrorCount ?? null,
    rolledOverToDocId: node.rolledOverToDocId ?? null,
    embeddedEntity: node.embeddedEntity ?? null,
    authorType: "human" as const,
    authorId: null,
    sourceBindingId: null,
    deletedAt: null,
  }));
}

export function toPublicSiteSyntheticSpaces(
  exposedSpaces: readonly PublicSiteSpaceInfo[],
  site: PublicSiteMeta | null,
): Space[] {
  return exposedSpaces.map((space, idx) => ({
    id: space.id,
    workspaceId: asWorkspaceId("ws_public"),
    parentId: space.parentId,
    slug: space.slug,
    name: space.name,
    icon: null,
    color: null,
    defaultKind: null,
    guidanceDocId: null,
    sortOrder: idx,
    archivedAt: null,
    createdAt: site?.createdAt ?? "",
    updatedAt: site?.updatedAt ?? "",
  }));
}

function toPublicSiteDocBase(doc: PublicSiteDocSummary) {
  return {
    id: doc.id,
    workspaceId: asWorkspaceId("ws_public"),
    spaceId: doc.spaceId,
    visibility: "user" as const,
    trustTier: "owner_authored" as const,
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: doc.title,
    icon: null,
    docStatus: null,
    slug: doc.slug,
    dailyDate: null,
    excerpt: doc.excerpt,
    tags: [...doc.tags],
    sourceUrl: doc.sourceUrl ?? null,
    sourceMeta: null,
    properties: { ...doc.properties },
    pinned: false,
    unreadAgentUpdate: false,
    version: 1,
    lastEditedByType: "human" as const,
    trashedAt: null,
    trashGeneration: null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function toPublicSiteDocumentSummary(doc: PublicSiteDocSummary): DocumentSummary {
  const base = toPublicSiteDocBase(doc);
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline) return { ...base, kind: "outline" };
  if (doc.kind === DOCUMENT_KINDS.byKey.Clip) return { ...base, kind: "clip" };
  return { ...base, kind: "article" };
}

export function toPublicSiteDocumentRecord(doc: PublicSiteDocDetail): DocumentRecord {
  const base = {
    ...toPublicSiteDocBase(doc),
    contentMarkdown: doc.contentMarkdown,
    contentText: doc.excerpt,
  };
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline) return { ...base, kind: "outline" };
  if (doc.kind === DOCUMENT_KINDS.byKey.Clip) return { ...base, kind: "clip" };
  return { ...base, kind: "article" };
}

export function formatExposedPropertyBadges(
  properties: Readonly<Record<string, unknown>>,
  exposedFields: readonly string[],
  schemaFieldMap: ReadonlyMap<string, PropertyFieldDefinition>,
): readonly ExposedPropertyBadge[] {
  const badges: ExposedPropertyBadge[] = [];
  for (const [key, val] of Object.entries(properties)) {
    if (!exposedFields.includes(key)) continue;
    const formatted = formatPropertyScalar(val);
    if (!formatted) continue;
    const fieldDef = schemaFieldMap.get(key);
    const label = fieldDef?.label ?? key;
    let displayValue = formatted;
    if (fieldDef?.options?.length) {
      if (Array.isArray(val)) {
        displayValue = val
          .map((item) => fieldDef.options?.find((opt) => opt.value === item)?.label ?? String(item))
          .join(", ");
      } else if (typeof val === "string") {
        displayValue = fieldDef.options.find((opt) => opt.value === val)?.label ?? formatted;
      }
    }
    badges.push({ key, label, displayValue });
  }
  return badges;
}
