import type { MobileReadSelectionChangeMessage } from "@inkade/core/pure";
import {
  asDocumentId,
  COMMENT_STATUSES,
  HIGHLIGHT_COLORS,
  isSafeExternalUrl,
  MOBILE_SELECTION_INTENTS,
  resolveSafeTaskSourceExcerpt,
  todayLocalDateString,
  type CommentColor,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type EntityCommentId,
  type EntityCommentRecord,
  type HighlightColor,
  type MobileSelectionIntent,
  type SpaceId,
  COMMENT_ANCHOR_KINDS,
  COMMENT_COLORS,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  useCreateShareLinkMutation,
  useLocalFirstEntityCommentMutations,
} from "@inkade/client-runtime";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { useRouter } from "expo-router";
import { navigateToTab } from "../navigation/mobile-navigation.ts";
import type React from "react";
import { useCallback, useEffect, useRef } from "react";
import * as ReactNative from "react-native";
import { Linking, Platform } from "react-native";
import { formatErrorMessage } from "../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { readReplicaWorkspaceDocuments } from "../lib/workspace-document-pool.ts";
import { useMobileWorkspaceDataAdapter } from "../providers/MobileSdkSyncProvider.tsx";
import { guardLocalOnlyCapability } from "../shell/local-only-capability-ui.ts";
import { useAppStore } from "../store/app-store.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";
import { findMobileWorkspaceDocByTarget } from "./editor-canvas-mappers.ts";
import { formatMobileWikilinkTarget } from "./document-wikilink-target.ts";
import {
  exportMarkdownAsLocalFile,
  shareMarkdownAsText,
  type MarkdownFileSystemLike,
  type ShareTextApi,
} from "./export-markdown-file.ts";
import { useDocumentAiRewriteCoordinator } from "./useDocumentAiRewriteCoordinator.ts";

export interface UseDocumentActionsParams {
  readonly document: DocumentRecord | undefined;
  readonly displayTitle: string;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly canvasRef?: React.RefObject<EditorCanvasWebViewHandle | null> | undefined;
  readonly onOpenAiAde?:
    | ((initialTab: "rewrite" | "ask", selection: DocumentSelectionAnchor) => void)
    | undefined;
  readonly onNavigateBack: () => void;
  readonly onNavigateToDocument?: ((documentId: DocumentId) => void | Promise<void>) | undefined;
}

export type ReadSelectionChangeMessage = MobileReadSelectionChangeMessage;

/** Trimmed, non-empty read-mode selection anchor shared by the action bar and note sheet. */
export interface DocumentSelectionAnchor {
  readonly documentId: string;
  readonly quote: string;
  readonly prefixContext?: string | undefined;
  readonly suffixContext?: string | undefined;
}

export interface SaveSelectionNoteInput {
  readonly selection: DocumentSelectionAnchor;
  readonly color: HighlightColor;
  readonly bodyMarkdown: string;
}

/**
 * Narrows a Bridge v2 `read_selection_change` into the trimmed anchor actions can persist.
 * Returns `null` for an inactive/empty selection so no caller can create a quote-less comment.
 */
export function resolveDocumentSelectionAnchor(
  change: ReadSelectionChangeMessage | null | undefined,
): DocumentSelectionAnchor | null {
  const quote = change?.quote?.trim() ?? "";
  if (!change?.active || !quote) return null;
  return {
    documentId: change.documentId,
    quote,
    // Context anchors are slices of the source text: keep their edge whitespace verbatim so
    // re-anchoring matches the same characters the canvas observed.
    ...(change.prefixContext ? { prefixContext: change.prefixContext } : {}),
    ...(change.suffixContext ? { suffixContext: change.suffixContext } : {}),
  };
}

const MAX_SELECTION_TASK_TITLE_LENGTH = 120;

/** Collapses selection whitespace and caps the title without splitting a surrogate pair. */
function buildSelectionTaskTitle(quote: string): string {
  const collapsed = quote.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_SELECTION_TASK_TITLE_LENGTH) return collapsed;
  let head = "";
  for (const char of collapsed) {
    if (head.length + char.length > MAX_SELECTION_TASK_TITLE_LENGTH - 1) break;
    head += char;
  }
  return `${head.trimEnd()}…`;
}

/** The canvas persists highlight semantics, while entity comments use the shared comment palette. */
function toCommentColor(color: HighlightColor): CommentColor {
  return color === HIGHLIGHT_COLORS.byKey.Blue ? "sky" : color;
}

function useDocumentMetaAndTrashActions({
  document,
  displayTitle,
  onNavigateBack,
}: Pick<UseDocumentActionsParams, "document" | "displayTitle" | "onNavigateBack">) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const adapter = useMobileWorkspaceDataAdapter();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const trashedPendingExitRef = useRef(false);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const handleChangeSpace = useCallback(
    async (spaceId: SpaceId): Promise<void> => {
      if (!document || !adapter) return;
      try {
        await adapter.documents.update(document.id, { spaceId });
        if (adapter.mode === "connected") {
          void Promise.all(
            inkadeInvalidations.documentChanged(queryClient, {
              documentId: document.id,
              kind: document.kind,
            }),
          );
        }
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("document.movedSpace"), tone: "success" });
      } catch {
        showToast({ message: t("document.moveSpaceFailed"), tone: "error" });
      }
    },
    [adapter, document, hapticsEnabled, queryClient, showToast, t],
  );

  const handleTogglePin = useCallback(async (): Promise<void> => {
    if (!document || !adapter) return;
    const nextPinned = !document.pinned;
    try {
      await adapter.documents.update(document.id, { pinned: nextPinned });
      if (adapter.mode === "connected") {
        void Promise.all(
          inkadeInvalidations.documentChanged(queryClient, {
            documentId: document.id,
            kind: document.kind,
          }),
        );
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({
        message: nextPinned ? t("document.pinnedToast") : t("document.unpinnedToast"),
        tone: "success",
      });
    } catch {
      showToast({ message: t("document.pinFailed"), tone: "error" });
    }
  }, [adapter, document, hapticsEnabled, queryClient, showToast, t]);

  const handleUndoTrash = useCallback(async (): Promise<void> => {
    if (!document || !adapter) return;
    trashedPendingExitRef.current = false;
    try {
      await adapter.documents.restore(document.id);
      if (adapter.mode === "connected") {
        void Promise.all(
          inkadeInvalidations.documentChanged(queryClient, {
            documentId: document.id,
            kind: document.kind,
          }),
        );
      }
      showToast({ message: t("document.restoredToast"), tone: "success" });
    } catch {
      showToast({ message: t("common.undoFailed"), tone: "error" });
    }
  }, [adapter, document, queryClient, showToast, t]);

  const handleTrashDocument = useCallback(async (): Promise<void> => {
    if (!document || !adapter) return;
    try {
      await adapter.documents.trash(document.id);
      if (adapter.mode === "connected") {
        void Promise.all(
          inkadeInvalidations.documentChanged(queryClient, {
            documentId: document.id,
            kind: document.kind,
          }),
        );
      }
      trashedPendingExitRef.current = true;
      showToast(
        {
          message: t("document.trashedToast", { title: displayTitle }),
          tone: "warning",
          onUndo: () => {
            void handleUndoTrash();
          },
          onDismiss: () => {
            if (trashedPendingExitRef.current) {
              trashedPendingExitRef.current = false;
              if (isMountedRef.current) onNavigateBack();
            }
          },
        },
        5000,
      );
    } catch {
      showToast({ message: t("document.trashFailed"), tone: "error" });
    }
  }, [
    adapter,
    displayTitle,
    document,
    handleUndoTrash,
    onNavigateBack,
    queryClient,
    showToast,
    t,
  ]);

  return {
    handleChangeSpace,
    handleTogglePin,
    handleTrashDocument,
  };
}

function useDocumentSelectionAndCommentActions(
  document: DocumentRecord | undefined,
  onOpenAiAde?: UseDocumentActionsParams["onOpenAiAde"],
) {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const adapter = useMobileWorkspaceDataAdapter();
  const localMode = adapter?.mode === "local_only";
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const commentMutations = useLocalFirstEntityCommentMutations();

  const handleDispatchSelection = useCallback(
    (payload: {
      readonly documentId: string;
      readonly quote: string;
      readonly intent?: MobileSelectionIntent | undefined;
      readonly prefixContext?: string | undefined;
      readonly suffixContext?: string | undefined;
    }): void => {
      const cleanQuote = payload.quote.trim();
      if (!cleanQuote) return;
      if (localMode) {
        if (payload.intent === MOBILE_SELECTION_INTENTS.byKey.Highlight) {
          showToast({ message: t("mobile.doc.localOnlyActionUnsupported"), tone: "warning" });
          return;
        }
        guardLocalOnlyCapability("remote_ai_briefing", {
          t,
          onOpenConnect: () => router.push("/connect"),
        });
        return;
      }

      if (payload.intent === MOBILE_SELECTION_INTENTS.byKey.Highlight) {
        const targetDocId = asDocumentId(payload.documentId);
        commentMutations.create.mutate(
          {
            ...(document ? { spaceId: document.spaceId } : {}),
            input: {
              targetType: CORE_ENTITY_TYPES.byKey.Document,
              targetId: targetDocId,
              anchorKind: COMMENT_ANCHOR_KINDS.byKey.TextQuote,
              color: COMMENT_COLORS.byKey.Amber,
              anchor: { quote: cleanQuote },
              bodyMarkdown: "",
            },
          },
          {
            onSuccess: () => {
              void Promise.all(
                inkadeInvalidations.entityCommentChanged(queryClient, {
                  targetType: CORE_ENTITY_TYPES.byKey.Document,
                  targetId: targetDocId,
                }),
              );
              void triggerOutcomeHaptic(hapticsEnabled, "success");
              showToast({ message: t("document.highlightCreated"), tone: "success" });
            },
            onError: () => showToast({ message: t("document.highlightFailed"), tone: "error" }),
          },
        );
        return;
      }

      void triggerSelectionHaptic(hapticsEnabled);
      onOpenAiAde?.(payload.intent === MOBILE_SELECTION_INTENTS.byKey.AskAgent ? "ask" : "rewrite", {
        documentId: payload.documentId,
        quote: cleanQuote,
        ...(payload.prefixContext ? { prefixContext: payload.prefixContext } : {}),
        ...(payload.suffixContext ? { suffixContext: payload.suffixContext } : {}),
      });
    },
    [commentMutations.create, document, hapticsEnabled, localMode, onOpenAiAde, queryClient, router, showToast, t],
  );

  const handleToggleResolveComment = useCallback(
    (comment: EntityCommentRecord): void => {
      if (!document) return;
      if (localMode) {
        showToast({ message: t("mobile.doc.localOnlyActionUnsupported"), tone: "warning" });
        return;
      }
      const nextStatus = comment.status === COMMENT_STATUSES.byKey.Resolved ? "open" : "resolved";
      commentMutations.update.mutate(
        { commentId: comment.id, patch: { status: nextStatus }, baseVersion: comment.version },
        {
          onSuccess: () =>
            showToast({
              message:
                nextStatus === COMMENT_STATUSES.byKey.Resolved
                  ? t("document.threadResolved")
                  : t("document.threadReopened"),
              tone: "success",
            }),
          onError: () => showToast({ message: t("document.highlightFailed"), tone: "error" }),
        },
      );
    },
    [commentMutations.update, document, localMode, showToast, t],
  );

  const handleDeleteComment = useCallback(
    async (commentId: EntityCommentId): Promise<boolean> => {
      if (!document) return false;
      if (localMode) {
        showToast({ message: t("mobile.doc.localOnlyActionUnsupported"), tone: "warning" });
        return false;
      }
      try {
        await commentMutations.remove.mutateAsync({
          commentId,
          targetType: CORE_ENTITY_TYPES.byKey.Document,
          targetId: document.id,
        });
        showToast({ message: t("document.highlightDeleted"), tone: "success" });
        return true;
      } catch {
        showToast({ message: t("document.highlightFailed"), tone: "error" });
        return false;
      }
    },
    [commentMutations.remove, document, localMode, showToast, t],
  );

  return { handleDispatchSelection, handleToggleResolveComment, handleDeleteComment };
}

function useDocumentSelectionQuickActions(
  document: DocumentRecord | undefined,
  displayTitle: string,
) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const adapter = useMobileWorkspaceDataAdapter();
  const localMode = adapter?.mode === "local_only";
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const commentMutations = useLocalFirstEntityCommentMutations();

  const handleSaveSelectionNote = useCallback(
    async (input: SaveSelectionNoteInput, clearSelection?: () => void): Promise<boolean> => {
      const { selection } = input;
      if (!document || selection.documentId !== document.id || !selection.quote.trim()) {
        return false;
      }
      if (localMode) {
        showToast({ message: t("mobile.doc.localOnlyActionUnsupported"), tone: "warning" });
        return false;
      }
      const targetDocId = asDocumentId(selection.documentId);
      const bodyMarkdown = input.bodyMarkdown.trim();
      try {
        await commentMutations.create.mutateAsync({
          spaceId: document.spaceId,
          input: {
            targetType: CORE_ENTITY_TYPES.byKey.Document,
            targetId: targetDocId,
            anchorKind: COMMENT_ANCHOR_KINDS.byKey.TextQuote,
            color: toCommentColor(input.color),
            anchor: {
              quote: selection.quote.trim(),
              ...(selection.prefixContext ? { prefixContext: selection.prefixContext } : {}),
              ...(selection.suffixContext ? { suffixContext: selection.suffixContext } : {}),
            },
            bodyMarkdown,
          },
        });
        await Promise.all(
          inkadeInvalidations.entityCommentChanged(queryClient, {
            targetType: CORE_ENTITY_TYPES.byKey.Document,
            targetId: targetDocId,
          }),
        ).catch(() => {
          /* Best-effort cache refresh after the local-first comment landed. */
        });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.doc.selectionNoteSavedToast"), tone: "success" });
        clearSelection?.();
        return true;
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: t("mobile.doc.selectionNoteFailedToast"), tone: "error" });
        return false;
      }
    },
    [commentMutations.create, document, hapticsEnabled, localMode, queryClient, showToast, t],
  );

  const handleCopySelectionQuote = useCallback(
    async (
      selection: DocumentSelectionAnchor,
      clearSelection?: () => void,
    ): Promise<void> => {
      const cleanQuote = selection.quote.trim();
      if (!cleanQuote) return;
      const backlink = document
        ? formatMobileWikilinkTarget(document, t("common.untitled"))
        : displayTitle;
      try {
        await Clipboard.setStringAsync(`> ${cleanQuote}\n\n— ${backlink}`);
        void triggerSelectionHaptic(hapticsEnabled);
        showToast({ message: t("mobile.doc.selectionQuoteCopiedToast"), tone: "success" });
        clearSelection?.();
      } catch {
        showToast({ message: t("document.actionFailed"), tone: "error" });
      }
    },
    [displayTitle, document, hapticsEnabled, showToast, t],
  );

  const handleCreateTaskFromSelection = useCallback(
    async (
      selection: DocumentSelectionAnchor,
      clearSelection?: () => void,
    ): Promise<void> => {
      const cleanQuote = selection.quote.trim();
      if (!document || selection.documentId !== document.id || !cleanQuote) return;
      const backlink = formatMobileWikilinkTarget(document, t("common.untitled"));
      const safeExcerpt = resolveSafeTaskSourceExcerpt({
        sourceSpaceId: document.spaceId,
        targetSpaceId: document.spaceId,
        excerpt: cleanQuote,
        sourceRef: backlink,
      });
      const descriptionMarkdown = safeExcerpt.excerpt
        ? `> ${safeExcerpt.excerpt}\n\n${backlink}`
        : backlink;
      try {
        if (!adapter) throw new Error("Workspace data adapter unavailable");
        const createdTask = await adapter.tasks.create({
          spaceId: document.spaceId,
          title: buildSelectionTaskTitle(cleanQuote),
          descriptionMarkdown,
          properties: {
            sourceDocumentId: document.id,
            sourceSpaceId: document.spaceId,
          },
          parseQuickSyntax: false,
        });
        if (adapter.mode === "connected") {
          await Promise.all(inkadeInvalidations.taskChanged(queryClient, createdTask.id)).catch(
            () => {
              /* Best-effort task cache refresh after the task landed. */
            },
          );
        }
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.doc.selectionTaskCreatedToast"), tone: "success" });
        clearSelection?.();
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: t("mobile.doc.selectionTaskFailedToast"), tone: "error" });
      }
    },
    [adapter, document, hapticsEnabled, queryClient, showToast, t],
  );

  return { handleSaveSelectionNote, handleCopySelectionQuote, handleCreateTaskFromSelection };
}

function resolveNativeShareApi(): ShareTextApi | null {
  const shareApi = (
    ReactNative as {
      readonly Share?: ShareTextApi;
    }
  ).Share;
  return shareApi ?? null;
}

async function loadNativeMarkdownFileSystem(): Promise<MarkdownFileSystemLike> {
  const modernFs = await import("expo-file-system");
  const NativeFile = modernFs.File;
  const FileAdapter = class {
    private readonly instance: InstanceType<typeof NativeFile>;
    readonly uri: string;
    constructor(...parts: unknown[]) {
      const [first, second] = parts;
      const dir = first === modernFs.Paths.cache ? modernFs.Paths.cache : modernFs.Paths.document;
      const name = typeof second === "string" ? second : "inkade-note.md";
      this.instance = new NativeFile(dir, name);
      this.uri = this.instance.uri;
    }
    create(options?: { readonly overwrite?: boolean; readonly intermediates?: boolean }): void {
      this.instance.create(options);
    }
    write(content: string | Uint8Array): Promise<void> | void {
      return this.instance.write(content);
    }
    delete(): void {
      this.instance.delete();
    }
  };
  if (Platform.OS !== "android") {
    return {
      Paths: modernFs.Paths,
      File: FileAdapter,
    };
  }
  const legacyFs = await import("expo-file-system/legacy");
  return {
    Paths: modernFs.Paths,
    File: FileAdapter,
    StorageAccessFramework: legacyFs.StorageAccessFramework,
    writeAsStringAsync: legacyFs.writeAsStringAsync,
  };
}

function selectConnectionBaseUrl(state: ReturnType<typeof useAppStore.getState>): string {
  if (state.connection.status === "connected" || state.connection.status === "connecting") {
    return state.connection.baseUrl;
  }
  return "";
}

function useDocumentShareExportAndDailyActions(
  document: DocumentRecord | undefined,
  displayTitle: string,
) {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const sdkCtx = useOptionalInkadeSdkContext();
  const adapter = useMobileWorkspaceDataAdapter();
  const isOnline = useAppStore((s) => s.isOnline);
  const connectionBaseUrl = useAppStore(selectConnectionBaseUrl);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const createShareLinkMutation = useCreateShareLinkMutation();

  const resolveExportMarkdown = useCallback(async (): Promise<string> => {
    if (!document) return "";
    if (adapter?.mode === "local_only" || !isOnline || !sdkCtx?.client) {
      return document.contentMarkdown;
    }
    return sdkCtx.client.documents.exportMarkdown(document.id);
  }, [adapter?.mode, document, isOnline, sdkCtx?.client]);

  const handleExcerptToDaily = useCallback(async (): Promise<void> => {
    if (!document || !adapter) return;
    const excerptSource = (document.excerpt || document.contentMarkdown)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 280);
    const backlink = formatMobileWikilinkTarget(document, t("common.untitled"));
    const contentMarkdown = excerptSource ? `> ${excerptSource}\n\n— ${backlink}` : backlink;
    try {
      const today = todayLocalDateString();
      await adapter.daily.append(today, { contentMarkdown });
      if (adapter.mode === "connected") {
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("mobile.doc.selectionExcerptSavedToast"), tone: "success" });
    } catch {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("mobile.doc.selectionExcerptFailedToast"), tone: "error" });
    }
  }, [adapter, document, hapticsEnabled, queryClient, showToast, t]);

  const handleExcerptSelectionToDaily = useCallback(
    async (
      selection: DocumentSelectionAnchor,
      clearSelection?: () => void,
    ): Promise<void> => {
      const cleanQuote = selection.quote.trim();
      if (!document || !adapter || selection.documentId !== document.id || !cleanQuote) return;
      const backlink = formatMobileWikilinkTarget(document, t("common.untitled"));
      const contentMarkdown = `> ${cleanQuote}\n\n— ${backlink}`;
      try {
        const today = todayLocalDateString();
        await adapter.daily.append(today, { contentMarkdown });
        if (adapter.mode === "connected") {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.dailyOutline(today) });
        }
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.doc.selectionExcerptSavedToast"), tone: "success" });
        clearSelection?.();
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: t("mobile.doc.selectionExcerptFailedToast"), tone: "error" });
      }
    },
    [adapter, document, hapticsEnabled, queryClient, showToast, t],
  );

  const handleCreateShareLink = useCallback(async (): Promise<void> => {
    if (!document) return;
    if (
      !guardLocalOnlyCapability("share_links", {
        t,
        onOpenConnect: () => router.push("/connect"),
      })
    ) {
      return;
    }
    const base = connectionBaseUrl.trim().replace(/\/+$/, "");
    if (!base) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("mobile.doc.shareLinkMissingBaseUrl"), tone: "error" });
      return;
    }
    try {
      const link = await createShareLinkMutation.mutateAsync({ documentId: document.id });
      const shareUrl = `${base}/share/${encodeURIComponent(link.token)}`;
      try {
        await Clipboard.setStringAsync(shareUrl);
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: t("mobile.doc.shareLinkCopyFailed"), tone: "error" });
        return;
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("mobile.doc.shareLinkCreated"), tone: "success" });
    } catch {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("mobile.doc.shareLinkFailed"), tone: "error" });
    }
  }, [connectionBaseUrl, createShareLinkMutation, document, hapticsEnabled, router, showToast, t]);

  const handleShareMarkdownText = useCallback(async (): Promise<void> => {
    if (!document) return;
    try {
      const markdown = await resolveExportMarkdown();
      const outcome = await shareMarkdownAsText({
        title: displayTitle || t("document.untitledPlaceholder"),
        markdown,
        shareApi: resolveNativeShareApi(),
      });
      if (outcome.status === "cancelled") return;
      if (outcome.status === "unsupported") {
        showToast({ message: t("mobile.doc.shareMarkdownUnsupported"), tone: "warning" });
        return;
      }
      if (outcome.status === "failed") {
        showToast({ message: t("mobile.doc.exportMarkdownFailed"), tone: "error" });
        return;
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
    } catch {
      showToast({ message: t("mobile.doc.exportMarkdownFailed"), tone: "error" });
    }
  }, [displayTitle, document, hapticsEnabled, resolveExportMarkdown, showToast, t]);

  const handleExportMarkdown = useCallback(async (): Promise<void> => {
    if (!document) return;
    try {
      const markdown = await resolveExportMarkdown();
      const outcome = await exportMarkdownAsLocalFile({
        title: displayTitle || t("document.untitledPlaceholder"),
        markdown,
        platformOs: Platform.OS,
        fileSystemLoader: loadNativeMarkdownFileSystem,
        shareApi: resolveNativeShareApi(),
      });
      if (outcome.status === "cancelled") return;
      if (outcome.status === "unsupported") {
        showToast({ message: t("mobile.doc.exportMarkdownUnsupported"), tone: "warning" });
        return;
      }
      if (outcome.status === "failed") {
        showToast({ message: t("mobile.doc.exportMarkdownFailed"), tone: "error" });
        return;
      }
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({
        message: t("mobile.doc.exportMarkdownSuccess", { filename: outcome.filename }),
        tone: "success",
      });
    } catch {
      showToast({ message: t("mobile.doc.exportMarkdownFailed"), tone: "error" });
    }
  }, [displayTitle, document, hapticsEnabled, resolveExportMarkdown, showToast, t]);

  return {
    handleExcerptToDaily,
    handleExcerptSelectionToDaily,
    handleCreateShareLink,
    handleShareMarkdownText,
    handleExportMarkdown,
  };
}

export function useDocumentActions({
  document,
  displayTitle,
  workspaceDocs,
  canvasRef,
  onOpenAiAde,
  onNavigateBack,
  onNavigateToDocument,
}: UseDocumentActionsParams) {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const adapter = useMobileWorkspaceDataAdapter();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const metaActions = useDocumentMetaAndTrashActions({ document, displayTitle, onNavigateBack });
  const commentActions = useDocumentSelectionAndCommentActions(document, onOpenAiAde);
  const selectionActions = useDocumentSelectionQuickActions(document, displayTitle);
  const aiRewrite = useDocumentAiRewriteCoordinator(document, canvasRef);
  const extraActions = useDocumentShareExportAndDailyActions(document, displayTitle);

  const openDocumentTarget = useCallback(
    (targetId: DocumentId): void => {
      void triggerSelectionHaptic(hapticsEnabled);
      if (onNavigateToDocument) {
        void onNavigateToDocument(targetId);
        return;
      }
      router.push(`/doc/${encodeURIComponent(targetId)}`);
    },
    [router, hapticsEnabled, onNavigateToDocument],
  );

  const handleNavigateWikilink = useCallback(
    (target: string): void => {
      const matched = findMobileWorkspaceDocByTarget(workspaceDocs, target);
      if (matched) {
        openDocumentTarget(matched.id);
        return;
      }
      const cleanTarget = target.split("#", 1)[0]?.split("|", 1)[0]?.trim() ?? "";
      void (async () => {
        if (!adapter) {
          showToast({ message: t("document.referencedDocNotFound", { target }), tone: "warning" });
          return;
        }
        try {
          if (adapter.mode === "connected") {
            const sqliteDocs = await readReplicaWorkspaceDocuments();
            const replicaMatched = findMobileWorkspaceDocByTarget(sqliteDocs, target);
            if (replicaMatched) {
              openDocumentTarget(replicaMatched.id);
              return;
            }
          }
          const queriedDocs = await adapter.documents.list(
            cleanTarget ? { q: cleanTarget, limit: 25 } : { limit: 100 },
          );
          const matchedFromAdapter = findMobileWorkspaceDocByTarget(queriedDocs, target);
          if (matchedFromAdapter) {
            openDocumentTarget(matchedFromAdapter.id);
            return;
          }
          if (cleanTarget) {
            const allDocs = await adapter.documents.list({ limit: 100 });
            const matchedAll = findMobileWorkspaceDocByTarget(allDocs, target);
            if (matchedAll) {
              openDocumentTarget(matchedAll.id);
              return;
            }
          }
        } catch (err) {
          showToast({ message: formatErrorMessage(err, t), tone: "error" });
          return;
        }
        showToast({ message: t("document.referencedDocNotFound", { target }), tone: "warning" });
      })();
    },
    [adapter, openDocumentTarget, showToast, t, workspaceDocs],
  );

  const handleOpenExternalUrl = useCallback((url: string): void => {
    if (!isSafeExternalUrl(url)) return;
    void Linking.openURL(url).catch(() => {
      /* External URL handler unavailable on device. */
    });
  }, []);

  const handleOpenAdeBinding = useCallback(
    (payload: { readonly bindingId: string; readonly deepLink?: string | null | undefined }): void => {
      if (payload.deepLink && isSafeExternalUrl(payload.deepLink)) {
        void Linking.openURL(payload.deepLink).catch(() => {
          /* Best-effort external ADE deep link open. */
        });
      }
    },
    [],
  );

  const handleCopyText = useCallback(
    (text: string): void => {
      void Clipboard.setStringAsync(text)
        .then(() => {
          void triggerSelectionHaptic(hapticsEnabled);
          showToast({ message: t("common.copied"), tone: "success" });
        })
        .catch(() => showToast({ message: t("document.actionFailed"), tone: "error" }));
    },
    [hapticsEnabled, showToast, t],
  );

  const handleOpenLibraryView = useCallback(
    (payload: {
      readonly viewId?: string | undefined;
      readonly spaceId?: string | undefined;
      readonly query?: string | undefined;
    }): void => {
      void triggerSelectionHaptic(hapticsEnabled);
      const params: Record<string, string> = {};
      if (payload.spaceId?.trim()) params.spaceId = payload.spaceId.trim();
      if (payload.viewId?.trim()) params.view = payload.viewId.trim();
      if (payload.query?.trim()) params.query = payload.query.trim();
      navigateToTab(router, "library", params);
    },
    [router, hapticsEnabled],
  );

  return {
    ...metaActions,
    ...commentActions,
    ...selectionActions,
    ...extraActions,
    ...aiRewrite,
    handleNavigateWikilink,
    handleOpenExternalUrl,
    handleOpenAdeBinding,
    handleCopyText,
    handleOpenLibraryView,
  };
}
