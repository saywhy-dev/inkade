import type { DocumentId, DocumentRecord, DocumentSummary, LibraryViewMode, Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import { WorkspaceLayout } from "../../../components/shell/WorkspaceLayout.tsx";
import { DocumentDetailView } from "../../docs/DocumentDetailView.tsx";
import { ViewHeaderBar } from "../../shell/ViewHeaderBar.tsx";
import { LibraryViewSwitcher } from "../LibrarySharedControls.tsx";

export interface LibraryStudioPreviewShellProps {
  readonly studioDocId: DocumentId;
  readonly viewMode: LibraryViewMode;
  readonly isReadOnly: boolean;
  readonly spaces: readonly Space[];
  readonly allDocs: readonly DocumentSummary[];
  readonly inspectorDocument: DocumentRecord | null;
  readonly onViewModeChange: (next: LibraryViewMode) => void;
  readonly onCloseStudioDoc: () => void;
  readonly onOpenFullPage: (docId: DocumentId) => void;
}

export function LibraryStudioPreviewShell({
  studioDocId,
  viewMode,
  isReadOnly,
  spaces,
  allDocs,
  inspectorDocument,
  onViewModeChange,
  onCloseStudioDoc,
  onOpenFullPage,
}: LibraryStudioPreviewShellProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const previewHeader = (
    <ViewHeaderBar
      actions={
        <div className="flex items-center gap-1.5">
          <LibraryViewSwitcher
            compact
            onViewModeChange={onViewModeChange}
            viewMode={viewMode}
          />
          <Button onClick={() => onOpenFullPage(studioDocId)} size="xs" variant="outline">
            <SquareTopDownIcon />
            {t("library.openFullPage")}
          </Button>
        </div>
      }
      testId="library-header"
      title={
        <Button onClick={onCloseStudioDoc} size="xs" variant="ghost">
          <ArrowLeftIcon />
          {t("library.backToStudio")}
        </Button>
      }
    />
  );

  return (
    <WorkspaceLayout
      header={previewHeader}
      paneManaged
      rightRail={{ inspectorDocument }}
    >
      <div className="flex h-full min-h-0 flex-col bg-background">
        <div className="min-h-0 flex-1">
          <DocumentDetailView
            documentId={studioDocId}
            embeddedInList
            key={studioDocId}
            readonly={isReadOnly}
            spaces={spaces}
            suppressEmbeddedDailyHeader
            workspaceDocs={allDocs}
          />
        </div>
      </div>
    </WorkspaceLayout>
  );
}
