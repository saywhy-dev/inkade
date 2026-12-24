import { DOCUMENT_KINDS, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@inkade/ui";
import { FilePlusIcon, FileTextIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { DocumentDetailView } from "../../docs/DocumentDetailView.tsx";
import { MasterListPane } from "../../shell/MasterListPane.tsx";
import { DocumentDetailSkeleton } from "../../shell/ViewSkeletons.tsx";
import { LibraryListMode } from "../LibraryListMode.tsx";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";

function LibrarySplitDetailSection({
  state,
}: {
  readonly state: LibraryWorkspaceState;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    selectedDocId,
    handleCloseSelectedDoc,
    listPaneHidden,
    handleToggleListPane,
    isReadOnly,
    spaces,
    allDocs,
    filteredDocs,
    docsQuery,
  } = state;
  const relatedScopeDocumentIds = useMemo(
    () => new Set(filteredDocs.map((doc) => doc.id)),
    [filteredDocs],
  );

  if (selectedDocId) {
    return (
      <div className="h-full min-h-0 flex-1 overflow-hidden">
        <DocumentDetailView
          documentId={selectedDocId}
          embeddedInList
          key={selectedDocId}
          listPaneHidden={listPaneHidden}
          onBackToList={handleCloseSelectedDoc}
          onToggleListPane={handleToggleListPane}
          readonly={isReadOnly}
          relatedScopeDocumentIds={relatedScopeDocumentIds}
          spaces={spaces}
          workspaceDocs={allDocs}
        />
      </div>
    );
  }
  if (docsQuery.isPending) return <DocumentDetailSkeleton />;

  const firstDoc = filteredDocs[0];
  if (!firstDoc) {
    const hasFilters = state.hasExtraFilters || state.searchText.trim().length > 0;
    const createArticle = state.navigation.openNewDocument
      ? () =>
          state.navigation.openNewDocument?.({
            spaceId: state.activeSpace?.id,
            kind:
              state.activeSpace?.defaultKind === DOCUMENT_KINDS.byKey.Outline
                ? DOCUMENT_KINDS.byKey.Outline
                : DOCUMENT_KINDS.byKey.Article,
          })
      : undefined;
    let emptyAction: React.ReactElement | null = null;
    if (hasFilters) {
      emptyAction = (
        <Button onClick={state.handleResetFilters} size="sm" type="button" variant="outline">
          {t("library.clearFilters")}
        </Button>
      );
    } else if (!isReadOnly && createArticle) {
      emptyAction = (
        <Button onClick={createArticle} size="sm" type="button" variant="default">
          <FilePlusIcon className="size-3.5" />
          <span>{t("library.createArticle")}</span>
        </Button>
      );
    }
    return (
      <Empty className="h-full py-20">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileTextIcon />
          </EmptyMedia>
          <EmptyTitle>
            {hasFilters ? t("library.emptyTitle") : t("library.emptyWorkspaceTitle")}
          </EmptyTitle>
          <EmptyDescription>
            {hasFilters ? t("library.emptyDesc") : t("library.emptyWorkspaceDesc")}
          </EmptyDescription>
        </EmptyHeader>
        {emptyAction ? <EmptyContent>{emptyAction}</EmptyContent> : null}
      </Empty>
    );
  }

  return (
    <Empty className="h-full py-20">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileTextIcon />
        </EmptyMedia>
        <EmptyTitle>{t("library.selectDocTitle")}</EmptyTitle>
        <EmptyDescription>
          {t("library.selectDocDescPrefix")} <code className="font-mono">E</code>{" "}
          {t("library.selectDocDescSuffix")}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={() => state.setSelectedDocId(firstDoc.id)} size="sm" type="button" variant="outline">
          {t("library.openFirstDoc")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

/**
 * Split master-detail list. Intentionally owns **no** search box, sort control, kind tabs, or
 * filter banners: the single top-bar `UnifiedFilterBuilder` + `Display` popover is the one filter
 * surface for both split-preview and full-width modes, which ends the old double-filter war.
 */
export function LibrarySplitMasterDetail({
  state,
  scrollToDocIdRef,
  listScrollRef,
}: {
  readonly state: LibraryWorkspaceState;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly listScrollRef?: React.RefObject<HTMLDivElement | null> | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { selectedDocId, listPaneHidden } = state;

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      {!listPaneHidden && (
        <MasterListPane
          defaultWidth={340}
          desktopBreakpoint="md"
          hideOnMobileWhenSelected={Boolean(selectedDocId)}
          header={<span className="truncate text-xs font-medium text-foreground">{t("library.title")}</span>}
          maxWidth={460}
          minWidth={260}
          pane="libraryList"
          resizeAriaLabel={t("library.resizeListAria")}
          seamGroup="docs"
          testId="library-list-pane"
        >
          <LibraryListMode
            listScrollRef={listScrollRef}
            scrollToDocIdRef={scrollToDocIdRef}
            state={state}
          />
        </MasterListPane>
      )}

      <section
        className={`min-w-0 flex-1 overflow-hidden ${
          selectedDocId ? "flex flex-col" : "hidden md:flex md:flex-col"
        }`}
      >
        <LibrarySplitDetailSection state={state} />
      </section>
    </div>
  );
}
