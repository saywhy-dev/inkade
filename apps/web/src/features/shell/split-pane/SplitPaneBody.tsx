import type {
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  OutlineBatchOperation,
  OutlineNode,
  ReaderMeasurePref,
  Space,
  BatchOutlineNodesResult,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { DocumentFindBar } from "@inkade/editor/core";
import { ArticleReader, type ArticleReaderProps } from "@inkade/editor/reader";
import { Skeleton } from "@inkade/ui";
import { Columns2Icon } from "@solar-icons/react/linear/columns-2";
import type React from "react";
import type { DailyOutlineResponse } from "@inkade/sdk";
import { DocumentDetailSkeleton, OutlineTreeSkeleton } from "../ViewSkeletons.tsx";

type SplitArtifactActions = NonNullable<ArticleReaderProps["artifactActions"]>;
type SplitOutlineEditorProps = React.ComponentProps<typeof ProseMirrorOutlineEditor>;

export interface SplitOutlineSurface {
  readonly documentId: DocumentId;
  readonly nodes: readonly OutlineNode[];
  readonly rootTitle: string;
  readonly onBatchMutate: (ops: readonly OutlineBatchOperation[]) => Promise<BatchOutlineNodesResult | void>;
}

export interface SplitPaneBodyProps {
  readonly splitMode: "doc" | "daily";
  readonly splitDocId: DocumentId | null;
  readonly isPrimaryDailyToday: boolean;
  readonly primaryDocumentId: DocumentId | null;
  readonly splitDailyData: DailyOutlineResponse | undefined;
  readonly splitDailyPending: boolean;
  readonly splitDocData: DocumentRecord | undefined;
  readonly splitDocPending: boolean;
  readonly splitDocNodes: readonly OutlineNode[] | undefined;
  readonly splitDocNodesPending: boolean;
  readonly findOpen: boolean;
  readonly readerContentRef: React.RefObject<HTMLDivElement | null>;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly readerFont: "sans" | "serif" | "mono";
  readonly readerMeasure: ReaderMeasurePref;
  readonly effectiveTheme: "light" | "dark";
  readonly onBatchDaily: (ops: readonly OutlineBatchOperation[]) => Promise<BatchOutlineNodesResult | void>;
  readonly onBatchDoc: (ops: readonly OutlineBatchOperation[]) => Promise<BatchOutlineNodesResult | void>;
  readonly onCopyBlockLink: NonNullable<SplitOutlineEditorProps["onCopyBlockLink"]>;
  readonly onCreateMirror: NonNullable<SplitOutlineEditorProps["onCreateMirror"]>;
  readonly onFindOpenChange: (open: boolean) => void;
  readonly onOpenBlockDeepLink: NonNullable<SplitOutlineEditorProps["onOpenBlockDeepLink"]>;
  readonly onOpenWikilink: (targetSlugOrTitle: string) => void;
  readonly onOpenMirroredSource: NonNullable<SplitOutlineEditorProps["onOpenMirroredSource"]>;
  readonly onSearchWorkspaceNodes: NonNullable<SplitOutlineEditorProps["onSearchWorkspaceNodes"]>;
  readonly onIssueArtifactTicket: SplitArtifactActions["onIssueArtifactTicket"];
  readonly onSubmitArtifactComment: SplitArtifactActions["onSubmitArtifactComment"];
  readonly onOpenSecuritySettings: () => void;
}

export function SplitPaneBody(props: SplitPaneBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    splitMode,
    splitDocId,
    isPrimaryDailyToday,
    primaryDocumentId,
    splitDailyData,
    splitDailyPending,
    splitDocData,
    splitDocPending,
    splitDocNodes,
    splitDocNodesPending,
    findOpen,
    readerContentRef,
    workspaceDocs,
    spaces,
    readerFont,
    readerMeasure,
    effectiveTheme,
  } = props;

  const outlineSurface: SplitOutlineSurface | null =
    splitMode === "daily" &&
    !isPrimaryDailyToday &&
    !(primaryDocumentId && splitDailyData?.document.id === primaryDocumentId) &&
    splitDailyData
      ? {
          documentId: splitDailyData.document.id,
          nodes: splitDailyData.nodes,
          rootTitle: splitDailyData.document.title,
          onBatchMutate: props.onBatchDaily,
        }
      : splitMode === "doc" && splitDocId && splitDocData?.kind === "outline" && !splitDocNodesPending
        ? {
            documentId: splitDocData.id,
            nodes: splitDocNodes ?? [],
            rootTitle: splitDocData.title,
            onBatchMutate: props.onBatchDoc,
          }
        : null;

  if (outlineSurface) {
    return (
      <div className="flex flex-col gap-3">
        <ProseMirrorOutlineEditor
          documentId={outlineSurface.documentId}
          findOpen={findOpen}
          nodes={outlineSurface.nodes}
          onBatchMutate={outlineSurface.onBatchMutate}
          onCopyBlockLink={props.onCopyBlockLink}
          onCreateMirror={props.onCreateMirror}
          onFindOpenChange={props.onFindOpenChange}
          onOpenBlockDeepLink={props.onOpenBlockDeepLink}
          onOpenDocument={props.onOpenWikilink}
          onOpenMirroredSource={props.onOpenMirroredSource}
          onSearchWorkspaceNodes={props.onSearchWorkspaceNodes}
          rootTitle={outlineSurface.rootTitle}
          workspaceDocs={workspaceDocs}
        />
      </div>
    );
  }

  if (splitMode === "daily") {
    if (isPrimaryDailyToday || (primaryDocumentId && splitDailyData?.document.id === primaryDocumentId)) {
      return (
        <p className="p-6 text-center text-xs text-muted-foreground">
          {t("editor.splitPaneDuplicateDailyHint")}
        </p>
      );
    }
    if (splitDailyPending) {
      return (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between border-b pb-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-5 w-20 rounded-full" />
          </div>
          <OutlineTreeSkeleton compact rows={5} />
        </div>
      );
    }
    return <></>;
  }

  if (splitDocId) {
    if (splitDocPending) return <DocumentDetailSkeleton compact />;
    if (!splitDocData) return <></>;
    if (splitDocData.kind === "outline") {
      return (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between border-b pb-2">
            <Skeleton className="h-4 w-36" />
          </div>
          <OutlineTreeSkeleton compact rows={5} />
        </div>
      );
    }
    return (
      <div className="relative" ref={readerContentRef}>
        <DocumentFindBar
          canReplace={false}
          containerRef={readerContentRef}
          onClose={() => props.onFindOpenChange(false)}
          open={findOpen}
        />
        <ArticleReader
          artifactActions={{
            onIssueArtifactTicket: props.onIssueArtifactTicket,
            onSubmitArtifactComment: props.onSubmitArtifactComment,
          }}
          document={splitDocData}
          enableKeyboardNav={false}
          navigationActions={{
            onOpenSecuritySettings: props.onOpenSecuritySettings,
            onOpenWikilink: props.onOpenWikilink,
          }}
          readerFont={readerFont}
          readerMeasure={readerMeasure}
          showToc={false}
          spaces={spaces}
          theme={effectiveTheme}
          workspaceDocs={workspaceDocs}
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <Columns2Icon className="size-6 text-muted-foreground/60" />
      <div className="text-sm font-medium text-foreground">{t("splitView.emptyTitle")}</div>
      <p className="max-w-xs text-xs text-muted-foreground">{t("splitView.emptyDesc")}</p>
      <p className="text-[11px] text-muted-foreground/80">
        {t("splitView.openCommandPaletteHint")}
      </p>
    </div>
  );
}
