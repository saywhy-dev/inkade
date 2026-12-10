import { asSpaceId, type DocumentId, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { useLocalFirstCreateDocument } from "@inkade/sdk/react";
import type React from "react";
import { useCallback } from "react";
import { inferCaptureTitle, parseCaptureTags } from "../../features/capture/quick-capture-core.ts";
import { clearQuickCaptureDraft } from "../../features/capture/quick-capture-storage.ts";
import type { useAppNavigation } from "../../features/shell/navigation.ts";
import {
  resolveNewDocWorkspaceScope,
  writeStoredNewDocDraft,
} from "../../features/shell/new-doc-draft.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getInkadeClient } from "../../lib/api.ts";
import type { QuickCaptureCreateIntent, QuickCaptureFormValues } from "./quick-capture-types.ts";
import type { useQuickCaptureFormState } from "./use-quick-capture-form-state.ts";

type FormApi = Pick<ReturnType<typeof useQuickCaptureFormState>, "getValues">;

export interface UseQuickCaptureDocumentCreateParams {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly getValues: FormApi["getValues"];
  readonly readLiveMarkdown: () => string;
  readonly defaultInboxSpaceId: SpaceId;
  readonly defaultWritableSpaceId: SpaceId;
  readonly localFirstCreateDoc: ReturnType<typeof useLocalFirstCreateDocument>;
  readonly navigation: ReturnType<typeof useAppNavigation>;
  readonly onClose: () => void;
  readonly openDispatchAdeDialog: (target: {
    readonly documentId: DocumentId;
    readonly documentTitle: string;
    readonly excerpt: string;
  }) => void;
  readonly expandInFlightRef: React.MutableRefObject<boolean>;
}

/**
 * Document-mode commit paths: local-first creation for create & open / dispatch, plus the
 * "expand to full-page draft" handoff that must survive the drawer closing.
 */
export function useQuickCaptureDocumentCreate({
  t,
  getValues,
  readLiveMarkdown,
  defaultInboxSpaceId,
  defaultWritableSpaceId,
  localFirstCreateDoc,
  navigation,
  onClose,
  openDispatchAdeDialog,
  expandInFlightRef,
}: UseQuickCaptureDocumentCreateParams) {
  const createDocumentInline = useCallback(async (
    intent: QuickCaptureCreateIntent,
    values: QuickCaptureFormValues,
    liveMarkdown: string,
  ): Promise<void> => {
    const title = values.title.trim() || inferCaptureTitle(liveMarkdown, undefined, t("dialogs.defaultCaptureTitle"), 120);
    const targetSpaceId = values.mode === "inbox"
      ? defaultInboxSpaceId
      : values.spaceId.trim() ? asSpaceId(values.spaceId.trim()) : defaultWritableSpaceId;
    const body = liveMarkdown.trim();
    if (!body && !title) return;
    try {
      const created = await localFirstCreateDoc.mutateAsync({
        spaceId: targetSpaceId,
        kind: values.mode === "inbox" ? "clip" : values.docKind,
        title,
        contentMarkdown: body,
        tags: parseCaptureTags(values.tagsText, body),
        ...(values.mode === "inbox" && values.sourceUrl.trim() ? { sourceUrl: values.sourceUrl.trim() } : {}),
      });
      clearQuickCaptureDraft();
      inkadeNotifier.success(t("dialogs.savedToInbox"), created.document.title);
      onClose();
      navigation.openDocument(created.document.id);
      if (intent === "dispatch") {
        openDispatchAdeDialog({
          documentId: created.document.id,
          documentTitle: created.document.title || title,
          excerpt: body.slice(0, 240),
        });
      }
    } catch (err) {
      inkadeNotifier.error(t("dialogs.quickCaptureFailed"), err);
    }
  }, [defaultInboxSpaceId, defaultWritableSpaceId, localFirstCreateDoc, navigation, onClose, openDispatchAdeDialog, t]);

  const handleExpandToFullDraft = useCallback(() => {
    const values = getValues();
    const liveMarkdown = readLiveMarkdown();
    let targetSpaceId = defaultWritableSpaceId;
    if ((values.mode === "note" || values.mode === "task") && values.spaceId.trim()) targetSpaceId = asSpaceId(values.spaceId.trim());
    else if (values.mode === "inbox") targetSpaceId = defaultInboxSpaceId;
    const urlNote = values.sourceUrl.trim() ? `\n\n${values.sourceUrl.trim()}` : "";
    const titleLine = values.title.trim() ? `# ${values.title.trim()}\n\n` : "";
    const draftKey = `qc_${Date.now().toString(36)}`;
    const scope = resolveNewDocWorkspaceScope(getInkadeClient().getConnectionConfig().baseUrl);
    writeStoredNewDocDraft(scope, {
      draftKey,
      kind: values.docKind,
      spaceId: targetSpaceId,
      title: values.title.trim(),
      contentMarkdown: `${titleLine}${liveMarkdown.trim()}${urlNote}`.trim(),
      tags: parseCaptureTags(values.tagsText, liveMarkdown),
      properties: null,
      updatedAt: new Date().toISOString(),
    });
    clearQuickCaptureDraft();
    expandInFlightRef.current = true;
    onClose();
    navigation.openNewDocument?.({ draftKey, spaceId: targetSpaceId, kind: values.docKind });
  }, [defaultInboxSpaceId, defaultWritableSpaceId, expandInFlightRef, getValues, navigation, onClose, readLiveMarkdown]);

  return { createDocumentInline, handleExpandToFullDraft };
}
