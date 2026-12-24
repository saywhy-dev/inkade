import type {
  BatchOutlineNodesResult,
  DocumentId,
  DocumentRecord,
  DocumentSummary,
  OutlineBatchOperation,
  OutlineNode,
  ReaderFontFamilyPref,
  ReaderMeasurePref,
  Space, EffectiveTheme
} from "@inkade/core";
import { DocumentFindBar } from "@inkade/editor/core";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { ArticleReader, type ArticleReaderProps } from "@inkade/editor/reader";
import { detectPlatform } from "@tanstack/react-hotkeys";
import { useInkadeTranslation } from "@inkade/i18n";
import type { DailyOutlineResponse } from "@inkade/sdk";
import { Skeleton } from "@inkade/ui";
import { Columns2Icon } from "@inkade/ui/icons";
import type React from "react";
import { DocumentDetailSkeleton, OutlineTreeSkeleton } from "../ViewSkeletons.tsx";
import { DOCUMENT_KINDS } from "@inkade/core";

type SplitArtifactActions = NonNullable<ArticleReaderProps["artifactActions"]>;
type SplitOutlineEditorProps = React.ComponentProps<typeof ProseMirrorOutlineEditor>;

interface SplitOutlineSurface {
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
  /** Read-only principals must not be offered mutating outline affordances in the split pane. */
  readonly readOnly: boolean;
  readonly readerContentRef: React.RefObject<HTMLDivElement | null>;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
  readonly readerFont: ReaderFontFamilyPref;
  readonly readerMeasure: ReaderMeasurePref;
  readonly effectiveTheme: EffectiveTheme;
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

function resolveSplitOutlineSurface(props: SplitPaneBodyProps): SplitOutlineSurface | null {
  const {
    splitMode,
    splitDocId,
    isPrimaryDailyToday,
    primaryDocumentId,
    splitDailyData,
    splitDocData,
    splitDocNodes,
    splitDocNodesPending,
  } = props;

  if (
    splitMode === "daily" &&
    !isPrimaryDailyToday &&
    !(primaryDocumentId && splitDailyData?.document.id === primaryDocumentId) &&
    splitDailyData
  ) {
    return {
      documentId: splitDailyData.document.id,
      nodes: splitDailyData.nodes,
      rootTitle: splitDailyData.document.title,
      onBatchMutate: props.onBatchDaily,
    };
  }

  if (splitMode === "doc" && splitDocId && splitDocData?.kind === DOCUMENT_KINDS.byKey.Outline && !splitDocNodesPending) {
    return {
      documentId: splitDocData.id,
      nodes: splitDocNodes ?? [],
      rootTitle: splitDocData.title,
      onBatchMutate: props.onBatchDoc,
    };
  }

  return null;
}

function SplitArticlePaneContent({
  props,
  doc,
}: {
  readonly props: SplitPaneBodyProps;
  readonly doc: DocumentRecord;
}): React.ReactElement {
  return (
    <div className="relative" ref={props.readerContentRef}>
      <DocumentFindBar
        canReplace={false}
        containerRef={props.readerContentRef}
        onClose={() => props.onFindOpenChange(false)}
        open={props.findOpen}
      />
      <ArticleReader
        artifactActions={{
          onIssueArtifactTicket: props.onIssueArtifactTicket,
          onSubmitArtifactComment: props.onSubmitArtifactComment,
        }}
        document={doc}
        enableKeyboardNav={false}
        navigationActions={{
          onOpenSecuritySettings: props.onOpenSecuritySettings,
          onOpenWikilink: props.onOpenWikilink,
        }}
        readerFont={props.readerFont}
        readerMeasure={props.readerMeasure}
        showToc={false}
        spaces={props.spaces}
        theme={props.effectiveTheme}
        workspaceDocs={props.workspaceDocs}
      />
    </div>
  );
}

export function SplitPaneBody(props: SplitPaneBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const outlineSurface = resolveSplitOutlineSurface(props);

  if (outlineSurface) {
    return (
      <div className="flex flex-col gap-3">
        <ProseMirrorOutlineEditor
          documentId={outlineSurface.documentId}
          findOpen={props.findOpen}
          nodes={outlineSurface.nodes}
          onBatchMutate={outlineSurface.onBatchMutate}
          onCopyBlockLink={props.onCopyBlockLink}
          onCreateMirror={props.onCreateMirror}
          onFindOpenChange={props.onFindOpenChange}
          onOpenBlockDeepLink={props.onOpenBlockDeepLink}
          onOpenDocument={props.onOpenWikilink}
          onOpenMirroredSource={props.onOpenMirroredSource}
          onSearchWorkspaceNodes={props.onSearchWorkspaceNodes}
          readOnly={props.readOnly}
          rootTitle={outlineSurface.rootTitle}
          workspaceDocs={props.workspaceDocs}
        />
      </div>
    );
  }

  if (props.splitMode === "daily") {
    if (
      props.isPrimaryDailyToday ||
      (props.primaryDocumentId && props.splitDailyData?.document.id === props.primaryDocumentId)
    ) {
      return (
        <p className="p-6 text-center text-xs text-muted-foreground">
          {t("editor.splitPaneDuplicateDailyHint")}
        </p>
      );
    }
    if (props.splitDailyPending) {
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

  if (props.splitDocId) {
    if (props.splitDocPending) return <DocumentDetailSkeleton compact />;
    if (!props.splitDocData) return <></>;
    if (props.splitDocData.kind === DOCUMENT_KINDS.byKey.Outline) {
      return (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between border-b pb-2">
            <Skeleton className="h-4 w-36" />
          </div>
          <OutlineTreeSkeleton compact rows={5} />
        </div>
      );
    }
    return <SplitArticlePaneContent doc={props.splitDocData} props={props} />;
  }

  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <Columns2Icon className="size-6 text-muted-foreground/60" />
      <div className="text-sm font-medium text-foreground">{t("splitView.emptyTitle")}</div>
      <p className="max-w-xs text-xs text-muted-foreground">{t("splitView.emptyDesc")}</p>
      <p className="text-[11px] text-muted-foreground/80">
        {t("splitView.openCommandPaletteHint", { modKey: detectPlatform() === "mac" ? "⌘" : "Ctrl" })}
      </p>
    </div>
  );
}
