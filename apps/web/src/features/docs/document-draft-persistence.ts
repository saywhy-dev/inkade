import type { EditableDocumentKind } from "@inkade/core";
import {
  DOCUMENT_KINDS,
  resolveDocumentDisplayTitle,
  stripLeadingDuplicateTitle,
  type CreateDocumentInput,
  type DocumentId,
  type DocumentRecord,
  type Space,
  type SpaceId,
  type WorkspaceId,
  type DocumentAutosaveStatus,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, isLikelyNetworkError, isRetryableOfflineStatus, type InkadeClient } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";
import {
  buildCreateDocumentInputFromDraft,
  clearStoredNewDocDraft,
  createLocalDraftDocumentRecord,
  hasNonEmptyNewDocDraftContent,
  readStoredNewDocDraft,
  resolveDefaultWritableSpaceId,
  writeStoredNewDocDraft,
} from "../shell/new-doc-draft.ts";
import { enqueueOfflineCreateDocumentDraft } from "../shell/new-doc-offline-queue.ts";
import {
  clearNewDocDraftCreateStarted,
  createDocumentIdempotencyKey,
  hasNewDocDraftCreateStarted,
  markNewDocDraftCreateStarted,
} from "../shell/new-doc-draft-session.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useWorkspaceTabsStore } from "../shell/workspace-tabs-store.ts";

export interface LocalDraftState {
  readonly key: string;
  readonly kind: EditableDocumentKind;
  readonly spaceId: SpaceId;
  readonly spaceExplicit: boolean;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly tags: readonly string[];
  readonly properties: Record<string, unknown> | null;
  readonly hasUserInput: boolean;
  readonly restoredFromStorage: boolean;
}

export function buildInitialDraftState(params: {
  readonly key: string;
  readonly workspaceScope: string;
  readonly spaces: readonly Space[];
  readonly principalSpaceIds?: readonly string[] | null;
  readonly seedSpaceId?: SpaceId | undefined;
  readonly seedKind?: EditableDocumentKind | undefined;
}): LocalDraftState {
  const stored = readStoredNewDocDraft(params.workspaceScope, params.key);
  const draftWasConsumed = stored !== null && hasNewDocDraftCreateStarted(params.workspaceScope, params.key);
  if (draftWasConsumed) {
    // The create already reached the server (possibly with a lost response). Never resurrect a
    // consumed draft into a fresh /docs/new session: that mixes two documents' content.
    clearStoredNewDocDraft(params.workspaceScope, params.key);
    clearNewDocDraftCreateStarted(params.workspaceScope, params.key);
  }
  if (stored && !draftWasConsumed) {
    const hasContent = hasNonEmptyNewDocDraftContent(stored);
    return {
      key: params.key,
      kind: params.seedKind ?? stored.kind,
      spaceId: resolveDefaultWritableSpaceId(params.spaces, params.principalSpaceIds, params.seedSpaceId ?? stored.spaceId),
      spaceExplicit: true,
      title: stored.title,
      contentMarkdown: stored.contentMarkdown,
      tags: stored.tags,
      properties: stored.properties,
      hasUserInput: hasContent,
      restoredFromStorage: hasContent,
    };
  }
  return {
    key: params.key,
    kind: params.seedKind ?? "article",
    spaceId: resolveDefaultWritableSpaceId(params.spaces, params.principalSpaceIds, params.seedSpaceId),
    spaceExplicit: Boolean(params.seedSpaceId),
    title: "",
    contentMarkdown: "",
    tags: [],
    properties: null,
    hasUserInput: false,
    restoredFromStorage: false,
  };
}

export function useDocumentLocalDraftState(params: {
  readonly documentIdProp?: DocumentId | undefined;
  readonly isDraftRoute: boolean;
  readonly activeDraftKey: string;
  readonly workspaceScope: string;
  readonly initialSpacesProp?: readonly Space[] | undefined;
  readonly principalSpaceIds: readonly string[] | null;
  readonly seedSpaceId?: SpaceId | undefined;
  readonly seedKind?: EditableDocumentKind | undefined;
}) {
  const { documentIdProp, isDraftRoute, activeDraftKey, workspaceScope, initialSpacesProp, principalSpaceIds, seedSpaceId, seedKind } = params;
  const [materializedDoc, setMaterializedDoc] = useState<DocumentRecord | null>(null);
  const [localDraft, setLocalDraft] = useState<LocalDraftState>(() =>
    buildInitialDraftState({ key: activeDraftKey, workspaceScope, spaces: initialSpacesProp ?? [], principalSpaceIds, seedSpaceId, seedKind }),
  );
  const effectiveDocumentId = documentIdProp ?? materializedDoc?.id;
  const syntheticDraftDoc = useMemo(() => {
    if (!isDraftRoute) return null;
    if (materializedDoc) return materializedDoc;
    return createLocalDraftDocumentRecord({
      draftKey: activeDraftKey, spaceId: localDraft.spaceId, kind: localDraft.kind,
      title: localDraft.title, contentMarkdown: localDraft.contentMarkdown, tags: localDraft.tags, properties: localDraft.properties,
    });
  }, [activeDraftKey, isDraftRoute, localDraft, materializedDoc]);

  return { materializedDoc, setMaterializedDoc, localDraft, setLocalDraft, effectiveDocumentId, syntheticDraftDoc };
}

export function persistDraftSnapshotToStorage(options: {
  readonly workspaceScope: string;
  readonly activeDraftKey: string;
  readonly draft: LocalDraftState;
  readonly kind: EditableDocumentKind;
  readonly title: string;
  readonly contentMarkdown: string;
}): void {
  writeStoredNewDocDraft(options.workspaceScope, {
    draftKey: options.activeDraftKey, kind: options.kind, spaceId: options.draft.spaceId,
    title: options.title, contentMarkdown: options.contentMarkdown,
    tags: options.draft.tags, properties: options.draft.properties, updatedAt: new Date().toISOString(),
  });
}

function readHttpStatus(error: unknown): number {
  return error !== null && typeof error === "object" && "status" in error && typeof error.status === "number"
    ? error.status
    : 0;
}

/**
 * Undo the `markNewDocDraftCreateStarted` consume marker when the create is known to have failed
 * without creating (or queueing) a document. Authoritative 4xx responses and synchronous
 * exceptions fall in this class; network uncertainty and retryable statuses must keep the marker
 * so a delayed/lost response can never resurrect a consumed draft into a different document.
 */
export function clearNewDocDraftCreateMarkerOnDefinitiveFailure(
  error: unknown,
  workspaceScope: string,
  activeDraftKey: string,
): boolean {
  const status = readHttpStatus(error);
  const definitive = status > 0 ? !isRetryableOfflineStatus(status) : !isLikelyNetworkError(error);
  if (!definitive) return false;
  clearNewDocDraftCreateStarted(workspaceScope, activeDraftKey);
  return true;
}

export function dispatchKeepaliveCreateDraft(options: {
  readonly client: InkadeClient;
  readonly workspaceScope: string;
  readonly activeDraftKey: string;
  readonly currentWorkspaceId: WorkspaceId | undefined;
  readonly draft: LocalDraftState;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly enqueueOnError?: boolean | undefined;
}): void {
  const input = buildCreateDocumentInputFromDraft({
    spaceId: options.draft.spaceId, kind: options.draft.kind, title: options.title,
    contentMarkdown: options.contentMarkdown, tags: options.draft.tags, properties: options.draft.properties,
  });
  markNewDocDraftCreateStarted(options.workspaceScope, options.activeDraftKey);
  void options.client.documents
    .create(input, {
      keepalive: true,
      idempotencyKey: createDocumentIdempotencyKey(options.activeDraftKey),
    })
    .then(() => { if (options.enqueueOnError) clearStoredNewDocDraft(options.workspaceScope, options.activeDraftKey); })
    .catch((err: unknown) => {
      if (!options.enqueueOnError) return;
      const status = readHttpStatus(err);
      const retryable =
        status > 0 ? isRetryableOfflineStatus(status) : isLikelyNetworkError(err);
      if (retryable) {
        void enqueueOfflineCreateDocumentDraft(
          options.workspaceScope,
          options.activeDraftKey,
          input,
          options.currentWorkspaceId,
        );
        return;
      }
      clearNewDocDraftCreateMarkerOnDefinitiveFailure(
        err,
        options.workspaceScope,
        options.activeDraftKey,
      );
    });
}

export async function createOrQueueMaterializedDraft(options: {
  readonly client: InkadeClient;
  readonly workspaceScope: string;
  readonly activeDraftKey: string;
  readonly currentWorkspaceId: WorkspaceId | undefined;
  readonly createInput: CreateDocumentInput;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly persistSnapshot: () => void;
  readonly onCreated: (created: DocumentRecord) => void;
}): Promise<DocumentRecord | null> {
  const { client, workspaceScope, activeDraftKey, currentWorkspaceId, createInput, t, persistSnapshot, onCreated } = options;
  const enqueueOffline = async (): Promise<null> => {
    persistSnapshot();
    await enqueueOfflineCreateDocumentDraft(workspaceScope, activeDraftKey, createInput, currentWorkspaceId);
    inkadeNotifier.success(t("document.starterOfflineCreateQueued"));
    return null;
  };
  if (isSyncOfflineNow(null)) return enqueueOffline();
  try {
    markNewDocDraftCreateStarted(workspaceScope, activeDraftKey);
    const created = await client.documents.create(createInput, {
      idempotencyKey: createDocumentIdempotencyKey(activeDraftKey),
    });
    onCreated(created);
    return created;
  } catch (err) {
    const status = err && typeof err === "object" && "status" in err && typeof err.status === "number" ? err.status : 0;
    if (status === 0 || isRetryableOfflineStatus(status)) return enqueueOffline();
    clearNewDocDraftCreateMarkerOnDefinitiveFailure(err, workspaceScope, activeDraftKey);
    inkadeNotifier.error(t("document.createDocFailed"), err);
    return null;
  }
}

export function promoteAndSyncCreatedDraft(options: {
  readonly created: DocumentRecord;
  readonly liveMd: string;
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly workspaceScope: string;
  readonly activeDraftKey: string;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly materializedDocRef: React.MutableRefObject<DocumentRecord | null>;
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly onSaveSuccessRef: React.MutableRefObject<((updated: DocumentRecord) => void) | null>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
  readonly skipRemoteUpdate?: boolean | undefined;
}): void {
  const { created, liveMd, client, queryClient, workspaceScope, activeDraftKey, t, materializedDocRef, latestDraftRef, onSaveSuccessRef, setIsDirty, setAutosaveStatus, skipRemoteUpdate = false } = options;
  const currentPath = typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : `/docs/new?draftKey=${activeDraftKey}`;
  useWorkspaceTabsStore.getState().promoteDraftTabToDoc(currentPath, {
    path: `/docs/${created.id}`, routeKind: "doc", docId: created.id, kind: created.kind,
    title: resolveDocumentDisplayTitle(created, t("tabs.untitled")),
  });
  const createdBody = stripLeadingDuplicateTitle(created.contentMarkdown, created.title);
  if (created.kind === DOCUMENT_KINDS.byKey.Article && liveMd !== createdBody) {
    if (skipRemoteUpdate) {
      clearStoredNewDocDraft(workspaceScope, activeDraftKey);
      setIsDirty(true);
      setAutosaveStatus("unsaved");
      return;
    }
    setIsDirty(true);
    setAutosaveStatus("saving");
    void client.documents.update(created.id, { contentMarkdown: liveMd, expectedVersion: created.version }).then((updated) => {
      materializedDocRef.current = updated;
      onSaveSuccessRef.current?.(updated);
      queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
      clearStoredNewDocDraft(workspaceScope, activeDraftKey);
      if (latestDraftRef.current === liveMd) { setIsDirty(false); setAutosaveStatus("saved"); }
    }).catch((error: unknown) => {
      // Never swallow the rejection: a 4xx here would otherwise leave the status stuck on
      // "saving" forever. Keep the draft (do not clear storage) and let autosave retry.
      setAutosaveStatus("unsaved");
      setIsDirty(true);
      inkadeNotifier.error(t("document.saveFailed"), error);
    });
    return;
  }
  clearStoredNewDocDraft(workspaceScope, activeDraftKey);
  if (created.kind === DOCUMENT_KINDS.byKey.Article) { setIsDirty(false); setAutosaveStatus("saved"); }
}
