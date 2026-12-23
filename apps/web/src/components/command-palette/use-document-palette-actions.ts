import { type DocumentId, type DocumentSummary, type Space } from "@inkade/core";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  useLocalFirstPatchDocumentMeta,
  useLocalFirstTrashRestoreDocument,
  useOptionalSyncEngine,
  type SyncReplicaQueryContext,
} from "@inkade/client-runtime";
import { saveBlob } from "@inkade/ui";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { readDocumentReplicaFirst } from "../../lib/replica-read-helpers.ts";
import {
  useActiveDocumentCommandEntry,
  type ActiveDocumentCommandEntry,
} from "../../features/docs/active-document-commands-store.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  buildAbsoluteAppUrl,
  buildPublicShareUrl,
  resolveWebAppBaseUrl,
} from "../../lib/public-urls.ts";
import type { CommandPaletteAction } from "./CommandPalette.tsx";
import {
  buildActiveDocumentExtraActions,
  buildDocumentCommandActions,
  type DocumentCommandActionHandlers,
} from "./command-document-actions.tsx";
import type { CommandTranslateFn } from "./command-translate-types.ts";
import { SYNC_LIFECYCLE_TRANSITIONS } from "@inkade/core";

type InkadeClient = ReturnType<typeof useInkadeClient>;

interface DocumentPaletteContext {
  readonly t: CommandTranslateFn;
  readonly client: InkadeClient;
  readonly syncCtx: SyncReplicaQueryContext | null;
  readonly queryClient: QueryClient;
  readonly hasSyncEngine: boolean;
  readonly patchDocumentMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
  readonly trashRestoreDocument: ReturnType<typeof useLocalFirstTrashRestoreDocument>;
  readonly documentId: DocumentId;
  readonly documentUrl: string;
  readonly title: string;
  readonly pinned: boolean;
  readonly currentSpaceId?: Space["id"] | undefined;
  readonly spaces: readonly Space[];
  readonly invalidate: () => Promise<void>;
  readonly copyText: (text: string) => Promise<void>;
}

function buildCopyText(t: CommandTranslateFn) {
  return async (text: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text);
      inkadeNotifier.success(t("common.copied"));
    } catch (err) {
      inkadeNotifier.error(t("common.errorTitle"), err);
    }
  };
}

function buildDocumentPaletteHandlers(ctx: DocumentPaletteContext): DocumentCommandActionHandlers {
  const {
    client,
    syncCtx,
    queryClient,
    hasSyncEngine,
    patchDocumentMeta,
    trashRestoreDocument,
    documentId,
    documentUrl,
    title,
    pinned,
    currentSpaceId,
    spaces,
    invalidate,
    copyText,
    t,
  } = ctx;
  return {
    title,
    pinned,
    currentSpaceId,
    spaces,
    groupLabel: t("cmdk.docGroup"),
    onMoveToSpace: (spaceId) => {
      const spaceName = spaces.find((space) => space.id === spaceId)?.name;
      void (async () => {
        try {
          await patchDocumentMeta.mutateAsync({ documentId, spaceId });
          if (!hasSyncEngine) await invalidate();
          inkadeNotifier.success(t("cmdk.moveDocSuccess"), spaceName);
        } catch (err) {
          inkadeNotifier.error(t("cmdk.moveDocFailed"), err);
        }
      })();
    },
    onTogglePin: () => {
      void (async () => {
        try {
          await patchDocumentMeta.mutateAsync({ documentId, pinned: !pinned });
          if (!hasSyncEngine) await invalidate();
          inkadeNotifier.success(pinned ? t("document.unpin") : t("document.pin"), title);
        } catch (err) {
          inkadeNotifier.error(t("document.pinFailed"), err);
        }
      })();
    },
    onCopyLink: () => void copyText(documentUrl),
    onCopyMarkdown: () => {
      void (async () => {
        try {
          const full = await readDocumentReplicaFirst({
            client,
            documentId,
            syncCtx,
            queryClient,
          });
          await copyText(full.contentMarkdown);
        } catch (err) {
          inkadeNotifier.error(t("common.errorTitle"), err);
        }
      })();
    },
    onShare: () => {
      void (async () => {
        try {
          const existing = await client.shareLinks.list(documentId);
          const link = existing[0] ?? (await client.shareLinks.create({ documentId }));
          await copyText(buildPublicShareUrl(resolveWebAppBaseUrl(), link.token));
        } catch (err) {
          inkadeNotifier.error(t("common.errorTitle"), err);
        }
      })();
    },
    onExportMarkdown: () => {
      void (async () => {
        try {
          const full = await readDocumentReplicaFirst({
            client,
            documentId,
            syncCtx,
            queryClient,
          });
          saveBlob(new Blob([full.contentMarkdown], { type: "text/markdown;charset=utf-8" }), `${full.title || title}.md`);
        } catch (err) {
          inkadeNotifier.error(t("common.errorTitle"), err);
        }
      })();
    },
    onTrash: () => {
      void (async () => {
        try {
          await trashRestoreDocument.mutateAsync({ documentId, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash });
          if (!hasSyncEngine) await invalidate();
          inkadeNotifier.withUndo({
            title: t("cmdk.trashTitle"),
            description: t("cmdk.trashDesc", { title }),
            onUndo: async () => {
              await trashRestoreDocument.mutateAsync({ documentId, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore });
              if (!hasSyncEngine) await invalidate();
            },
          });
        } catch (err) {
          inkadeNotifier.error(t("cmdk.trashFailed"), err);
        }
      })();
    },
  };
}

function buildDocumentPaletteActions(params: {
  readonly t: CommandTranslateFn;
  readonly client: InkadeClient;
  readonly syncCtx: SyncReplicaQueryContext | null;
  readonly hasSyncEngine: boolean;
  readonly patchDocumentMeta: ReturnType<typeof useLocalFirstPatchDocumentMeta>;
  readonly trashRestoreDocument: ReturnType<typeof useLocalFirstTrashRestoreDocument>;
  readonly queryClient: QueryClient;
  readonly docById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly activeSpaces: readonly Space[];
  readonly activeEntry: ActiveDocumentCommandEntry | null;
}): CommandPaletteAction[] {
  const { activeEntry } = params;
  if (!activeEntry) return [];
  const documentId = activeEntry.documentId;
  const doc = params.docById.get(documentId);
  const title = (doc?.title || activeEntry.capabilities.title).trim() || params.t("common.untitled");
  const kind = doc?.kind ?? activeEntry.capabilities.kind;
  const groupLabel = params.t("cmdk.docGroup");
  const documentUrl = buildAbsoluteAppUrl(`/docs/${encodeURIComponent(documentId)}`);
  const invalidate = async (): Promise<void> => {
    await Promise.all(inkadeInvalidations.documentChanged(params.queryClient, { documentId, kind }));
  };
  const baseActions = buildDocumentCommandActions(params.t, buildDocumentPaletteHandlers({
    t: params.t,
    client: params.client,
    syncCtx: params.syncCtx,
    queryClient: params.queryClient,
    hasSyncEngine: params.hasSyncEngine,
    patchDocumentMeta: params.patchDocumentMeta,
    trashRestoreDocument: params.trashRestoreDocument,
    documentId,
    documentUrl,
    title,
    pinned: doc ? Boolean(doc.pinned) : activeEntry.capabilities.pinned,
    currentSpaceId: doc?.spaceId ?? activeEntry.capabilities.spaceId,
    spaces: params.activeSpaces,
    invalidate,
    copyText: buildCopyText(params.t),
  }));
  const extraActions = buildActiveDocumentExtraActions(params.t, activeEntry, title, groupLabel);
  return [...baseActions, ...extraActions];
}

/** Active-document verbs for the command palette across both full-page and SidePeek surfaces. */
export function useDocumentPaletteActions(params: {
  readonly t: CommandTranslateFn;
  readonly docById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly activeSpaces: readonly Space[];
}): CommandPaletteAction[] {
  const client = useInkadeClient();
  const syncCtx = useOptionalSyncEngine();
  const hasSyncEngine = Boolean(syncCtx?.engine);
  const patchDocumentMeta = useLocalFirstPatchDocumentMeta();
  const trashRestoreDocument = useLocalFirstTrashRestoreDocument();
  const queryClient = useQueryClient();
  const activeEntry = useActiveDocumentCommandEntry();
  const { t, docById, activeSpaces } = params;
  return useMemo(
    () =>
      buildDocumentPaletteActions({
        t,
        client,
        syncCtx,
        hasSyncEngine,
        patchDocumentMeta,
        trashRestoreDocument,
        queryClient,
        docById,
        activeSpaces,
        activeEntry,
      }),
    [activeEntry, activeSpaces, client, docById, hasSyncEngine, patchDocumentMeta, queryClient, syncCtx, t, trashRestoreDocument],
  );
}
