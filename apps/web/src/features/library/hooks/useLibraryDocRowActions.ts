import type { DocumentRecord, DocumentSummary, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useCreateShareLinkMutation, useInkadeMutation } from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { useCallback } from "react";
import { buildPublicShareUrl, resolveWebAppBaseUrl } from "../../../lib/public-urls.ts";
import { dispatchOrOpenThreadDialog } from "../../shell/embed-host-bridge.ts";
import { useWorkspaceShellStore } from "../../shell/workspace-shell-store.ts";
import type { DocumentContextMenuHandlers } from "../../shell/EntityContextMenus.tsx";
import { buildDocumentContextMenuEntries } from "../../shell/EntityContextMenus.tsx";
import type { EntityContextMenuEntry } from "../../shell/EntityContextMenu.tsx";
import { inkadeNotifier } from "../../shell/notifier.ts";
import type { LibraryTagEditDialogProps } from "../components/LibraryTagEditDialog.tsx";
import type { LibraryWorkspaceState } from "../useLibraryWorkspace.ts";
import {
  buildLibraryDocClipboardHandlers,
  buildLibraryDocExportHandlers,
  type LibraryDocClient,
  type LibraryDocFailureHandler,
} from "./library-doc-row-export-actions.ts";
import { useLibraryTagEditor } from "./useLibraryTagEditor.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core";

export interface BuildLibraryDocMenuOptions {
  readonly canSplit?: boolean | undefined;
  readonly canOpenEnterShortcut?: boolean | undefined;
}

export interface UseLibraryDocRowActionsResult {
  readonly buildMenuItems: (
    doc: DocumentSummary,
    options?: BuildLibraryDocMenuOptions,
  ) => readonly EntityContextMenuEntry[];
  readonly tagEditorProps: LibraryTagEditDialogProps;
}

type RowActionState = Pick<
  LibraryWorkspaceState,
  | "activeSpaces"
  | "allWorkspaceTags"
  | "isReadOnly"
  | "isLgUp"
  | "selectedDocId"
  | "splitDocId"
  | "setSplitDocId"
  | "quickMoveSpaceMutation"
  | "quickUpdateTagsMutation"
  | "togglePinMutation"
  | "navigation"
>;

async function writeClipboardWithToast(
  value: string,
  options: {
    readonly successTitle?: string | undefined;
    readonly successDescription?: string | undefined;
    readonly failureTitle: string;
  },
): Promise<boolean> {
  if (!value) return false;
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clipboard?.writeText) {
    inkadeNotifier.error(options.failureTitle);
    return false;
  }
  try {
    await clipboard.writeText(value);
    if (options.successTitle) {
      inkadeNotifier.success(options.successTitle, options.successDescription);
    }
    return true;
  } catch (err) {
    inkadeNotifier.error(options.failureTitle, err);
    return false;
  }
}

function useLibraryDocShareAction(t: ReturnType<typeof useInkadeTranslation>["t"]) {
  return useCreateShareLinkMutation({
    onSuccess: (link) => {
      const shareUrl = buildPublicShareUrl(resolveWebAppBaseUrl(), link.token);
      void writeClipboardWithToast(shareUrl, {
        successTitle: t("common.contextCopyLink"),
        successDescription: shareUrl,
        failureTitle: t("controlUi.copyFailed"),
      });
    },
    onError: (err) => inkadeNotifier.error(t("inspector.shareLinkCreateFailed"), err),
  });
}

function useLibraryDocTrashAction(
  t: ReturnType<typeof useInkadeTranslation>["t"],
  client: LibraryDocClient,
) {
  return useInkadeMutation<DocumentRecord, DocumentSummary>(
    {
      mutationFn: (apiClient, doc) => apiClient.documents.trash(doc.id),
      onSuccessInvalidate: ({ variables, queryClient }) =>
        inkadeInvalidations.documentChanged(queryClient, { documentId: variables.id }),
    },
    {
      networkMode: "always",
      onSuccess: (_record, doc) => {
        inkadeNotifier.withUndo({
          title: t("document.trashedToast", { title: doc.title }),
          undoErrorTitle: t("common.undoFailed"),
          onUndo: async () => {
            await client.documents.restore(doc.id);
            inkadeNotifier.success(t("document.restoredToast"));
          },
        });
      },
      onError: (err) => inkadeNotifier.error(t("document.trashFailed"), err),
    },
  );
}

interface RowMenuHandlerContext {
  readonly state: RowActionState;
  readonly client: LibraryDocClient;
  readonly copyText: (value: string, title?: string) => void;
  readonly failWith: LibraryDocFailureHandler;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly share: { mutate: (input: { documentId: DocumentSummary["id"] }) => void };
  readonly trash: { mutate: (doc: DocumentSummary) => void };
  readonly onManageTags: (doc: DocumentSummary) => void;
}

function buildRowMenuHandlers(
  doc: DocumentSummary,
  options: BuildLibraryDocMenuOptions | undefined,
  context: RowMenuHandlerContext,
): DocumentContextMenuHandlers {
  const { client, copyText, failWith, onManageTags, share, state, t, trash } = context;
  const canSplit =
    Boolean(options?.canSplit) &&
    state.isLgUp &&
    Boolean(state.selectedDocId) &&
    state.selectedDocId !== doc.id;

  return {
    doc,
    spaces: state.activeSpaces,
    isReadOnly: state.isReadOnly,
    canSplit,
    enableOpenShortcut: options?.canOpenEnterShortcut,
    onOpen: () => state.navigation.openDocument(doc.id),
    onOpenSplit: () => {
      state.setSplitDocId(state.splitDocId === doc.id ? null : doc.id);
    },
    onMoveSpace: (spaceId: SpaceId) => state.quickMoveSpaceMutation.mutate({ docId: doc.id, spaceId }),
    onManageTags: () => onManageTags(doc),
    onTogglePin: () => state.togglePinMutation.mutate({ docId: doc.id, pinned: !doc.pinned }),
    onDispatchAde: () =>
      dispatchOrOpenThreadDialog(
        {
          target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
          spaceId: doc.spaceId,
          title: doc.title,
          excerpt: doc.excerpt,
        },
        (target) => useWorkspaceShellStore.getState().openDispatchAdeDialog(target),
      ),
    ...buildLibraryDocClipboardHandlers({
      doc,
      client,
      copyText,
      failWith,
      copyMarkdownLabel: t("common.contextCopyMarkdown"),
      copyPromptLabel: t("common.contextCopyPrompt"),
    }),
    ...buildLibraryDocExportHandlers({ doc, client, failWith }),
    onShare: () => share.mutate({ documentId: doc.id }),
    onTrash: () => trash.mutate(doc),
  };
}

/**
 * One document action surface shared by every Library layout (List / Grid / Board / Table).
 * Owns the full 15-handler `buildDocumentContextMenuEntries` contract: open, split, move space,
 * manage tags, pin, dispatch ADE, copy (link/title/Markdown/prompt), export (md/html/docx/pdf),
 * share, and trash-with-undo.
 */
export function useLibraryDocRowActions(
  state: RowActionState,
): UseLibraryDocRowActionsResult {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const share = useLibraryDocShareAction(t);
  const trash = useLibraryDocTrashAction(t, client);
  const tagEditor = useLibraryTagEditor({
    allWorkspaceTags: state.allWorkspaceTags,
    quickUpdateTagsMutation: state.quickUpdateTagsMutation,
  });
  const openTagEditor = tagEditor.open;

  const copyText = useCallback(
    (value: string, title?: string): void => {
      void writeClipboardWithToast(value, {
        successTitle: title,
        failureTitle: t("controlUi.copyFailed"),
      });
    },
    [t],
  );

  const failWith = useCallback<LibraryDocFailureHandler>(
    (failureKey) => (err) => inkadeNotifier.error(t(failureKey as "document.actionFailed"), err),
    [t],
  );

  const buildMenuItems = useCallback(
    (doc: DocumentSummary, options?: BuildLibraryDocMenuOptions) =>
      buildDocumentContextMenuEntries(
        buildRowMenuHandlers(doc, options, {
          state,
          client,
          copyText,
          failWith,
          t,
          share,
          trash,
          onManageTags: openTagEditor,
        }),
        t,
      ),
    [client, copyText, failWith, openTagEditor, share, state, t, trash],
  );

  return { buildMenuItems, tagEditorProps: tagEditor.props };
}
