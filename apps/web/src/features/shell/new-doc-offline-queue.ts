import {
  asWorkspaceId,
  buildOutlineBatchOpsFromMarkdown,
  isPlainRecord,
  sha256Hex,
  type CreateDocumentInput,
  type WorkspaceId,
} from "@inkade/core";
import {
  isInkadeApiError,
  isLikelyNetworkError,
  isRetryableOfflineStatus,
  type InkadeClient,
} from "@inkade/sdk";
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
  createDocumentIdempotencyKey,
  draftStorageKey,
} from "./new-doc-draft-session.ts";

export const OFFLINE_CREATE_QUEUE_PREFIX = "inkade:offline-create-queue:v1:";
const AUTH_TOKEN_STORAGE_KEY = "inkade:auth-token";
const LOCAL_UNSCOPED_OWNER = "local-unscoped";
const MAX_RETRY_ATTEMPTS = 6;

export interface QueuedOfflineCreateDocument {
  readonly id: string;
  readonly kind: "create_document";
  readonly workspaceId: WorkspaceId;
  readonly input: CreateDocumentInput;
  readonly idempotencyKey?: string | undefined;
  readonly queuedAt: string;
  readonly attempts: number;
  readonly status: "pending" | "dead_letter";
  readonly ownerScope?: string | undefined;
  readonly lastError?: string | undefined;
  readonly lastStatus?: number | undefined;
}

export interface PendingNewDocOfflineQueueEntry {
  readonly workspaceScope: string;
  readonly draftKey: string;
  readonly item: QueuedOfflineCreateDocument;
}

function computeTokenHash(token: string | null | undefined): string | undefined {
  const trimmed = token?.trim();
  return trimmed ? sha256Hex(trimmed).slice(0, 16) : undefined;
}

/** Strict owner identity of a queued create; an unmarked item can never be replayed. */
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
  if (!isCreateDocumentInput(value.input) || typeof value.workspaceId !== "string") {
    return null;
  }
  const status = value.status === "dead_letter" ? "dead_letter" : "pending";
  return {
    id: value.id,
    kind: "create_document",
    workspaceId: asWorkspaceId(value.workspaceId),
    input: value.input,
    ...(typeof value.idempotencyKey === "string" ? { idempotencyKey: value.idempotencyKey } : {}),
    queuedAt: typeof value.queuedAt === "string" ? value.queuedAt : new Date().toISOString(),
    attempts: typeof value.attempts === "number" && Number.isFinite(value.attempts) ? value.attempts : 0,
    status,
    ...(typeof value.ownerScope === "string" ? { ownerScope: value.ownerScope } : {}),
    ...(typeof value.lastError === "string" ? { lastError: value.lastError } : {}),
    ...(typeof value.lastStatus === "number" ? { lastStatus: value.lastStatus } : {}),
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

function readErrorHttpStatus(error: unknown): number {
  if (isInkadeApiError(error)) return error.status;
  if (isPlainRecord(error) && typeof error.status === "number") return error.status;
  return 0;
}

function formatQueueError(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function clearAssociatedDraft(workspaceScope: string, itemId: string): void {
  if (typeof window === "undefined" || !itemId.startsWith("offline_create_")) return;
  const draftKey = itemId.slice("offline_create_".length);
  removeStorageKey(window.localStorage, draftStorageKey(workspaceScope, draftKey));
  clearNewDocDraftCreateStarted(workspaceScope, draftKey);
}

async function applyOutlineFollowUpBestEffort(
  client: InkadeClient,
  item: QueuedOfflineCreateDocument,
): Promise<void> {
  if (item.input.kind !== "outline" || !item.input.contentMarkdown?.trim()) return;
  try {
    const recent = await client.documents.list({
      spaceId: item.input.spaceId,
      kind: "outline",
      limit: 10,
    });
    const matched = recent.find((doc) => doc.title === (item.input.title ?? ""));
    if (!matched) return;
    const ops = buildOutlineBatchOpsFromMarkdown(item.input.contentMarkdown, {
      tempIdPrefix: "temp_offline_",
    });
    if (ops.length === 0) return;
    await client.outlineNodes.batch({
      documentId: matched.id,
      operations: [...ops],
    });
  } catch (err) {
    console.warn("[new-doc-offline-queue] outline follow-up failed", err);
  }
}

export function enqueueOfflineCreateDocumentDraft(
  workspaceScope: string,
  draftKey: string,
  input: CreateDocumentInput,
  workspaceId?: WorkspaceId,
): Promise<void> {
  const storageKey = offlineQueueStorageKey(workspaceScope);
  const ownerScope = resolveCurrentOwnerScope(workspaceScope, readCurrentStoredToken());
  const itemId = `offline_create_${draftKey}`;
  const entry: QueuedOfflineCreateDocument = {
    id: itemId,
    kind: "create_document",
    workspaceId: workspaceId ?? asWorkspaceId("ws_default"),
    input,
    idempotencyKey: createDocumentIdempotencyKey(draftKey),
    queuedAt: new Date().toISOString(),
    attempts: 0,
    status: "pending",
    ownerScope,
  };
  const current = readQueueItems(storageKey).filter((item) => item.id !== itemId);
  current.push(entry);
  writeQueueItems(storageKey, current);
  return Promise.resolve();
}

let flushingQueuePromise: Promise<number> | null = null;

export async function flushPendingNewDocOfflineQueue(
  workspaceScope: string,
  client: InkadeClient,
): Promise<number> {
  if (flushingQueuePromise) return flushingQueuePromise;
  const storageKey = offlineQueueStorageKey(workspaceScope);
  const clientToken =
    typeof client.getConnectionConfig === "function"
      ? client.getConnectionConfig().token
      : undefined;
  const allowedOwnerScope = resolveCurrentOwnerScope(workspaceScope, clientToken);

  flushingQueuePromise = (async () => {
    const ownedItems = readQueueItems(storageKey).filter(
      (item) => item.status !== "dead_letter" && matchesOwnerScope(item, allowedOwnerScope),
    );
    if (ownedItems.length === 0) return 0;

    let appliedCount = 0;
    for (const item of ownedItems) {
      try {
        await client.documents.create(
          item.input,
          item.idempotencyKey ? { idempotencyKey: item.idempotencyKey } : undefined,
        );
        const remaining = readQueueItems(storageKey).filter((entry) => entry.id !== item.id);
        writeQueueItems(storageKey, remaining);
        clearAssociatedDraft(workspaceScope, item.id);
        appliedCount += 1;
        await applyOutlineFollowUpBestEffort(client, item);
      } catch (err) {
        const status = readErrorHttpStatus(err);
        if (status === 401 || status === 403) {
          break;
        }
        const retryable = status > 0 ? isRetryableOfflineStatus(status) : isLikelyNetworkError(err) || status === 0;
        const nextAttempts = item.attempts + 1;
        const nextStatus: QueuedOfflineCreateDocument["status"] =
          !retryable || nextAttempts >= MAX_RETRY_ATTEMPTS ? "dead_letter" : "pending";
        const updated = readQueueItems(storageKey).map((entry) =>
          entry.id === item.id
            ? {
                ...entry,
                attempts: nextAttempts,
                status: nextStatus,
                lastError: formatQueueError(err),
                ...(status > 0 ? { lastStatus: status } : {}),
              }
            : entry,
        );
        writeQueueItems(storageKey, updated);
      }
    }
    return appliedCount;
  })().finally(() => {
    flushingQueuePromise = null;
  });

  return flushingQueuePromise;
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
