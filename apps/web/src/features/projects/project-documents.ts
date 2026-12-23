import type {
  CreateDocumentInput,
  DocumentId,
  CreateEntityLinkInput,
  DocumentSummary,
  EntityLinkRecord,
  ProjectRecord,
} from "@inkade/core";
import { CORE_ENTITY_TYPES, ENTITY_LINK_RELATION_KINDS, DOCUMENT_KINDS } from "@inkade/core";

type ProjectDocumentRelationKind =
  | typeof ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo
  | typeof ENTITY_LINK_RELATION_KINDS.byKey.Governs;

const PROJECT_MAIN_DOCUMENT_RELATION = "relates_to" as const;

/**
 * The project campaign home creates its main document in the project's Space.
 * Keeping this pure makes the "one-click create main document" path testable.
 */
export function buildProjectMainDocumentInput(
  project: Pick<ProjectRecord, "name" | "spaceId" | "summary">,
  untitledFallback: string,
): CreateDocumentInput {
  const title = project.name.trim() || untitledFallback;
  const summary = project.summary.trim();
  const intro = summary.length > 0 ? `${summary}\n\n` : "";
  return {
    spaceId: project.spaceId,
    kind: DOCUMENT_KINDS.byKey.Article,
    title,
    contentMarkdown: `# ${title}\n\n${intro}`,
  };
}

export function buildProjectRelatedDocumentInput(
  project: Pick<ProjectRecord, "name" | "spaceId">,
  untitledFallback: string,
): CreateDocumentInput {
  const name = project.name.trim() || untitledFallback;
  return {
    spaceId: project.spaceId,
    kind: DOCUMENT_KINDS.byKey.Article,
    title: name,
    contentMarkdown: `# ${name}\n\n`,
  };
}

/**
 * EntityLinks must always point project -> document. `ON DELETE CASCADE` on the
 * project root then removes every relation automatically, so projects never leak orphan links.
 */
export function buildProjectRelatedDocumentLink(
  projectId: ProjectRecord["id"],
  documentId: DocumentSummary["id"],
  relationKind: ProjectDocumentRelationKind = PROJECT_MAIN_DOCUMENT_RELATION,
): CreateEntityLinkInput {
  return {
    srcType: CORE_ENTITY_TYPES.byKey.Project,
    srcId: projectId,
    dstType: CORE_ENTITY_TYPES.byKey.Document,
    dstId: documentId,
    relationKind,
  };
}

export function selectProjectRelatedDocumentIds(
  links: readonly EntityLinkRecord[],
): readonly DocumentSummary["id"][] {
  const seen = new Set<string>();
  const ids: DocumentSummary["id"][] = [];
  for (const link of links) {
    if (link.srcType !== CORE_ENTITY_TYPES.byKey.Project || link.dstType !== CORE_ENTITY_TYPES.byKey.Document || !link.dstId) continue;
    if (seen.has(link.dstId)) continue;
    seen.add(link.dstId);
    ids.push(link.dstId as DocumentSummary["id"]);
  }
  return ids;
}

export function isProjectDocumentLink(link: EntityLinkRecord): boolean {
  return (
    link.srcType === CORE_ENTITY_TYPES.byKey.Project &&
    link.dstType === CORE_ENTITY_TYPES.byKey.Document &&
    (link.relationKind === ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo || link.relationKind === ENTITY_LINK_RELATION_KINDS.byKey.Governs)
  );
}

export interface ProjectMainDocumentDeps {
  readonly createDocument: (input: CreateDocumentInput) => Promise<{ readonly id: DocumentId }>;
  readonly updateProject: (patch: { readonly descriptionDocId: DocumentId }) => Promise<unknown>;
  readonly linkDocument: (documentId: DocumentId) => Promise<unknown>;
}

/**
 * One-click main document creation: create the article, bind it as `descriptionDocId`,
 * and write the project -> document relation. Any step failing aborts before the next,
 * so the campaign home never shows a half-bound document.
 */
export async function createAndBindProjectMainDocument(
  project: Pick<ProjectRecord, "name" | "spaceId" | "summary">,
  untitledFallback: string,
  deps: ProjectMainDocumentDeps,
): Promise<DocumentId> {
  const created = await deps.createDocument(buildProjectMainDocumentInput(project, untitledFallback));
  await deps.updateProject({ descriptionDocId: created.id });
  await deps.linkDocument(created.id);
  return created.id;
}
