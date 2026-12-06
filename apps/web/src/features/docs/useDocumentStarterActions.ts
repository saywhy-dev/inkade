import type { DocumentRecord, Space, SpaceId, TemplateId } from "@inkade/core";
import type { ArticleEditorHandle, ProseMirrorOutlineEditorHandle } from "@inkade/editor";
import type { useInkadeTranslation } from "@inkade/i18n";
import { type InkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { resolveDefaultWritableSpaceId } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { importDocumentFileByType } from "./document-file-import.ts";
import type { LocalDraftState } from "./document-draft-persistence.ts";

export interface UseDocumentStarterActionsOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly isDraftRoute: boolean;
  readonly isReadOnly: boolean;
  readonly activeDraftKey: string;
  readonly seedTemplateId?: TemplateId | undefined;
  readonly principalSpaceIds: readonly string[] | null;
  readonly spacesRef: React.MutableRefObject<readonly Space[]>;
  readonly localDraftRef: React.MutableRefObject<LocalDraftState>;
  readonly materializedDocRef: React.MutableRefObject<DocumentRecord | null>;
  readonly materializePromiseRef: React.MutableRefObject<Promise<DocumentRecord | null> | null>;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly outlineEditorRef: React.RefObject<ProseMirrorOutlineEditorHandle | null>;
  readonly setLocalDraft: React.Dispatch<React.SetStateAction<LocalDraftState>>;
  readonly finalizeCreatedDocument: (created: DocumentRecord, currentLiveMarkdown?: string) => void;
}

export function useDocumentStarterActions({
  t,
  client,
  queryClient,
  isDraftRoute,
  isReadOnly,
  activeDraftKey,
  seedTemplateId,
  principalSpaceIds,
  spacesRef,
  localDraftRef,
  materializedDocRef,
  materializePromiseRef,
  editorRef,
  outlineEditorRef,
  setLocalDraft,
  finalizeCreatedDocument,
}: UseDocumentStarterActionsOptions) {
  const [starterBusy, setStarterBusy] = useState(false);
  const appliedSeedTemplateKeyRef = useRef<string | null>(null);

  const resolveWritableSpaceId = useCallback(
    (): SpaceId =>
      resolveDefaultWritableSpaceId(
        spacesRef.current,
        principalSpaceIds,
        localDraftRef.current.spaceId,
      ),
    [localDraftRef, principalSpaceIds, spacesRef],
  );

  const handleStarterSelectBlankArticle = useCallback(() => {
    setLocalDraft((prev) => ({ ...prev, kind: "article" }));
    window.requestAnimationFrame(() => editorRef.current?.focusStart());
  }, [editorRef, setLocalDraft]);

  const handleStarterSelectOutline = useCallback(() => {
    setLocalDraft((prev) => ({ ...prev, kind: "outline" }));
    window.requestAnimationFrame(() => outlineEditorRef.current?.focusStart());
  }, [outlineEditorRef, setLocalDraft]);

  const handleStarterApplyTemplate = useCallback(
    async (templateId: TemplateId) => {
      if (isReadOnly || starterBusy || materializePromiseRef.current) return;
      setStarterBusy(true);
      try {
        const res = await client.templates.apply(templateId, { spaceId: resolveWritableSpaceId() });
        if (res.nodes) {
          queryClient.setQueryData(inkadeQueryKeys.outlineNodes(res.document.id), res.nodes);
        }
        finalizeCreatedDocument(res.document, res.document.contentMarkdown);
      } catch (err) {
        inkadeNotifier.error(t("document.createDocFailed"), err);
      } finally {
        setStarterBusy(false);
      }
    },
    [
      client.templates,
      finalizeCreatedDocument,
      isReadOnly,
      materializePromiseRef,
      queryClient,
      resolveWritableSpaceId,
      starterBusy,
      t,
    ],
  );

  useEffect(() => {
    if (!isDraftRoute || !seedTemplateId || isReadOnly || materializedDocRef.current) return;
    const seedKey = `${activeDraftKey}:${seedTemplateId}`;
    if (appliedSeedTemplateKeyRef.current === seedKey) return;
    appliedSeedTemplateKeyRef.current = seedKey;
    void handleStarterApplyTemplate(seedTemplateId);
  }, [activeDraftKey, handleStarterApplyTemplate, isDraftRoute, isReadOnly, materializedDocRef, seedTemplateId]);

  const handleStarterClipUrl = useCallback(
    async (rawUrl: string) => {
      if (isReadOnly || starterBusy || materializePromiseRef.current) return;
      const trimmed = rawUrl.trim();
      if (!trimmed) return;
      setStarterBusy(true);
      try {
        const res = await client.clips.ingestUrl({ url: trimmed, spaceId: resolveWritableSpaceId() });
        finalizeCreatedDocument(res.document, res.document.contentMarkdown);
      } catch (err) {
        inkadeNotifier.error(t("document.createDocFailed"), err);
      } finally {
        setStarterBusy(false);
      }
    },
    [client.clips, finalizeCreatedDocument, isReadOnly, materializePromiseRef, resolveWritableSpaceId, starterBusy, t],
  );

  const handleStarterImportFile = useCallback(
    async (file: File) => {
      if (isReadOnly || starterBusy || materializePromiseRef.current) return;
      setStarterBusy(true);
      try {
        const imported = await importDocumentFileByType({
          client,
          file,
          spaceId: resolveWritableSpaceId(),
          t,
        });
        if (imported) {
          finalizeCreatedDocument(imported.document, imported.liveMarkdown);
        }
      } catch (err) {
        inkadeNotifier.error(t("document.starterImportFailed"), err);
      } finally {
        setStarterBusy(false);
      }
    },
    [client, finalizeCreatedDocument, isReadOnly, materializePromiseRef, resolveWritableSpaceId, starterBusy, t],
  );

  return {
    starterBusy,
    handleStarterSelectBlankArticle,
    handleStarterSelectOutline,
    handleStarterApplyTemplate,
    handleStarterClipUrl,
    handleStarterImportFile,
  };
}
