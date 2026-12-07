import {
  stripLeadingDuplicateTitle,
  type DocumentId,
  type DocumentRecord,
  type OutlineBatchOperation,
  type Space,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useLocalFirstCreateDocument,
  useOptionalSyncEngine,
} from "@inkade/sdk/react";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import {
  buildCreateDocumentInputFromDraft,
  extractOutlineDraftMarkdownFromOps,
  hasNonEmptyNewDocDraftContent,
  resolveDefaultWritableSpaceId,
} from "../shell/new-doc-draft.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { allowNextDraftMaterializationNavigation } from "../shell/workspace-shell-store.ts";
import {
  buildInitialDraftState,
  createOrQueueMaterializedDraft,
  dispatchKeepaliveCreateDraft,
  persistDraftSnapshotToStorage,
  promoteAndSyncCreatedDraft,
  type LocalDraftState,
} from "./document-draft-persistence.ts";
import type { DocumentDraftMetaPatch } from "./useDocumentMetaMutations.ts";

export interface UseDocumentLocalDraftLifecycleOptions {
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly client: InkadeClient;
  readonly navigation: AppNavigationAdapter;
  readonly queryClient: QueryClient;
  readonly isDraftRoute: boolean;
  readonly isReadOnly: boolean;
  readonly documentIdProp?: DocumentId | undefined;
  readonly activeDraftKey: string;
  readonly workspaceScope: string;
  readonly currentWorkspaceId: WorkspaceId | undefined;
  readonly principalSpaceIds: readonly string[] | null;
  readonly seedSpaceId?: SpaceId | undefined;
  readonly seedKind?: "article" | "outline" | undefined;
  readonly initialSpacesProp?: readonly Space[] | undefined;
  readonly materializedDoc: DocumentRecord | null;
  readonly setMaterializedDoc: React.Dispatch<React.SetStateAction<DocumentRecord | null>>;
  readonly localDraft: LocalDraftState;
  readonly setLocalDraft: React.Dispatch<React.SetStateAction<LocalDraftState>>;
  readonly spaces: readonly Space[];
  readonly doc: DocumentRecord | null;
  readonly onDraftMaterialized?: ((draftKey: string, doc: DocumentRecord) => void) | undefined;
  readonly editorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly onSaveSuccessRef: React.MutableRefObject<((updated: DocumentRecord) => void) | null>;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">>;
}

export function useDocumentLocalDraftLifecycle(options: UseDocumentLocalDraftLifecycleOptions) {
  const { t, client, navigation, queryClient, isDraftRoute, isReadOnly, documentIdProp, activeDraftKey, workspaceScope, currentWorkspaceId, principalSpaceIds, seedSpaceId, seedKind, initialSpacesProp, materializedDoc, setMaterializedDoc, localDraft, setLocalDraft, spaces, doc, onDraftMaterialized, editorRef, latestDraftRef, onSaveSuccessRef, setDraftMarkdown, setIsDirty, setAutosaveStatus } = options;

  const syncCtx = useOptionalSyncEngine();
  const localFirstCreateDoc = useLocalFirstCreateDocument();
  const materializedDocRef = useRef<DocumentRecord | null>(null);
  const materializePromiseRef = useRef<Promise<DocumentRecord | null> | null>(null);
  const localDraftRef = useRef(localDraft);
  const spacesRef = useRef(spaces);
  const docRef = useRef(doc);
  const draftTitleRef = useRef(localDraft.title);
  const outlineDraftMarkdownRef = useRef("");
  const keepaliveFiredRef = useRef(false);
  const restoredToastKeyRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    localDraftRef.current = localDraft;
    spacesRef.current = spaces;
    docRef.current = doc;
  });

  useEffect(() => {
    if (!isDraftRoute) {
      materializedDocRef.current = null;
      materializePromiseRef.current = null;
      keepaliveFiredRef.current = false;
      setMaterializedDoc(null);
      return;
    }
    if (localDraftRef.current.key === activeDraftKey) return;
    materializedDocRef.current = null;
    materializePromiseRef.current = null;
    keepaliveFiredRef.current = false;
    outlineDraftMarkdownRef.current = "";
    setMaterializedDoc(null);
    const nextDraft = buildInitialDraftState({ key: activeDraftKey, workspaceScope, spaces: initialSpacesProp ?? [], principalSpaceIds, seedSpaceId, seedKind });
    draftTitleRef.current = nextDraft.title;
    setLocalDraft(nextDraft);
  }, [activeDraftKey, initialSpacesProp, isDraftRoute, principalSpaceIds, seedKind, seedSpaceId, setLocalDraft, setMaterializedDoc, workspaceScope]);

  useEffect(() => {
    if (!isDraftRoute || materializedDoc || spaces.length === 0 || localDraftRef.current.spaceExplicit) return;
    const resolved = resolveDefaultWritableSpaceId(spaces, principalSpaceIds, seedSpaceId);
    if (resolved !== localDraftRef.current.spaceId) {
      setLocalDraft((prev) => (prev.spaceExplicit ? prev : { ...prev, spaceId: resolved }));
    }
  }, [isDraftRoute, materializedDoc, principalSpaceIds, seedSpaceId, setLocalDraft, spaces]);

  useEffect(() => {
    if (!isDraftRoute || !localDraft.restoredFromStorage || restoredToastKeyRef.current === activeDraftKey) return;
    restoredToastKeyRef.current = activeDraftKey;
    if (localDraft.contentMarkdown) {
      latestDraftRef.current = localDraft.contentMarkdown;
      setDraftMarkdown(localDraft.contentMarkdown);
    }
    inkadeNotifier.success(t("document.starterOfflineDraftRestored"));
  }, [activeDraftKey, isDraftRoute, latestDraftRef, localDraft.contentMarkdown, localDraft.restoredFromStorage, setDraftMarkdown, t]);

  const persistCurrentDraftSnapshot = useCallback(
    (overrides?: { readonly title?: string | undefined; readonly contentMarkdown?: string | undefined; readonly kind?: "article" | "outline" | undefined }) => {
      if (!isDraftRoute || materializedDocRef.current) return;
      const cur = localDraftRef.current;
      const kind = overrides?.kind ?? cur.kind;
      persistDraftSnapshotToStorage({
        workspaceScope, activeDraftKey, draft: cur, kind,
        title: overrides?.title ?? draftTitleRef.current ?? cur.title,
        contentMarkdown: overrides?.contentMarkdown ?? (kind === "outline" ? outlineDraftMarkdownRef.current : latestDraftRef.current),
      });
    },
    [activeDraftKey, isDraftRoute, latestDraftRef, workspaceScope],
  );

  const finalizeCreatedDocument = useCallback(
    (created: DocumentRecord, currentLiveMarkdown?: string, skipRemoteUpdate = false) => {
      materializedDocRef.current = created;
      setMaterializedDoc(created);
      queryClient.setQueryData(inkadeQueryKeys.document(created.id), created);
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.documentsPrefix() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      const liveMd = currentLiveMarkdown ?? (created.kind === "article" ? (editorRef.current?.flushMarkdown() ?? latestDraftRef.current) : "");
      promoteAndSyncCreatedDraft({
        created, liveMd, client, queryClient, workspaceScope, activeDraftKey, t,
        materializedDocRef, latestDraftRef, onSaveSuccessRef, setIsDirty, setAutosaveStatus,
        skipRemoteUpdate,
      });
      onDraftMaterialized?.(activeDraftKey, created);
      allowNextDraftMaterializationNavigation(created.id);
      navigation.openDocument(created.id, { replace: true });
    },
    [activeDraftKey, client, editorRef, latestDraftRef, navigation, onDraftMaterialized, onSaveSuccessRef, queryClient, setAutosaveStatus, setIsDirty, setMaterializedDoc, t, workspaceScope],
  );

  const ensureMaterializedDoc = useCallback(
    async (overrides?: { readonly kind?: "article" | "outline" | undefined; readonly title?: string | undefined; readonly contentMarkdown?: string | undefined }): Promise<DocumentRecord | null> => {
      if (documentIdProp) return docRef.current;
      if (materializedDocRef.current) return materializedDocRef.current;
      if (materializePromiseRef.current) return materializePromiseRef.current;
      if (isReadOnly) return null;
      const cur = localDraftRef.current;
      const targetKind = overrides?.kind ?? cur.kind;
      const targetTitle = overrides?.title ?? draftTitleRef.current ?? cur.title;
      const targetMarkdown = overrides?.contentMarkdown ?? latestDraftRef.current;
      const rawInput = buildCreateDocumentInputFromDraft({
        spaceId: resolveDefaultWritableSpaceId(spacesRef.current, principalSpaceIds, cur.spaceId),
        kind: targetKind, title: targetTitle, contentMarkdown: targetMarkdown, tags: cur.tags, properties: cur.properties,
      });
      const persistedContent = targetKind === "outline" ? outlineDraftMarkdownRef.current : targetMarkdown;
      const createInput = targetKind === "outline" ? { ...rawInput, contentMarkdown: outlineDraftMarkdownRef.current } : rawInput;
      const materializeLocally = async (): Promise<DocumentRecord | null> => {
        try {
          const result = await localFirstCreateDoc.mutateAsync({
            spaceId: createInput.spaceId,
            kind: createInput.kind,
            title: createInput.title ?? "",
            ...(createInput.contentMarkdown !== undefined
              ? { contentMarkdown: createInput.contentMarkdown }
              : {}),
            ...(createInput.tags ? { tags: createInput.tags } : {}),
            ...(createInput.properties !== undefined ? { properties: createInput.properties } : {}),
            ...(createInput.pinned !== undefined ? { pinned: createInput.pinned } : {}),
          });
          finalizeCreatedDocument(result.document, undefined, true);
          return result.document;
        } catch (err) {
          inkadeNotifier.error(t("document.createDocFailed"), err);
          return null;
        }
      };

      const runPromise = (async (): Promise<DocumentRecord | null> => {
        // When offline or on Lie-Fi network failure with SyncEngine mounted, materialize
        // deterministically into LocalReplicaStore + SyncEngine outbox so `/docs/new` immediately
        // promotes to `/docs/<id>` and survives flapping without stalling on a blank draft page.
        const hasSyncEngine = Boolean(syncCtx?.engine && syncCtx.replicaStore);
        const isOffline =
          syncCtx?.engine?.getState().online === false ||
          (typeof navigator !== "undefined" && navigator.onLine === false);
        if (isOffline && hasSyncEngine) {
          return materializeLocally();
        }
        if (hasSyncEngine) {
          try {
            const created = await client.documents.create(createInput);
            finalizeCreatedDocument(created);
            return created;
          } catch (err) {
            if (isOfflineOrNetworkFailure(err, syncCtx?.engine ?? null)) {
              return materializeLocally();
            }
            inkadeNotifier.error(t("document.createDocFailed"), err);
            return null;
          }
        }
        return createOrQueueMaterializedDraft({
          client, workspaceScope, activeDraftKey, currentWorkspaceId, createInput, t,
          persistSnapshot: () => persistCurrentDraftSnapshot({ kind: targetKind, title: targetTitle, contentMarkdown: persistedContent }),
          onCreated: (created) => finalizeCreatedDocument(created),
        });
      })();
      materializePromiseRef.current = runPromise.finally(() => { materializePromiseRef.current = null; });
      return materializePromiseRef.current;
    },
    [activeDraftKey, client, currentWorkspaceId, documentIdProp, finalizeCreatedDocument, isReadOnly, latestDraftRef, localFirstCreateDoc, persistCurrentDraftSnapshot, principalSpaceIds, syncCtx, t, workspaceScope],
  );

  useEffect(() => {
    if (!isDraftRoute || isReadOnly || typeof window === "undefined") return;
    const handleUnloadDraft = (): void => {
      if (documentIdProp || materializedDocRef.current || keepaliveFiredRef.current) return;
      const cur = localDraftRef.current;
      const liveTitle = draftTitleRef.current ?? cur.title;
      const liveBody = cur.kind === "article" ? (editorRef.current?.flushMarkdown() ?? latestDraftRef.current) : outlineDraftMarkdownRef.current;
      if (!hasNonEmptyNewDocDraftContent({ title: liveTitle, contentMarkdown: liveBody, tags: cur.tags, properties: cur.properties })) return;
      persistCurrentDraftSnapshot({ title: liveTitle, contentMarkdown: liveBody });
      if (typeof navigator === "undefined" || navigator.onLine !== false) {
        keepaliveFiredRef.current = true;
        dispatchKeepaliveCreateDraft({ client, workspaceScope, activeDraftKey, currentWorkspaceId, draft: cur, title: liveTitle, contentMarkdown: liveBody, enqueueOnError: true });
      }
    };
    window.addEventListener("beforeunload", handleUnloadDraft);
    window.addEventListener("pagehide", handleUnloadDraft);
    return () => { window.removeEventListener("beforeunload", handleUnloadDraft); window.removeEventListener("pagehide", handleUnloadDraft); };
  }, [activeDraftKey, client, currentWorkspaceId, documentIdProp, editorRef, isDraftRoute, isReadOnly, latestDraftRef, persistCurrentDraftSnapshot, workspaceScope]);

  const handleUpdateDraftMeta = useCallback((patch: DocumentDraftMetaPatch & { readonly title?: string | undefined }) => {
    if (patch.title !== undefined) draftTitleRef.current = patch.title;
    setLocalDraft((prev) => {
      const next: LocalDraftState = {
        ...prev, ...(patch.title !== undefined ? { title: patch.title } : {}), ...(patch.spaceId !== undefined ? { spaceId: patch.spaceId, spaceExplicit: true } : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}), ...(patch.properties !== undefined ? { properties: patch.properties } : {}),
        hasUserInput: prev.hasUserInput || Boolean(patch.title?.trim()) || Boolean(patch.tags?.length) || Boolean(patch.properties && Object.keys(patch.properties).length > 0),
      };
      localDraftRef.current = next;
      persistCurrentDraftSnapshot();
      return next;
    });
  }, [persistCurrentDraftSnapshot, setLocalDraft]);

  const handleDraftTitleChange = useCallback((nextTitle: string) => {
    if (!isDraftRoute || materializedDocRef.current) return;
    draftTitleRef.current = nextTitle;
    setLocalDraft((prev) => ({ ...prev, title: nextTitle, hasUserInput: prev.hasUserInput || nextTitle.trim().length > 0 }));
    persistCurrentDraftSnapshot({ title: nextTitle });
  }, [isDraftRoute, persistCurrentDraftSnapshot, setLocalDraft]);

  const handleDraftMarkdownChange = useCallback((nextMarkdown: string) => {
    latestDraftRef.current = nextMarkdown;
    setDraftMarkdown(nextMarkdown);
    const serverDoc = materializedDocRef.current ?? (!isDraftRoute ? docRef.current : null);
    setIsDirty(serverDoc ? nextMarkdown !== stripLeadingDuplicateTitle(serverDoc.contentMarkdown, serverDoc.title) : false);
    if (isDraftRoute && !materializedDocRef.current) {
      const nonEmpty = nextMarkdown.trim().length > 0;
      setLocalDraft((prev) => nonEmpty && prev.hasUserInput && prev.contentMarkdown === nextMarkdown ? prev : { ...prev, contentMarkdown: nextMarkdown, hasUserInput: prev.hasUserInput || nonEmpty });
      persistCurrentDraftSnapshot({ contentMarkdown: nextMarkdown });
      if (nonEmpty) void ensureMaterializedDoc({ kind: "article", contentMarkdown: nextMarkdown });
    }
  }, [ensureMaterializedDoc, isDraftRoute, latestDraftRef, persistCurrentDraftSnapshot, setDraftMarkdown, setIsDirty, setLocalDraft]);

  const handleOutlineDraftSnapshot = useCallback((operations: readonly OutlineBatchOperation[]) => {
    const md = extractOutlineDraftMarkdownFromOps(operations);
    outlineDraftMarkdownRef.current = md;
    setLocalDraft((prev) => ({ ...prev, hasUserInput: true, kind: "outline" }));
    persistCurrentDraftSnapshot({ kind: "outline", contentMarkdown: md });
  }, [persistCurrentDraftSnapshot, setLocalDraft]);

  const handleKeepaliveCreateDraft = useCallback((title: string) => {
    if (documentIdProp || materializedDocRef.current || keepaliveFiredRef.current) return;
    const cur = localDraftRef.current;
    const liveBody = cur.kind === "article" ? latestDraftRef.current : outlineDraftMarkdownRef.current;
    if (!hasNonEmptyNewDocDraftContent({ title, contentMarkdown: liveBody, tags: cur.tags, properties: cur.properties })) return;
    keepaliveFiredRef.current = true;
    dispatchKeepaliveCreateDraft({ client, workspaceScope, activeDraftKey, currentWorkspaceId, draft: cur, title, contentMarkdown: liveBody });
  }, [activeDraftKey, client, currentWorkspaceId, documentIdProp, latestDraftRef, workspaceScope]);

  return {
    materializedDocRef, materializePromiseRef, localDraftRef, spacesRef,
    ensureMaterializedDoc, finalizeCreatedDocument, handleUpdateDraftMeta, handleDraftTitleChange,
    handleDraftMarkdownChange, handleOutlineDraftSnapshot, handleKeepaliveCreateDraft,
  };
}
