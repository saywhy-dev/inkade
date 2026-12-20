import type { DocumentRecord, Space, SpaceId, TemplateId } from "@inkade/core";
import type { ArticleEditorHandle, ProseMirrorOutlineEditorHandle } from "@inkade/editor";
import type { useInkadeTranslation } from "@inkade/i18n";
import { type InkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { resolveDefaultWritableSpaceId } from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import type { LocalDraftState } from "./document-draft-persistence.ts";
import { importDocumentFileByType } from "./document-file-import.ts";
import { DOCUMENT_KINDS } from "@inkade/core";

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
  const autoFocusedDraftKeyRef = useRef<string | null>(null);

  const resolveWritableSpaceId = useCallback(
    (): SpaceId => resolveDefaultWritableSpaceId(spacesRef.current, principalSpaceIds, localDraftRef.current.spaceId),
    [localDraftRef, principalSpaceIds, spacesRef],
  );

  const runGuardedStarterTask = useCallback(
    async (errorMessage: string, task: (spaceId: SpaceId) => Promise<void>): Promise<void> => {
      if (isReadOnly || starterBusy || materializePromiseRef.current) return;
      setStarterBusy(true);
      try {
        await task(resolveWritableSpaceId());
      } catch (err) {
        inkadeNotifier.error(errorMessage, err);
      } finally {
        setStarterBusy(false);
      }
    },
    [isReadOnly, materializePromiseRef, resolveWritableSpaceId, starterBusy],
  );

  const handleStarterSelectOutline = useCallback(() => {
    setLocalDraft((prev) => ({ ...prev, kind: "outline" }));
    window.requestAnimationFrame(() => outlineEditorRef.current?.focusStart());
  }, [outlineEditorRef, setLocalDraft]);

  const handleStarterApplyTemplate = useCallback(
    (templateId: TemplateId) =>
      runGuardedStarterTask(t("document.createDocFailed"), async (spaceId) => {
        const res = await client.templates.apply(templateId, { spaceId });
        if (res.nodes) queryClient.setQueryData(inkadeQueryKeys.outlineNodes(res.document.id), res.nodes);
        finalizeCreatedDocument(res.document, res.document.contentMarkdown);
      }),
    [client.templates, finalizeCreatedDocument, queryClient, runGuardedStarterTask, t],
  );

  useEffect(() => {
    if (!isDraftRoute || !seedTemplateId || isReadOnly || materializedDocRef.current) return;
    const seedKey = `${activeDraftKey}:${seedTemplateId}`;
    if (appliedSeedTemplateKeyRef.current === seedKey) return;
    appliedSeedTemplateKeyRef.current = seedKey;
    void handleStarterApplyTemplate(seedTemplateId);
  }, [activeDraftKey, handleStarterApplyTemplate, isDraftRoute, isReadOnly, materializedDocRef, seedTemplateId]);

  useEffect(() => {
    if (!isDraftRoute || isReadOnly || seedTemplateId || materializedDocRef.current) return;
    if (localDraftRef.current.kind !== DOCUMENT_KINDS.byKey.Article || localDraftRef.current.hasUserInput) return;
    if (autoFocusedDraftKeyRef.current === activeDraftKey) return;
    autoFocusedDraftKeyRef.current = activeDraftKey;
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const frameId = window.requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body && active !== document.documentElement) return;
      editorRef.current?.focusStart();
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [activeDraftKey, editorRef, isDraftRoute, isReadOnly, localDraftRef, materializedDocRef, seedTemplateId]);

  const handleStarterClipUrl = useCallback(
    (rawUrl: string) => {
      const trimmed = rawUrl.trim();
      if (!trimmed) return Promise.resolve();
      return runGuardedStarterTask(t("document.createDocFailed"), async (spaceId) => {
        const res = await client.clips.ingestUrl({ url: trimmed, spaceId });
        finalizeCreatedDocument(res.document, res.document.contentMarkdown);
      });
    },
    [client.clips, finalizeCreatedDocument, runGuardedStarterTask, t],
  );

  const handleStarterImportFile = useCallback(
    (file: File) =>
      runGuardedStarterTask(t("document.starterImportFailed"), async (spaceId) => {
        const imported = await importDocumentFileByType({ client, file, spaceId, t });
        if (imported) finalizeCreatedDocument(imported.document, imported.liveMarkdown);
      }),
    [client, finalizeCreatedDocument, runGuardedStarterTask, t],
  );

  return {
    starterBusy,
    handleStarterSelectOutline,
    handleStarterApplyTemplate,
    handleStarterClipUrl,
    handleStarterImportFile,
  };
}
