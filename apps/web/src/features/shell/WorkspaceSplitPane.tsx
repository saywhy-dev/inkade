import { invalidateQueryKey } from "../../lib/query-invalidation.ts";
import {
  inkadeInvalidations,
  inkadeQueryKeys,
  type DailyOutlineResponse,
} from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  useInkadeDailyOutline,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeOutlineNodes,
  useInkadeSpaces,
  useLocalFirstOutlineBatch,
} from "@inkade/client-runtime";
import type {
  BatchOutlineNodesResult,
  DocumentId,
  DocumentSummary,
  OutlineBatchOperation,
  OutlineNode,
  ReaderFontFamilyPref,
  Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ScrollArea } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useKatexStylesheet } from "@inkade/editor/katex-css";
import { runDocOutlineBatch } from "../docs/document-mutation-helpers.ts";
import { getTodayDailyDate } from "./dates.ts";
import { useAppNavigation } from "./navigation.ts";
import { inkadeNotifier } from "./notifier.ts";
import { useReaderTypography, useThemePreference } from "./preferences-store.ts";
import { SplitPaneBody } from "./split-pane/SplitPaneBody.tsx";
import { resolveSplitPickerOptions, SplitPaneHeader } from "./split-pane/SplitPaneHeader.tsx";
import { useOutlineMirrorActions } from "./useOutlineMirrorActions.ts";
import {
  NESTED_FIND_SCOPE_ATTR,
  NESTED_FIND_SCOPE_VALUE,
  useScopedFindShortcut,
} from "./useScopedFindShortcut.ts";
import { useWorkspaceShellStore } from "./workspace-shell-store.ts";
import { DOCUMENT_KINDS, READER_FONT_FAMILIES } from "@inkade/core";

const EMPTY_DOCS: readonly DocumentSummary[] = [];
const EMPTY_SPACES: readonly Space[] = [];

function resolveReaderFont(pref: ReaderFontFamilyPref): ReaderFontFamilyPref {
  return pref === READER_FONT_FAMILIES.byKey.Serif || pref === READER_FONT_FAMILIES.byKey.Mono
    ? pref
    : READER_FONT_FAMILIES.byKey.Sans;
}

export interface WorkspaceSplitPaneProps {
  readonly primaryDocumentId?: DocumentId | null | undefined;
  readonly isPrimaryDailyToday?: boolean | undefined;
  readonly splitMode: "doc" | "daily";
  readonly splitDocId: DocumentId | null;
  readonly onChangeSplitMode: (mode: "doc" | "daily") => void;
  readonly onChangeSplitDocId: (docId: DocumentId | null) => void;
  readonly onClose: () => void;
  readonly onSwapPrimary?: ((targetDocId: DocumentId) => void) | undefined;
  readonly readOnly?: boolean | undefined;
}

function useSplitPaneDataAndBatches(args: {
  readonly primaryDocumentId: DocumentId | null;
  readonly splitMode: "doc" | "daily";
  readonly splitDocId: DocumentId | null;
}) {
  const { primaryDocumentId, splitMode, splitDocId } = args;
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const localOutlineBatch = useLocalFirstOutlineBatch();
  const queryClient = useQueryClient();
  const today = useMemo(() => getTodayDailyDate(), []);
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
  const splitDocQuery = useInkadeDocument(splitMode === "doc" ? (splitDocId ?? undefined) : undefined);
  const splitDocNodesQuery = useInkadeOutlineNodes(
    splitMode === "doc" && splitDocId && splitDocQuery.data?.kind === DOCUMENT_KINDS.byKey.Outline
      ? splitDocId
      : undefined,
  );
  const splitDailyQuery = useInkadeDailyOutline(today, { enabled: splitMode === "daily" });

  const runSplitBatch = useCallback(
    (
      targetDocId: DocumentId,
      operations: readonly OutlineBatchOperation[],
      applyNodesToCache: (nodes: readonly OutlineNode[]) => void,
      invalidateOnFullFailure: () => void,
      dailyDate?: string,
    ): Promise<BatchOutlineNodesResult | void> => {
      let savedLocally = false;
      return runDocOutlineBatch({
        execute: async () => {
          const res = await localOutlineBatch.mutateAsync({
            documentId: targetDocId,
            operations,
            ...(dailyDate !== undefined ? { dailyDate } : {}),
          });
          savedLocally = res.mutationIds.length > 0;
          return {
            documentId: targetDocId,
            tempIdMap: res.tempIdMap,
            created: [],
            updated: [],
            moved: [],
            deletedIds: [],
            nodes: res.nodes,
          };
        },
        applyNodesToCache,
        onPartialOrSuccessInvalidate: () => {
          if (!savedLocally) {
            void Promise.all(inkadeInvalidations.taskChanged(queryClient));
          }
        },
        onFullFailureInvalidate: invalidateOnFullFailure,
        t,
      });
    },
    [localOutlineBatch, queryClient, t],
  );

  const handleSplitOutlineBatch = useCallback(
    (operations: readonly OutlineBatchOperation[]) =>
      !splitDocId
        ? Promise.resolve(undefined)
        : runSplitBatch(
            splitDocId,
            operations,
            (nodes) => queryClient.setQueryData(inkadeQueryKeys.outlineNodes(splitDocId), nodes),
            () => void invalidateQueryKey(queryClient, inkadeQueryKeys.outlineNodes(splitDocId)),
          ),
    [queryClient, runSplitBatch, splitDocId],
  );

  const handleSplitDailyBatch = useCallback(
    (operations: readonly OutlineBatchOperation[]) => {
      const targetDocId = splitDailyQuery.data?.document.id;
      if (!targetDocId) return Promise.resolve(undefined);
      return runSplitBatch(
        targetDocId,
        operations,
        (nodes) =>
          queryClient.setQueryData<DailyOutlineResponse>(inkadeQueryKeys.dailyOutline(today), (prev) =>
            prev ? { ...prev, nodes } : prev,
          ),
        () => void invalidateQueryKey(queryClient, inkadeQueryKeys.dailyOutline(today)),
        today,
      );
    },
    [queryClient, runSplitBatch, splitDailyQuery.data?.document.id, today],
  );

  const pickerOptions = useMemo(
    () =>
      resolveSplitPickerOptions({
        secondaryDocs,
        activeSplitDoc: splitDocQuery.data,
        primaryDocumentId,
      }),
    [primaryDocumentId, secondaryDocs, splitDocQuery.data],
  );

  return {
    client,
    spaces,
    workspaceDocs,
    pickerOptions,
    splitDocQuery,
    splitDocNodesQuery,
    splitDailyQuery,
    handleSplitOutlineBatch,
    handleSplitDailyBatch,
  };
}

function useSplitPaneWikilinkAndSwap(args: {
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly primaryDocumentId: DocumentId | null;
  readonly activeSwapTargetDocId: DocumentId | undefined;
  readonly onChangeSplitDocId: (docId: DocumentId | null) => void;
  readonly onChangeSplitMode: (mode: "doc" | "daily") => void;
  readonly onSwapPrimary?: ((targetDocId: DocumentId) => void) | undefined;
}) {
  const {
    workspaceDocs,
    primaryDocumentId,
    activeSwapTargetDocId,
    onChangeSplitDocId,
    onChangeSplitMode,
    onSwapPrimary,
  } = args;
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();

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
        inkadeNotifier.error(t("document.referencedDocNotFound", { target: targetSlugOrTitle }));
      }
    },
    [onChangeSplitDocId, onChangeSplitMode, t, workspaceDocs],
  );

  const handleSwapPrimary = useCallback(() => {
    if (!activeSwapTargetDocId) return;
    if (onSwapPrimary) {
      onSwapPrimary(activeSwapTargetDocId);
      return;
    }
    if (primaryDocumentId && primaryDocumentId !== activeSwapTargetDocId) {
      useWorkspaceShellStore.getState().openSplitDocument(primaryDocumentId);
    }
    navigation.openDocument(activeSwapTargetDocId);
  }, [activeSwapTargetDocId, navigation, onSwapPrimary, primaryDocumentId]);

  return { navigation, handleOpenWikilink, handleSwapPrimary };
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
  readOnly = false,
}: WorkspaceSplitPaneProps): React.ReactElement {
  useKatexStylesheet();
  const { t } = useInkadeTranslation();
  const { effectiveTheme } = useThemePreference();
  const { typography } = useReaderTypography();

  const {
    client,
    spaces,
    workspaceDocs,
    pickerOptions,
    splitDocQuery,
    splitDocNodesQuery,
    splitDailyQuery,
    handleSplitOutlineBatch,
    handleSplitDailyBatch,
  } = useSplitPaneDataAndBatches({ primaryDocumentId, splitMode, splitDocId });

  const splitMirrorDocumentId =
    splitMode === "daily" ? splitDailyQuery.data?.document.id : splitDocQuery.data?.id;
  const splitMirrorActions = useOutlineMirrorActions({ documentId: splitMirrorDocumentId });
  const activeSwapTargetDocId =
    splitMode === "doc" ? splitDocQuery.data?.id : splitDailyQuery.data?.document.id;
  const { navigation, handleOpenWikilink, handleSwapPrimary } = useSplitPaneWikilinkAndSwap({
    workspaceDocs,
    primaryDocumentId,
    activeSwapTargetDocId,
    onChangeSplitDocId,
    onChangeSplitMode,
    onSwapPrimary,
  });

  const paneRef = useRef<HTMLElement>(null);
  const readerContentRef = useRef<HTMLDivElement>(null);
  const [findOpen, setFindOpen] = useState(false);
  useEffect(() => {
    setFindOpen(false);
  }, [splitDocId, splitMode]);
  useScopedFindShortcut({ scope: "nested", containerRef: paneRef, onOpen: () => setFindOpen(true) });

  return (
    <aside
      aria-label={t("document.splitPaneHeader")}
      className="flex h-full min-h-0 w-full flex-col bg-background outline-none print:hidden"
      {...{ [NESTED_FIND_SCOPE_ATTR]: NESTED_FIND_SCOPE_VALUE }}
      ref={paneRef}
      tabIndex={-1}
    >
      <SplitPaneHeader
        activeSwapTargetDocId={activeSwapTargetDocId}
        dailyDocTitle={splitDailyQuery.data?.document.title}
        isPrimaryDailyToday={isPrimaryDailyToday}
        onChangeSplitDocId={onChangeSplitDocId}
        onChangeSplitMode={onChangeSplitMode}
        onClose={onClose}
        onSwapPrimary={handleSwapPrimary}
        pickerOptions={pickerOptions}
        splitDocId={splitDocId}
        splitMode={splitMode}
      />
      <ScrollArea className="min-h-0 flex-1" lockAxis="x" overscrollContain>
        <div className="p-4">
          <SplitPaneBody
            effectiveTheme={effectiveTheme}
            findOpen={findOpen}
            isPrimaryDailyToday={isPrimaryDailyToday}
            onBatchDaily={handleSplitDailyBatch}
            onBatchDoc={handleSplitOutlineBatch}
            onCopyBlockLink={splitMirrorActions.handleCopyBlockLink}
            onCreateMirror={splitMirrorActions.handleCreateOutlineMirror}
            onFindOpenChange={setFindOpen}
            onIssueArtifactTicket={(artifactId) => client.artifacts.issueSandboxTicket(artifactId)}
            onOpenBlockDeepLink={splitMirrorActions.handleOpenBlockDeepLink}
            onOpenMirroredSource={(mirrorId) =>
              void splitMirrorActions.handleOpenMirroredSource(mirrorId)
            }
            onOpenSecuritySettings={() => navigation.openSettings?.("security")}
            onOpenWikilink={handleOpenWikilink}
            onSearchWorkspaceNodes={splitMirrorActions.handleSearchWorkspaceNodes}
            onSubmitArtifactComment={(artifactId, input) =>
              client.artifacts.submitComment(artifactId, input)
            }
            primaryDocumentId={primaryDocumentId}
            readOnly={readOnly}
            readerContentRef={readerContentRef}
            readerFont={resolveReaderFont(typography.fontFamily)}
            readerMeasure={typography.measure}
            spaces={spaces}
            splitDailyData={splitDailyQuery.data}
            splitDailyPending={splitDailyQuery.isPending}
            splitDocData={splitDocQuery.data}
            splitDocId={splitDocId}
            splitDocNodes={splitDocNodesQuery.data}
            splitDocNodesPending={splitDocNodesQuery.isPending}
            splitDocPending={splitDocQuery.isPending}
            splitMode={splitMode}
            workspaceDocs={workspaceDocs}
          />
        </div>
      </ScrollArea>
    </aside>
  );
}
