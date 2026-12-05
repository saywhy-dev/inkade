import {
  asDocumentId,
  type BatchOutlineNodesResult,
  type DocumentId,
  type OutlineBatchOperation,
  type OutlineNode,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { type DailyOutlineResponse, inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeDailyOutline,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeOutlineNodes,
  useInkadeSpaces,
} from "@inkade/sdk/react";
import { DocumentFindBar } from "@inkade/editor/core";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { ArticleReader } from "@inkade/editor/reader";
import { useKatexStylesheet } from "../../lib/katex-css.ts";
import {
  Button,
  ScrollArea,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { Columns2Icon } from "@solar-icons/react/linear/columns-2";
import { TransferHorizontalIcon } from "@solar-icons/react/linear/transfer-horizontal";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppNavigation } from "./navigation.ts";
import { useOutlineMirrorActions } from "./useOutlineMirrorActions.ts";
import {
  NESTED_FIND_SCOPE_ATTR,
  NESTED_FIND_SCOPE_VALUE,
  useScopedFindShortcut,
} from "./useScopedFindShortcut.ts";
import { inkadeNotifier } from "./notifier.ts";
import { useWorkspaceShellStore } from "./workspace-shell-store.ts";
import { runDailyOutlineBatchWithRecovery } from "./daily-studio.ts";
import { getTodayDailyDate } from "./dates.ts";
import { useReaderTypography, useThemePreference } from "./preferences-store.ts";
import {
  DocumentDetailSkeleton,
  OutlineTreeSkeleton,
} from "./ViewSkeletons.tsx";

const EMPTY_DOCS: readonly never[] = [];
const EMPTY_SPACES: readonly Space[] = [];

export interface WorkspaceSplitPaneProps {
  readonly primaryDocumentId?: DocumentId | null | undefined;
  readonly isPrimaryDailyToday?: boolean | undefined;
  readonly splitMode: "doc" | "daily";
  readonly splitDocId: DocumentId | null;
  readonly onChangeSplitMode: (mode: "doc" | "daily") => void;
  readonly onChangeSplitDocId: (docId: DocumentId | null) => void;
  readonly onClose: () => void;
  readonly onSwapPrimary?: ((targetDocId: DocumentId) => void) | undefined;
}

export function WorkspaceSplitPane({
  primaryDocumentId = null,
  isPrimaryDailyToday = false,
  splitMode,
  splitDocId,
  onChangeSplitMode,
  onChangeSplitDocId,
  onClose,
  onSwapPrimary,
}: WorkspaceSplitPaneProps): React.ReactElement {
  useKatexStylesheet();
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const navigation = useAppNavigation();
  const notifier = inkadeNotifier;
  const { effectiveTheme } = useThemePreference();
  const { typography } = useReaderTypography();
  const today = useMemo(() => getTodayDailyDate(), []);

  const handleIssueArtifactTicket = useCallback(
    (artifactId: Parameters<typeof client.artifacts.issueSandboxTicket>[0]) =>
      client.artifacts.issueSandboxTicket(artifactId),
    [client],
  );

  const handleSubmitArtifactComment = useCallback(
    (
      artifactId: Parameters<typeof client.artifacts.submitComment>[0],
      input: Parameters<typeof client.artifacts.submitComment>[1],
    ) => client.artifacts.submitComment(artifactId, input),
    [client],
  );

  const handleOpenSecuritySettings = useCallback(() => {
    navigation.openSettings?.("security");
  }, [navigation]);

  const spacesQuery = useInkadeSpaces();
  const allDocsQuery = useInkadeDocuments({ limit: 300 });
  const spaces = spacesQuery.data ?? EMPTY_SPACES;
  const workspaceDocs = allDocsQuery.data ?? EMPTY_DOCS;

  const secondaryDocs = useMemo(
    () =>
      workspaceDocs.filter(
        (d) =>
          d.id !== primaryDocumentId &&
          d.trashedAt === null &&
          !(splitMode === "daily" && d.dailyDate === today),
      ),
    [primaryDocumentId, splitMode, today, workspaceDocs],
  );

  const splitDocQuery = useInkadeDocument(
    splitMode === "doc" ? (splitDocId ?? undefined) : undefined,
  );
  const splitDocNodesQuery = useInkadeOutlineNodes(
    splitMode === "doc" && splitDocId && splitDocQuery.data?.kind === "outline"
      ? splitDocId
      : undefined,
  );
  const splitDailyQuery = useInkadeDailyOutline(today, {
    enabled: splitMode === "daily",
  });

  const runSplitBatch = useCallback(
    async (options: {
      readonly targetDocId: DocumentId;
      readonly operations: readonly OutlineBatchOperation[];
      readonly applyNodesToCache: (nodes: readonly OutlineNode[]) => void;
      readonly invalidateOnFullFailure: () => void;
    }): Promise<BatchOutlineNodesResult | void> => {
      const { targetDocId, operations, applyNodesToCache, invalidateOnFullFailure } = options;
      return runDailyOutlineBatchWithRecovery({
        execute: () =>
          client.outlineNodes.batch({
            documentId: targetDocId,
            operations: [...operations],
          }),
        applyNodesToCache,
        onPartialOrSuccessInvalidate: () => {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
          void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "tasks"] });
        },
        onFullFailureInvalidate: invalidateOnFullFailure,
        onErrorToast: (message, err) => notifier.error(message, err),
        t,
      });
    },
    [client.outlineNodes, notifier, queryClient, t],
  );

  const handleSplitOutlineBatch = useCallback(
    async (
      operations: readonly OutlineBatchOperation[],
    ): Promise<BatchOutlineNodesResult | void> => {
      if (!splitDocId) return;
      return runSplitBatch({
        targetDocId: splitDocId,
        operations,
        applyNodesToCache: (nodes) => {
          queryClient.setQueryData(inkadeQueryKeys.outlineNodes(splitDocId), nodes);
        },
        invalidateOnFullFailure: () => {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.outlineNodes(splitDocId) });
        },
      });
    },
    [queryClient, runSplitBatch, splitDocId],
  );

  const handleSplitDailyBatch = useCallback(
    async (
      operations: readonly OutlineBatchOperation[],
    ): Promise<BatchOutlineNodesResult | void> => {
      const targetDocId = splitDailyQuery.data?.document.id;
      if (!targetDocId) return;
      return runSplitBatch({
        targetDocId,
        operations,
        applyNodesToCache: (nodes) => {
          queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(today), (prev) =>
            prev ? { ...prev, nodes } : prev,
          );
        },
        invalidateOnFullFailure: () => {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
        },
      });
    },
    [queryClient, runSplitBatch, splitDailyQuery.data?.document.id, today],
  );

  const splitMirrorDocumentId =
    splitMode === "daily" ? splitDailyQuery.data?.document.id : splitDocQuery.data?.id;
  const splitMirrorActions = useOutlineMirrorActions({ documentId: splitMirrorDocumentId });

  const handleOpenWikilink = useCallback(
    (targetSlugOrTitle: string) => {
      const clean = targetSlugOrTitle.trim().toLowerCase();
      if (!clean) return;
      const matched = workspaceDocs.find(
        (d) =>
          d.id.toLowerCase() === clean ||
          d.slug.toLowerCase() === clean ||
          d.title.toLowerCase() === clean,
      );
      if (matched) {
        onChangeSplitDocId(matched.id);
        onChangeSplitMode("doc");
      } else {
        notifier.error(t("document.referencedDocNotFound", { target: targetSlugOrTitle }));
      }
    },
    [notifier, onChangeSplitDocId, onChangeSplitMode, t, workspaceDocs],
  );

  const readerFont =
    typography.fontFamily === "serif"
      ? "serif"
      : typography.fontFamily === "mono"
        ? "mono"
        : "sans";
  const readerMeasure = typography.measure;
  const activeSwapTargetDocId =
    splitMode === "doc" ? splitDocQuery.data?.id : splitDailyQuery.data?.document.id;

  const paneRef = useRef<HTMLElement>(null);
  const readerContentRef = useRef<HTMLDivElement>(null);
  const [findOpen, setFindOpen] = useState(false);

  useEffect(() => {
    setFindOpen(false);
  }, [splitDocId, splitMode]);

  useScopedFindShortcut({
    scope: "nested",
    containerRef: paneRef,
    onOpen: () => setFindOpen(true),
  });

  return (
    <aside
      aria-label={t("document.splitPaneHeader")}
      className="flex h-full min-h-0 w-full flex-col bg-background outline-none print:hidden"
      {...{ [NESTED_FIND_SCOPE_ATTR]: NESTED_FIND_SCOPE_VALUE }}
      ref={paneRef}
      tabIndex={-1}
    >
      <div className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center justify-between gap-2 border-b border-[var(--inkade-divider)] bg-muted/30 px-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Button
            disabled={isPrimaryDailyToday}
            onClick={() => onChangeSplitMode("daily")}
            size="xs"
            variant={splitMode === "daily" ? "secondary" : "ghost"}
          >
            <CalendarIcon />
            {t("document.splitPaneTodayDaily")}
          </Button>

          <Select
            onValueChange={(val) => {
              if (val && val !== primaryDocumentId) {
                onChangeSplitDocId(asDocumentId(val));
                onChangeSplitMode("doc");
              }
            }}
            value={splitMode === "doc" ? (splitDocId ?? "") : ""}
          >
            <SelectTrigger className="min-w-0 flex-1" size="sm">
              <SelectValue placeholder={t("splitView.switchTargetPlaceholder")}>
                {splitMode === "daily"
                  ? (splitDailyQuery.data?.document.title ?? t("document.splitPaneTodayDaily"))
                  : splitDocId
                    ? (secondaryDocs.find((d) => d.id === splitDocId)?.title ??
                      (splitDocQuery.data?.id === splitDocId
                        ? splitDocQuery.data.title
                        : splitDocId))
                    : t("splitView.switchTargetPlaceholder")}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {(splitDocQuery.data &&
              splitDocQuery.data.id !== primaryDocumentId &&
              !secondaryDocs.slice(0, 60).some((d) => d.id === splitDocQuery.data?.id)
                ? [splitDocQuery.data, ...secondaryDocs.slice(0, 59)]
                : secondaryDocs.slice(0, 60)
              ).map((d) => (
                <SelectItem key={d.id} value={d.id}>
                  {d.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {activeSwapTargetDocId ? (
            <Button
              aria-label={t("splitView.swapPanes")}
              onClick={() => {
                if (onSwapPrimary) {
                  onSwapPrimary(activeSwapTargetDocId);
                  return;
                }
                if (primaryDocumentId && primaryDocumentId !== activeSwapTargetDocId) {
                  useWorkspaceShellStore.getState().openSplitDocument(primaryDocumentId);
                }
                navigation.openDocument(activeSwapTargetDocId);
              }}
              size="icon-xs"
              title={t("splitView.swapPanes")}
              variant="ghost"
            >
              <TransferHorizontalIcon />
            </Button>
          ) : null}

          <Button
            aria-label={t("splitView.closeSplit")}
            onClick={onClose}
            size="icon-xs"
            title={t("splitView.closeSplit")}
            variant="ghost"
          >
            <CloseIcon />
          </Button>
        </div>
      </div>

      <ScrollArea className="min-h-0 flex-1" overscrollContain>
        <div className="p-4">
          {splitMode === "daily" ? (
            isPrimaryDailyToday ||
            (primaryDocumentId && splitDailyQuery.data?.document.id === primaryDocumentId) ? (
              <p className="p-6 text-center text-xs text-muted-foreground">
                {t("editor.splitPaneDuplicateDailyHint")}
              </p>
            ) : splitDailyQuery.isPending ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between border-b pb-2">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-5 w-20 rounded-full" />
                </div>
                <OutlineTreeSkeleton compact rows={5} />
              </div>
            ) : splitDailyQuery.data ? (
              <div className="flex flex-col gap-3">
                <ProseMirrorOutlineEditor
                  documentId={splitDailyQuery.data.document.id}
                  findOpen={findOpen}
                  nodes={splitDailyQuery.data.nodes}
                  onBatchMutate={handleSplitDailyBatch}
                  onCopyBlockLink={splitMirrorActions.handleCopyBlockLink}
                  onCreateMirror={splitMirrorActions.handleCreateOutlineMirror}
                  onFindOpenChange={setFindOpen}
                  onOpenBlockDeepLink={splitMirrorActions.handleOpenBlockDeepLink}
                  onOpenDocument={handleOpenWikilink}
                  onOpenMirroredSource={(mirrorId) =>
                    void splitMirrorActions.handleOpenMirroredSource(mirrorId)
                  }
                  onSearchWorkspaceNodes={splitMirrorActions.handleSearchWorkspaceNodes}
                  rootTitle={splitDailyQuery.data.document.title}
                  workspaceDocs={workspaceDocs}
                />
              </div>
            ) : null
          ) : splitDocId ? (
            splitDocQuery.isPending ? (
              <DocumentDetailSkeleton compact />
            ) : splitDocQuery.data ? (
              splitDocQuery.data.kind === "outline" ? (
                splitDocNodesQuery.isPending ? (
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center justify-between border-b pb-2">
                      <Skeleton className="h-4 w-36" />
                    </div>
                    <OutlineTreeSkeleton compact rows={5} />
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    <ProseMirrorOutlineEditor
                      documentId={splitDocQuery.data.id}
                      findOpen={findOpen}
                      nodes={splitDocNodesQuery.data ?? []}
                      onBatchMutate={handleSplitOutlineBatch}
                      onCopyBlockLink={splitMirrorActions.handleCopyBlockLink}
                      onCreateMirror={splitMirrorActions.handleCreateOutlineMirror}
                      onFindOpenChange={setFindOpen}
                      onOpenBlockDeepLink={splitMirrorActions.handleOpenBlockDeepLink}
                      onOpenDocument={handleOpenWikilink}
                      onOpenMirroredSource={(mirrorId) =>
                        void splitMirrorActions.handleOpenMirroredSource(mirrorId)
                      }
                      onSearchWorkspaceNodes={splitMirrorActions.handleSearchWorkspaceNodes}
                      rootTitle={splitDocQuery.data.title}
                      workspaceDocs={workspaceDocs}
                    />
                  </div>
                )
              ) : (
                <div className="relative" ref={readerContentRef}>
                  <DocumentFindBar
                    canReplace={false}
                    containerRef={readerContentRef}
                    onClose={() => setFindOpen(false)}
                    open={findOpen}
                  />
                  <ArticleReader
                    artifactActions={{
                      onIssueArtifactTicket: handleIssueArtifactTicket,
                      onSubmitArtifactComment: handleSubmitArtifactComment,
                    }}
                    document={splitDocQuery.data}
                    enableKeyboardNav={false}
                    navigationActions={{
                      onOpenSecuritySettings: handleOpenSecuritySettings,
                      onOpenWikilink: handleOpenWikilink,
                    }}
                    readerFont={readerFont}
                    readerMeasure={readerMeasure}
                    showToc={false}
                    spaces={spaces}
                    theme={effectiveTheme}
                    workspaceDocs={workspaceDocs}
                  />
                </div>
              )
            ) : null
          ) : (
            <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
              <Columns2Icon className="size-6 text-muted-foreground/60" />
              <div className="text-sm font-medium text-foreground">{t("splitView.emptyTitle")}</div>
              <p className="max-w-xs text-xs text-muted-foreground">{t("splitView.emptyDesc")}</p>
              <p className="text-[11px] text-muted-foreground/80">
                {t("splitView.openCommandPaletteHint")}
              </p>
            </div>
          )}
        </div>
      </ScrollArea>
    </aside>
  );
}
