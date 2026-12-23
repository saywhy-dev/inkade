import { invalidateQueryKeys } from "../../lib/query-invalidation.ts";
import type { EditableDocumentKind } from "@inkade/core";
import {
  DOCUMENT_KINDS,
  stripLeadingDuplicateTitle,
  type CreateDocumentInput,
  type DocumentId,
  type DocumentRecord,
  type OutlineBatchOperation,
  type Space,
  type SpaceId,
  type WorkspaceId,
  type DocumentAutosaveStatus,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type InkadeClient } from "@inkade/sdk";
import {
  isOfflineOrNetworkFailure,
  useLocalFirstCreateDocument,
  useOptionalSyncEngine,
} from "@inkade/client-runtime";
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
import {
  clearNewDocDraftCreateStarted,
  createDocumentIdempotencyKey,
  markNewDocDraftCreateStarted,
} from "../shell/new-doc-draft-session.ts";
import {
  deriveDeterministicDraftDocumentId,
  enqueueOfflineCreateDocumentDraft,
} from "../shell/new-doc-offline-queue.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { allowNextDraftMaterializationNavigation } from "../shell/workspace-shell-store.ts";
import {
  buildInitialDraftState,
  clearNewDocDraftCreateMarkerOnDefinitiveFailure,
  createOrQueueMaterializedDraft,
  dispatchKeepaliveCreateDraft,
  persistDraftSnapshotToStorage,
  promoteAndSyncCreatedDraft,
  type LocalDraftState,
} from "./document-draft-persistence.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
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
  readonly seedKind?: EditableDocumentKind | undefined;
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
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
}

export async function runDraftMaterialization(args: {
  readonly syncCtx: ReturnType<typeof useOptionalSyncEngine>;
  readonly localFirstCreateDoc: ReturnType<typeof useLocalFirstCreateDocument>;
  readonly client: InkadeClient;
  readonly workspaceScope: string;
  readonly activeDraftKey: string;
  readonly currentWorkspaceId: WorkspaceId | undefined;
  readonly createInput: CreateDocumentInput;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly persistSnapshot: () => void;
  readonly finalizeCreatedDocument: (created: DocumentRecord, liveMd?: string, skipRemote?: boolean) => void;
}): Promise<DocumentRecord | null> {
  const {
    syncCtx, localFirstCreateDoc, client, workspaceScope, activeDraftKey,
    currentWorkspaceId, createInput, t, persistSnapshot, finalizeCreatedDocument,
  } = args;

  const materializeLocally = async (): Promise<DocumentRecord | null> => {
    try {
      const result = await localFirstCreateDoc.mutateAsync({
        id: deriveDeterministicDraftDocumentId(activeDraftKey),
        spaceId: createInput.spaceId,
        kind: createInput.kind,
        title: createInput.title ?? "",
        ...(createInput.contentMarkdown !== undefined ? { contentMarkdown: createInput.contentMarkdown } : {}),
        ...(createInput.tags ? { tags: createInput.tags } : {}),
        ...(createInput.properties !== undefined ? { properties: createInput.properties } : {}),
        ...(createInput.pinned !== undefined ? { pinned: createInput.pinned } : {}),
      });
      finalizeCreatedDocument(result.document, undefined, true);
      return result.document;
    } catch (err) {
      // The local-first enqueue never left the device: no document exists and nothing was queued.
      clearNewDocDraftCreateStarted(workspaceScope, activeDraftKey);
      inkadeNotifier.error(t("document.createDocFailed"), err);
      return null;
    }
  };

  const hasSyncEngine = Boolean(syncCtx?.engine && syncCtx.replicaStore);
  if (isSyncOfflineNow(syncCtx?.engine) && hasSyncEngine) return materializeLocally();
  if (hasSyncEngine) {
    try {
      const created = await client.documents.create(createInput, {
        idempotencyKey: createDocumentIdempotencyKey(activeDraftKey),
      });
      finalizeCreatedDocument(created);
      return created;
    } catch (err) {
      if (isOfflineOrNetworkFailure(err, syncCtx?.engine ?? null)) return materializeLocally();
      clearNewDocDraftCreateMarkerOnDefinitiveFailure(err, workspaceScope, activeDraftKey);
      inkadeNotifier.error(t("document.createDocFailed"), err);
      return null;
    }
  }
  return createOrQueueMaterializedDraft({
    client,
    workspaceScope,
    activeDraftKey,
    currentWorkspaceId,
    createInput,
    t,
    persistSnapshot,
    onCreated: (created) => finalizeCreatedDocument(created),
  });
}

export function handleNewDocUnloadDraft(args: {
  readonly syncEngine: NonNullable<ReturnType<typeof useOptionalSyncEngine>>["engine"] | null;
  readonly client: InkadeClient;
  readonly workspaceScope: string;
  readonly activeDraftKey: string;
  readonly currentWorkspaceId: WorkspaceId | undefined;
  readonly draft: LocalDraftState;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly persistSnapshot: () => void;
}): "keepalive_sent" | "queued_offline" | "skipped_empty" {
  if (
    !hasNonEmptyNewDocDraftContent({
      title: args.title,
      contentMarkdown: args.contentMarkdown,
      tags: args.draft.tags,
      properties: args.draft.properties,
    })
  ) {
    return "skipped_empty";
  }
  args.persistSnapshot();
  if (!isSyncOfflineNow(args.syncEngine)) {
    dispatchKeepaliveCreateDraft({
      client: args.client,
      workspaceScope: args.workspaceScope,
      activeDraftKey: args.activeDraftKey,
      currentWorkspaceId: args.currentWorkspaceId,
      draft: args.draft,
      title: args.title,
      contentMarkdown: args.contentMarkdown,
      enqueueOnError: true,
    });
    return "keepalive_sent";
  }
  const input = buildCreateDocumentInputFromDraft({
    spaceId: args.draft.spaceId,
    kind: args.draft.kind,
    title: args.title,
    contentMarkdown: args.contentMarkdown,
    tags: args.draft.tags,
    properties: args.draft.properties,
  });
  void enqueueOfflineCreateDocumentDraft(
    args.workspaceScope,
    args.activeDraftKey,
    input,
    args.currentWorkspaceId,
  );
  return "queued_offline";
}

function useLocalDraftRouteAndUnloadEffects(args: {
  readonly options: UseDocumentLocalDraftLifecycleOptions;
  readonly syncEngine: NonNullable<ReturnType<typeof useOptionalSyncEngine>>["engine"] | null;
  readonly materializedDocRef: React.MutableRefObject<DocumentRecord | null>;
  readonly materializePromiseRef: React.MutableRefObject<Promise<DocumentRecord | null> | null>;
  readonly localDraftRef: React.MutableRefObject<LocalDraftState>;
  readonly draftTitleRef: React.MutableRefObject<string>;
  readonly outlineDraftMarkdownRef: React.MutableRefObject<string>;
  readonly keepaliveFiredRef: React.MutableRefObject<boolean>;
  readonly persistCurrentDraftSnapshot: (overrides?: { readonly title?: string | undefined; readonly contentMarkdown?: string | undefined; readonly kind?: EditableDocumentKind | undefined }) => void;
}): void {
  const { options, syncEngine, materializedDocRef, materializePromiseRef, localDraftRef, draftTitleRef, outlineDraftMarkdownRef, keepaliveFiredRef, persistCurrentDraftSnapshot } = args;
  const { t, client, isDraftRoute, isReadOnly, documentIdProp, activeDraftKey, workspaceScope, currentWorkspaceId, principalSpaceIds, seedSpaceId, seedKind, initialSpacesProp, materializedDoc, setMaterializedDoc, localDraft, setLocalDraft, spaces, editorRef, latestDraftRef, setDraftMarkdown } = options;
  const restoredToastKeyRef = useRef<string | null>(null);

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
  }, [activeDraftKey, draftTitleRef, initialSpacesProp, isDraftRoute, keepaliveFiredRef, localDraftRef, materializePromiseRef, materializedDocRef, outlineDraftMarkdownRef, principalSpaceIds, seedKind, seedSpaceId, setLocalDraft, setMaterializedDoc, workspaceScope]);

  useEffect(() => {
    if (!isDraftRoute || materializedDoc || spaces.length === 0 || localDraftRef.current.spaceExplicit) return;
    const resolved = resolveDefaultWritableSpaceId(spaces, principalSpaceIds, seedSpaceId);
    if (resolved !== localDraftRef.current.spaceId) {
      setLocalDraft((prev) => (prev.spaceExplicit ? prev : { ...prev, spaceId: resolved }));
    }
  }, [isDraftRoute, localDraftRef, materializedDoc, principalSpaceIds, seedSpaceId, setLocalDraft, spaces]);

  useEffect(() => {
    if (!isDraftRoute || !localDraft.restoredFromStorage || restoredToastKeyRef.current === activeDraftKey) return;
    restoredToastKeyRef.current = activeDraftKey;
    if (localDraft.contentMarkdown) {
      latestDraftRef.current = localDraft.contentMarkdown;
      setDraftMarkdown(localDraft.contentMarkdown);
    }
    inkadeNotifier.success(t("document.starterOfflineDraftRestored"));
  }, [activeDraftKey, isDraftRoute, latestDraftRef, localDraft.contentMarkdown, localDraft.restoredFromStorage, setDraftMarkdown, t]);

  useEffect(() => {
    if (!isDraftRoute || isReadOnly || typeof window === "undefined") return;
    const handleUnloadDraft = (): void => {
      if (documentIdProp || materializedDocRef.current || keepaliveFiredRef.current) return;
      const cur = localDraftRef.current;
      const liveTitle = draftTitleRef.current ?? cur.title;
      const liveBody = cur.kind === DOCUMENT_KINDS.byKey.Article ? (editorRef.current?.flushMarkdown() ?? latestDraftRef.current) : outlineDraftMarkdownRef.current;
      const outcome = handleNewDocUnloadDraft({
        syncEngine,
        client,
        workspaceScope,
        activeDraftKey,
        currentWorkspaceId,
        draft: cur,
        title: liveTitle,
        contentMarkdown: liveBody,
        persistSnapshot: () => persistCurrentDraftSnapshot({ title: liveTitle, contentMarkdown: liveBody }),
      });
      if (outcome === "keepalive_sent") keepaliveFiredRef.current = true;
    };
    window.addEventListener("beforeunload", handleUnloadDraft);
    window.addEventListener("pagehide", handleUnloadDraft);
    return () => {
      window.removeEventListener("beforeunload", handleUnloadDraft);
      window.removeEventListener("pagehide", handleUnloadDraft);
    };
  }, [activeDraftKey, client, currentWorkspaceId, documentIdProp, draftTitleRef, editorRef, isDraftRoute, isReadOnly, keepaliveFiredRef, latestDraftRef, localDraftRef, materializedDocRef, outlineDraftMarkdownRef, persistCurrentDraftSnapshot, syncEngine, workspaceScope]);
}

function useLocalDraftChangeHandlers(args: {
  readonly options: UseDocumentLocalDraftLifecycleOptions;
  readonly materializedDocRef: React.MutableRefObject<DocumentRecord | null>;
  readonly localDraftRef: React.MutableRefObject<LocalDraftState>;
  readonly docRef: React.MutableRefObject<DocumentRecord | null>;
  readonly draftTitleRef: React.MutableRefObject<string>;
  readonly outlineDraftMarkdownRef: React.MutableRefObject<string>;
  readonly keepaliveFiredRef: React.MutableRefObject<boolean>;
  readonly persistCurrentDraftSnapshot: (overrides?: { readonly title?: string | undefined; readonly contentMarkdown?: string | undefined; readonly kind?: EditableDocumentKind | undefined }) => void;
  readonly ensureMaterializedDoc: (overrides?: { readonly kind?: EditableDocumentKind | undefined; readonly title?: string | undefined; readonly contentMarkdown?: string | undefined }) => Promise<DocumentRecord | null>;
}) {
  const { options, materializedDocRef, localDraftRef, docRef, draftTitleRef, outlineDraftMarkdownRef, keepaliveFiredRef, persistCurrentDraftSnapshot, ensureMaterializedDoc } = args;
  const { client, isDraftRoute, documentIdProp, activeDraftKey, workspaceScope, currentWorkspaceId, setLocalDraft, latestDraftRef, setDraftMarkdown, setIsDirty } = options;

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
  }, [draftTitleRef, localDraftRef, persistCurrentDraftSnapshot, setLocalDraft]);

  const handleDraftTitleChange = useCallback((nextTitle: string) => {
    if (!isDraftRoute || materializedDocRef.current) return;
    draftTitleRef.current = nextTitle;
    setLocalDraft((prev) => ({ ...prev, title: nextTitle, hasUserInput: prev.hasUserInput || nextTitle.trim().length > 0 }));
    persistCurrentDraftSnapshot({ title: nextTitle });
  }, [draftTitleRef, isDraftRoute, materializedDocRef, persistCurrentDraftSnapshot, setLocalDraft]);

  const handleDraftMarkdownChange = useCallback((nextMarkdown: string) => {
    latestDraftRef.current = nextMarkdown;
    setDraftMarkdown(nextMarkdown);
    const serverDoc = materializedDocRef.current ?? (!isDraftRoute ? docRef.current : null);
    setIsDirty(serverDoc ? nextMarkdown !== stripLeadingDuplicateTitle(serverDoc.contentMarkdown, serverDoc.title) : false);
    if (isDraftRoute && !materializedDocRef.current) {
      const nonEmpty = nextMarkdown.trim().length > 0;
      setLocalDraft((prev) => (nonEmpty && prev.hasUserInput && prev.contentMarkdown === nextMarkdown ? prev : { ...prev, contentMarkdown: nextMarkdown, hasUserInput: prev.hasUserInput || nonEmpty }));
      persistCurrentDraftSnapshot({ contentMarkdown: nextMarkdown });
      if (nonEmpty) void ensureMaterializedDoc({ kind: "article", contentMarkdown: nextMarkdown });
    }
  }, [docRef, ensureMaterializedDoc, isDraftRoute, latestDraftRef, materializedDocRef, persistCurrentDraftSnapshot, setDraftMarkdown, setIsDirty, setLocalDraft]);

  const handleOutlineDraftSnapshot = useCallback((operations: readonly OutlineBatchOperation[]) => {
    const md = extractOutlineDraftMarkdownFromOps(operations);
    outlineDraftMarkdownRef.current = md;
    setLocalDraft((prev) => ({ ...prev, hasUserInput: true, kind: "outline" }));
    persistCurrentDraftSnapshot({ kind: "outline", contentMarkdown: md });
  }, [outlineDraftMarkdownRef, persistCurrentDraftSnapshot, setLocalDraft]);

  const handleKeepaliveCreateDraft = useCallback((title: string) => {
    if (documentIdProp || materializedDocRef.current || keepaliveFiredRef.current) return;
    const cur = localDraftRef.current;
    const liveBody = cur.kind === DOCUMENT_KINDS.byKey.Article ? latestDraftRef.current : outlineDraftMarkdownRef.current;
    if (!hasNonEmptyNewDocDraftContent({ title, contentMarkdown: liveBody, tags: cur.tags, properties: cur.properties })) return;
    keepaliveFiredRef.current = true;
    dispatchKeepaliveCreateDraft({ client, workspaceScope, activeDraftKey, currentWorkspaceId, draft: cur, title, contentMarkdown: liveBody });
  }, [activeDraftKey, client, currentWorkspaceId, documentIdProp, keepaliveFiredRef, latestDraftRef, localDraftRef, materializedDocRef, outlineDraftMarkdownRef, workspaceScope]);

  return {
    handleUpdateDraftMeta, handleDraftTitleChange, handleDraftMarkdownChange,
    handleOutlineDraftSnapshot, handleKeepaliveCreateDraft,
  };
}

export function useDocumentLocalDraftLifecycle(options: UseDocumentLocalDraftLifecycleOptions) {
  const {
    t, client, navigation, queryClient, isDraftRoute, isReadOnly, documentIdProp, activeDraftKey,
    workspaceScope, currentWorkspaceId, principalSpaceIds, setMaterializedDoc, localDraft,
    spaces, doc, onDraftMaterialized, editorRef, latestDraftRef, onSaveSuccessRef,
    setIsDirty, setAutosaveStatus,
  } = options;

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

  useLayoutEffect(() => {
    localDraftRef.current = localDraft;
    spacesRef.current = spaces;
    docRef.current = doc;
  }, [doc, localDraft, spaces]);

  const persistCurrentDraftSnapshot = useCallback(
    (overrides?: { readonly title?: string | undefined; readonly contentMarkdown?: string | undefined; readonly kind?: EditableDocumentKind | undefined }) => {
      if (!isDraftRoute || materializedDocRef.current) return;
      const cur = localDraftRef.current;
      const kind = overrides?.kind ?? cur.kind;
      persistDraftSnapshotToStorage({
        workspaceScope, activeDraftKey, draft: cur, kind,
        title: overrides?.title ?? draftTitleRef.current ?? cur.title,
        contentMarkdown: overrides?.contentMarkdown ?? (kind === DOCUMENT_KINDS.byKey.Outline ? outlineDraftMarkdownRef.current : latestDraftRef.current),
      });
    },
    [activeDraftKey, isDraftRoute, latestDraftRef, workspaceScope],
  );

  useLocalDraftRouteAndUnloadEffects({
    options, syncEngine: syncCtx?.engine ?? null, materializedDocRef, materializePromiseRef, localDraftRef,
    draftTitleRef, outlineDraftMarkdownRef, keepaliveFiredRef, persistCurrentDraftSnapshot,
  });

  const finalizeCreatedDocument = useCallback(
    (created: DocumentRecord, currentLiveMarkdown?: string, skipRemoteUpdate = false) => {
      materializedDocRef.current = created;
      setMaterializedDoc(created);
      queryClient.setQueryData(inkadeQueryKeys.document(created.id), created);
      void invalidateQueryKeys(queryClient, [
        inkadeQueryKeys.documentsPrefix(),
        inkadeQueryKeys.workspaceSummary(),
      ]);
      const liveMd = currentLiveMarkdown ?? (created.kind === DOCUMENT_KINDS.byKey.Article ? (editorRef.current?.flushMarkdown() ?? latestDraftRef.current) : "");
      promoteAndSyncCreatedDraft({
        created, liveMd, client, queryClient, workspaceScope, activeDraftKey, t,
        materializedDocRef, latestDraftRef, onSaveSuccessRef, setIsDirty, setAutosaveStatus, skipRemoteUpdate,
      });
      onDraftMaterialized?.(activeDraftKey, created);
      allowNextDraftMaterializationNavigation(created.id);
      navigation.openDocument(created.id, { replace: true });
    },
    [activeDraftKey, client, editorRef, latestDraftRef, navigation, onDraftMaterialized, onSaveSuccessRef, queryClient, setAutosaveStatus, setIsDirty, setMaterializedDoc, t, workspaceScope],
  );

  const ensureMaterializedDoc = useCallback(
    async (overrides?: { readonly kind?: EditableDocumentKind | undefined; readonly title?: string | undefined; readonly contentMarkdown?: string | undefined }): Promise<DocumentRecord | null> => {
      if (documentIdProp) return docRef.current;
      if (materializedDocRef.current) return materializedDocRef.current;
      if (materializePromiseRef.current) return materializePromiseRef.current;
      if (isReadOnly) return null;
      // Mark before dispatch: if the response is lost (slow network / refresh / keepalive), the
      // draft must be treated as consumed and never restored into the next new document.
      markNewDocDraftCreateStarted(workspaceScope, activeDraftKey);
      const cur = localDraftRef.current;
      const targetKind = overrides?.kind ?? cur.kind;
      const targetTitle = overrides?.title ?? draftTitleRef.current ?? cur.title;
      const targetMarkdown = overrides?.contentMarkdown ?? latestDraftRef.current;
      const rawInput = buildCreateDocumentInputFromDraft({
        spaceId: resolveDefaultWritableSpaceId(spacesRef.current, principalSpaceIds, cur.spaceId),
        kind: targetKind, title: targetTitle, contentMarkdown: targetMarkdown, tags: cur.tags, properties: cur.properties,
      });
      const persistedContent = targetKind === DOCUMENT_KINDS.byKey.Outline ? outlineDraftMarkdownRef.current : targetMarkdown;
      const createInput = targetKind === DOCUMENT_KINDS.byKey.Outline ? { ...rawInput, contentMarkdown: outlineDraftMarkdownRef.current } : rawInput;
      const runPromise = runDraftMaterialization({
        syncCtx, localFirstCreateDoc, client, workspaceScope, activeDraftKey, currentWorkspaceId, createInput, t,
        persistSnapshot: () => persistCurrentDraftSnapshot({ kind: targetKind, title: targetTitle, contentMarkdown: persistedContent }),
        finalizeCreatedDocument,
      });
      materializePromiseRef.current = runPromise.finally(() => { materializePromiseRef.current = null; });
      return materializePromiseRef.current;
    },
    [activeDraftKey, client, currentWorkspaceId, documentIdProp, finalizeCreatedDocument, isReadOnly, latestDraftRef, localFirstCreateDoc, persistCurrentDraftSnapshot, principalSpaceIds, syncCtx, t, workspaceScope],
  );

  const handlers = useLocalDraftChangeHandlers({
    options, materializedDocRef, localDraftRef, docRef, draftTitleRef,
    outlineDraftMarkdownRef, keepaliveFiredRef, persistCurrentDraftSnapshot, ensureMaterializedDoc,
  });

  return {
    materializedDocRef, materializePromiseRef, localDraftRef, spacesRef,
    ensureMaterializedDoc, finalizeCreatedDocument, ...handlers,
  };
}
