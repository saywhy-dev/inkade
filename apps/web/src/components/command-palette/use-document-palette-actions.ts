import { asDocumentId, type DocumentId, type DocumentSummary, type Space } from "@inkade/core";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { saveBlob } from "@inkade/ui";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getEffectiveServerBaseUrl } from "../../lib/api.ts";
import { buildPublicShareUrl } from "../../lib/public-urls.ts";
import type { CommandPaletteAction } from "./CommandPalette.tsx";
import {
  buildDocumentCommandActions,
  type DocumentCommandActionHandlers,
} from "./command-document-actions.tsx";
import type { CommandTranslateFn } from "./command-translate-types.ts";

type InkadeClient = ReturnType<typeof useInkadeClient>;

interface DocumentPaletteContext {
  readonly t: CommandTranslateFn;
  readonly client: InkadeClient;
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
  const { client, documentId, documentUrl, title, pinned, currentSpaceId, spaces, invalidate, copyText, t } = ctx;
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
          await client.documents.update(documentId, { spaceId });
          await invalidate();
          inkadeNotifier.success(t("cmdk.moveDocSuccess"), spaceName);
        } catch (err) {
          inkadeNotifier.error(t("cmdk.moveDocFailed"), err);
        }
      })();
    },
    onTogglePin: () => {
      void (async () => {
        try {
          await client.documents.update(documentId, { pinned: !pinned });
          await invalidate();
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
          const full = await client.documents.get(documentId);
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
          await copyText(buildPublicShareUrl(getEffectiveServerBaseUrl(), link.token));
        } catch (err) {
          inkadeNotifier.error(t("common.errorTitle"), err);
        }
      })();
    },
    onExportMarkdown: () => {
      void (async () => {
        try {
          const full = await client.documents.get(documentId);
          saveBlob(new Blob([full.contentMarkdown], { type: "text/markdown;charset=utf-8" }), `${full.title || title}.md`);
        } catch (err) {
          inkadeNotifier.error(t("common.errorTitle"), err);
        }
      })();
    },
    onTrash: () => {
      void (async () => {
        try {
          await client.documents.trash(documentId);
          await invalidate();
          inkadeNotifier.withUndo({
            title: t("cmdk.trashTitle"),
            description: t("cmdk.trashDesc", { title }),
            onUndo: async () => {
              await client.documents.restore(documentId);
              await invalidate();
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
  readonly queryClient: QueryClient;
  readonly docById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly activeSpaces: readonly Space[];
  readonly pathname: string;
}): CommandPaletteAction[] {
  const match = /^\/docs\/([^/?#]+)/.exec(params.pathname);
  if (!match?.[1]) return [];
  const documentId = asDocumentId(match[1]);
  const doc = params.docById.get(documentId);
  const title = doc?.title?.trim() || params.t("common.untitled");
  const kind = doc?.kind ?? "article";
  const baseUrl = getEffectiveServerBaseUrl();
  const documentUrl = baseUrl ? `${baseUrl.replace(/\/$/, "")}/docs/${documentId}` : `/docs/${documentId}`;
  const invalidate = async (): Promise<void> => {
    await Promise.all(inkadeInvalidations.documentChanged(params.queryClient, { documentId, kind }));
  };
  return buildDocumentCommandActions(params.t, buildDocumentPaletteHandlers({
    t: params.t,
    client: params.client,
    documentId,
    documentUrl,
    title,
    pinned: Boolean(doc?.pinned),
    currentSpaceId: doc?.spaceId,
    spaces: params.activeSpaces,
    invalidate,
    copyText: buildCopyText(params.t),
  }));
}

/** Page-scoped document verbs for the command palette, memoized per document route. */
export function useDocumentPaletteActions(params: {
  readonly t: CommandTranslateFn;
  readonly docById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly activeSpaces: readonly Space[];
  readonly pathname: string;
}): CommandPaletteAction[] {
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const { t, docById, activeSpaces, pathname } = params;
  return useMemo(
    () => buildDocumentPaletteActions({ t, client, queryClient, docById, activeSpaces, pathname }),
    [activeSpaces, client, docById, pathname, queryClient, t],
  );
}
