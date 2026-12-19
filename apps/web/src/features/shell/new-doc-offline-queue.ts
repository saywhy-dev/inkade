import {
  asDocumentId,
  isPlainRecord,
  sha256Hex,
  type CreateDocumentInput,
  type DocumentId,
  type WorkspaceId,
} from "@inkade/core";
import type { SyncEngine } from "@inkade/sync-engine";
import {
  readBrowserCookieValue,
  readCachedSessionSnapshot,
  SESSION_HINT_COOKIE_NAME,
} from "../../lib/session-snapshot.ts";
import {
  readStorageJson,
  readStorageString,
  removeStorageKey,
  writeStorageJson,
} from "../../lib/storage.ts";
import {
  clearNewDocDraftCreateStarted,
  draftStorageKey,
} from "./new-doc-draft-session.ts";

export const OFFLINE_CREATE_QUEUE_PREFIX = "inkade:offline-create-queue:v1:";
const AUTH_TOKEN_STORAGE_KEY = "inkade:auth-token";
const LOCAL_UNSCOPED_OWNER = "local-unscoped";

export interface QueuedOfflineCreateDocument {
  readonly id: string;
  readonly documentId?: DocumentId | undefined;
  readonly kind: "create_document";
  readonly input: CreateDocumentInput;
  readonly queuedAt: string;
  readonly ownerScope?: string | undefined;
}

export interface PendingNewDocOfflineQueueEntry {
  readonly workspaceScope: string;
  readonly draftKey: string;
  readonly item: QueuedOfflineCreateDocument;
}

/** Derives a deterministic Sync V3 document ID from a draft key so crash-snapshot drains are idempotent. */
export function deriveDeterministicDraftDocumentId(draftKey: string): DocumentId {
  return asDocumentId(`doc_${sha256Hex(`draft:${draftKey}`).slice(0, 20)}`);
}

function computeTokenHash(token: string | null | undefined): string | undefined {
  const trimmed = token?.trim();
  return trimmed ? sha256Hex(trimmed).slice(0, 16) : undefined;
}

/** Strict owner identity of a queued create; an unmarked item can never be drained. */
function resolveCurrentOwnerScope(workspaceScope: string, explicitToken?: string | null): string {
  const tokenHash = computeTokenHash(explicitToken);
  if (tokenHash !== undefined) return `tok:${tokenHash}`;

  const snapshot = readCachedSessionSnapshot(workspaceScope);
  const binding = snapshot?.authBinding;
  if (binding?.mode === "cookie" && binding.principalHint) {
    return `cookie:${binding.principalHint}`;
  }
  if (binding?.mode === "local-auto") {
    return `local:${snapshot?.whoami.workspaceId}`;
  }

  const hint = readBrowserCookieValue(SESSION_HINT_COOKIE_NAME);
  if (hint) return `cookie:${hint}`;
  return LOCAL_UNSCOPED_OWNER;
}

function readCurrentStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  return readStorageString(window.localStorage, AUTH_TOKEN_STORAGE_KEY);
}

function offlineQueueStorageKey(workspaceScope: string): string {
  return `${OFFLINE_CREATE_QUEUE_PREFIX}${workspaceScope}`;
}

function isCreateDocumentInput(value: unknown): value is CreateDocumentInput {
  return isPlainRecord(value) && typeof value.spaceId === "string" && value.spaceId.length > 0;
}

function parseQueuedItem(value: unknown): QueuedOfflineCreateDocument | null {
  if (!isPlainRecord(value)) return null;
  if (value.kind !== "create_document" || typeof value.id !== "string" || value.id.length === 0) {
    return null;
  }
  if (!isCreateDocumentInput(value.input)) {
    return null;
  }
  return {
    id: value.id,
    ...(typeof value.documentId === "string" && value.documentId.length > 0
      ? { documentId: asDocumentId(value.documentId) }
      : {}),
    kind: "create_document",
    input: value.input,
    queuedAt: typeof value.queuedAt === "string" ? value.queuedAt : new Date().toISOString(),
    ...(typeof value.ownerScope === "string" ? { ownerScope: value.ownerScope } : {}),
  };
}

function readQueueItems(storageKey: string): QueuedOfflineCreateDocument[] {
  if (typeof window === "undefined") return [];
  const parsed = readStorageJson<unknown>(window.localStorage, storageKey);
  if (!Array.isArray(parsed)) return [];
  const items: QueuedOfflineCreateDocument[] = [];
  for (const raw of parsed) {
    const item = parseQueuedItem(raw);
    if (item) items.push(item);
  }
  return items;
}

function writeQueueItems(storageKey: string, items: readonly QueuedOfflineCreateDocument[]): void {
  if (typeof window === "undefined") return;
  if (items.length === 0) {
    removeStorageKey(window.localStorage, storageKey);
    return;
  }
  writeStorageJson(window.localStorage, storageKey, items);
}

function matchesOwnerScope(item: QueuedOfflineCreateDocument, allowedOwnerScope: string): boolean {
  return (
    typeof item.ownerScope === "string" &&
    item.ownerScope.length > 0 &&
    item.ownerScope === allowedOwnerScope
  );
}

function clearAssociatedDraft(workspaceScope: string, itemId: string): void {
  if (typeof window === "undefined" || !itemId.startsWith("offline_create_")) return;
  const draftKey = itemId.slice("offline_create_".length);
  removeStorageKey(window.localStorage, draftStorageKey(workspaceScope, draftKey));
  clearNewDocDraftCreateStarted(workspaceScope, draftKey);
}

/**
 * Persists a synchronous deterministic-ID `localStorage` crash snapshot during `beforeunload`/`pagehide`
 * or when `SyncEngine` is unavailable. Drained into the single `SyncEngine` Outbox track on boot.
 */
export function enqueueOfflineCreateDocumentDraft(
  workspaceScope: string,
  draftKey: string,
  input: CreateDocumentInput,
  _workspaceId?: WorkspaceId,
): Promise<void> {
  const storageKey = offlineQueueStorageKey(workspaceScope);
  const ownerScope = resolveCurrentOwnerScope(workspaceScope, readCurrentStoredToken());
  const itemId = `offline_create_${draftKey}`;
  const entry: QueuedOfflineCreateDocument = {
    id: itemId,
    documentId: deriveDeterministicDraftDocumentId(draftKey),
    kind: "create_document",
    input,
    queuedAt: new Date().toISOString(),
    ownerScope,
  };
  const current = readQueueItems(storageKey).filter((item) => item.id !== itemId);
  current.push(entry);
  writeQueueItems(storageKey, current);
  return Promise.resolve();
}

let drainingSnapshotsPromise: Promise<number> | null = null;

/**
 * Hands owner-matched crash snapshots directly into the single `SyncEngine` Outbox track using
 * deterministic document IDs, eliminating the legacy dual-track HTTP retry loop.
 */
export async function drainPendingNewDocCrashSnapshotsToOutbox(
  workspaceScope: string,
  engine: SyncEngine,
  explicitToken?: string | null,
): Promise<number> {
  if (drainingSnapshotsPromise) return drainingSnapshotsPromise;
  const storageKey = offlineQueueStorageKey(workspaceScope);
  const allowedOwnerScope = resolveCurrentOwnerScope(
    workspaceScope,
    explicitToken !== undefined ? explicitToken : readCurrentStoredToken(),
  );

  drainingSnapshotsPromise = (async () => {
    const ownedItems = readQueueItems(storageKey).filter((item) =>
      matchesOwnerScope(item, allowedOwnerScope),
    );
    if (ownedItems.length === 0) return 0;

    let drainedCount = 0;
    for (const item of ownedItems) {
      const draftKey = item.id.startsWith("offline_create_")
        ? item.id.slice("offline_create_".length)
        : item.id;
      const entityId = item.documentId ?? deriveDeterministicDraftDocumentId(draftKey);
      const { contentMarkdown, ...documentMeta } = item.input;
      await engine.enqueueMutationWithProjection({
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId,
          payload: {
            ...documentMeta,
            contentMarkdown: contentMarkdown ?? "",
          },
        },
      });
      const remaining = readQueueItems(storageKey).filter((entry) => entry.id !== item.id);
      writeQueueItems(storageKey, remaining);
      clearAssociatedDraft(workspaceScope, item.id);
      drainedCount += 1;
    }
    return drainedCount;
  })().finally(() => {
    drainingSnapshotsPromise = null;
  });

  return drainingSnapshotsPromise;
}

/** Enumerates all locally persisted offline create-document records for exit inspection and owner isolation. */
export function listAllPendingNewDocOfflineQueueItems(): PendingNewDocOfflineQueueEntry[] {
  if (typeof window === "undefined") return [];
  const entries: PendingNewDocOfflineQueueEntry[] = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (!key || !key.startsWith(OFFLINE_CREATE_QUEUE_PREFIX)) continue;
    const workspaceScope = key.slice(OFFLINE_CREATE_QUEUE_PREFIX.length);
    for (const item of readQueueItems(key)) {
      const draftKey = item.id.startsWith("offline_create_")
        ? item.id.slice("offline_create_".length)
        : item.id;
      entries.push({ workspaceScope, draftKey, item });
    }
  }
  return entries;
}
