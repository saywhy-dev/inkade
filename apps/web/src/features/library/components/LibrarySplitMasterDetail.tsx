import type { DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@inkade/ui";
import { FileTextIcon } from "@inkade/ui/icons";
import type React from "react";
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
    setSelectedDocId,
    listPaneHidden,
    handleToggleListPane,
    isReadOnly,
    spaces,
    allDocs,
    docsQuery,
  } = state;

  if (selectedDocId) {
    return (
      <div className="h-full min-h-0 flex-1 overflow-hidden">
        <DocumentDetailView
          documentId={selectedDocId}
          embeddedInList
          key={selectedDocId}
          listPaneHidden={listPaneHidden}
          onBackToList={() => setSelectedDocId(null)}
          onToggleListPane={handleToggleListPane}
          readonly={isReadOnly}
          spaces={spaces}
          workspaceDocs={allDocs}
        />
      </div>
    );
  }
  if (docsQuery.isPending) return <DocumentDetailSkeleton />;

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
}: {
  readonly state: LibraryWorkspaceState;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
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
          maxWidth={460}
          minWidth={260}
          pane="libraryList"
          resizeAriaLabel={t("library.resizeListAria")}
          testId="library-list-pane"
        >
          <LibraryListMode scrollToDocIdRef={scrollToDocIdRef} state={state} />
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
