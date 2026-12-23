import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type LinkId,
  type ProjectRecord,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeEntityLinks,
  useLocalFirstCreateDocument,
  useLocalFirstEntityLinkMutations,
} from "@inkade/client-runtime";
import {
  Button,
  DocumentKindIcon,
} from "@inkade/ui";
import { ArrowUpRightIcon, Link2Icon, PlusIcon, UnlinkIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { DocumentPicker } from "../shell/pickers/DocumentPicker.tsx";
import {
  buildProjectRelatedDocumentInput,
  buildProjectRelatedDocumentLink,
  isProjectDocumentLink,
  selectProjectRelatedDocumentIds,
} from "./project-documents.ts";

function useProjectRelatedDocuments(
  project: ProjectRecord,
  spaceArticles: readonly DocumentSummary[],
) {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const createDocumentMutation = useLocalFirstCreateDocument();
  const linksQuery = useInkadeEntityLinks({ srcType: CORE_ENTITY_TYPES.byKey.Project, srcId: project.id });
  const linkMutations = useLocalFirstEntityLinkMutations();
  const [creating, setCreating] = useState(false);

  const docsById = useMemo(
    () => new Map(spaceArticles.map((doc) => [doc.id, doc])),
    [spaceArticles],
  );
  const relatedLinks = useMemo(
    () => (linksQuery.data ?? []).filter(isProjectDocumentLink),
    [linksQuery.data],
  );
  const relatedIds = useMemo(() => selectProjectRelatedDocumentIds(relatedLinks), [relatedLinks]);
  const relatedDocs = useMemo(
    () => relatedIds.map((id) => docsById.get(id)).filter((doc): doc is DocumentSummary => doc !== undefined),
    [docsById, relatedIds],
  );

  const bindDocument = async (documentId: DocumentId): Promise<void> => {
    try {
      await linkMutations.create.mutateAsync({
        input: buildProjectRelatedDocumentLink(project.id, documentId),
      });
      await linksQuery.refetch();
      inkadeNotifier.success(t("projects.relatedDocLinkedToast"));
    } catch (err) {
      inkadeNotifier.error(t("projects.relatedDocActionFailed"), err);
    }
  };

  const createRelatedDocument = async (): Promise<void> => {
    setCreating(true);
    try {
      const { document: created } = await createDocumentMutation.mutateAsync(
        buildProjectRelatedDocumentInput(project, t("common.untitled")),
      );
      await linkMutations.create.mutateAsync({
        input: buildProjectRelatedDocumentLink(project.id, created.id),
      });
      await linksQuery.refetch();
      navigation.openDocument(created.id);
    } catch (err) {
      inkadeNotifier.error(t("projects.relatedDocActionFailed"), err);
    } finally {
      setCreating(false);
    }
  };

  const unlinkDocument = async (linkId: LinkId): Promise<void> => {
    try {
      await linkMutations.remove.mutateAsync({ linkId });
      await linksQuery.refetch();
    } catch (err) {
      inkadeNotifier.error(t("projects.relatedDocActionFailed"), err);
    }
  };

  return {
    bindDocument,
    creating,
    createRelatedDocument,
    navigation,
    relatedDocs,
    relatedIds,
    relatedLinks,
    unlinkDocument,
  };
}

export interface ProjectRelatedDocumentsSectionProps {
  readonly project: ProjectRecord;
  readonly readonly: boolean;
  readonly spaceArticles: readonly DocumentSummary[];
}

/**
 * P1-3 project knowledge surface. Every relation is written as
 * `srcType: "project"`, `dstType: "document"` so project deletion cascades cleanly.
 */
export function ProjectRelatedDocumentsSection({
  project,
  readonly,
  spaceArticles,
}: ProjectRelatedDocumentsSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const data = useProjectRelatedDocuments(project, spaceArticles);
  return (
    <section className="flex flex-col gap-2.5" data-testid="project-related-documents-section">
      <div className="flex items-center gap-2">
        <Link2Icon className="size-4 text-muted-foreground" />
        <h2 className="text-sm font-semibold text-foreground">{t("projects.relatedDocsTitle")}</h2>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">{data.relatedDocs.length}</span>
      </div>

      {data.relatedDocs.length > 0 ? (
        <div className="flex flex-col gap-1" data-testid="project-related-doc-list">
          {data.relatedDocs.map((doc) => (
            <div className="flex items-center gap-1.5 rounded-md border border-border/50 bg-muted/20 px-2 py-1.5 text-xs" key={doc.id}>
              <DocumentKindIcon className="shrink-0 text-muted-foreground" kind={doc.kind} size="xs" />
              <button className="min-w-0 flex-1 cursor-pointer truncate text-left text-foreground hover:underline" onClick={() => data.navigation.openSidePeek(doc.id)} type="button">
                {resolveDocumentDisplayTitle(doc, t("common.untitled"))}
              </button>
              <Button aria-label={t("library.openFullPage")} onClick={() => data.navigation.openDocument(doc.id)} size="icon-xs" title={t("library.openFullPage")} type="button" variant="ghost">
                <ArrowUpRightIcon className="size-3" />
              </Button>
              {!readonly ? (
                <Button
                  aria-label={t("projects.relatedDocUnlink")}
                  data-testid={`project-related-doc-unlink-${doc.id}`}
                  onClick={() => {
                    const link = data.relatedLinks.find((candidate) => candidate.dstId === doc.id);
                    if (link) void data.unlinkDocument(link.id);
                  }}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <UnlinkIcon className="size-3" />
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{t("projects.relatedDocsEmpty")}</p>
      )}

      {!readonly ? (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2.5">
          <DocumentPicker
            allowClear={false}
            ariaLabel={t("projects.relatedDocBindPlaceholder")}
            className="min-w-40 flex-1"
            documents={spaceArticles}
            excludeDocIds={data.relatedIds}
            onChange={(next) => {
              if (next) void data.bindDocument(next);
            }}
            placeholder={t("projects.relatedDocBindPlaceholder")}
            size="sm"
            testId="project-related-doc-bind"
            value={null}
          />
          <Button data-testid="project-related-doc-create" loading={data.creating} onClick={() => void data.createRelatedDocument()} size="xs" type="button" variant="outline">
            <PlusIcon className="size-3" />
            <span>{t("projects.relatedDocCreate")}</span>
          </Button>
        </div>
      ) : null}
    </section>
  );
}
