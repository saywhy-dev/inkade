import {
  asWorkspaceId,
  todayLocalDateString,
  type DocumentId,
  type DocumentRecord,
  type WorkspaceId,
} from "@inkade/core";
import { InkadeApiError, isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import {
  classifyOfflineMutationError,
  computeOfflineNextRetryAt,
  DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS,
  DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS,
  enqueueOfflineMutationWithCache,
  flushOfflineMutationQueue,
  isRetryableOfflineStatus,
  type OfflineCacheBackend,
  type OfflineMutationPayload,
  type OfflineQueuedMutation,
} from "@inkade/sdk/offline";
import type { AppendDailyOfflinePayload, ClipperOfflineQueueItem, ClipperOfflineQueueItemError, ClipperOfflineQueueItemStatus, ClipPageOfflinePayload, DispatchAdeOfflinePayload, IngestUrlOfflinePayload, SaveHighlightOfflinePayload, SaveOfflineQueueError, SaveOfflineQueueResult } from "../shared/storage/types.ts";
import { loadOfflineQueueItems, saveOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { generateNonce } from "../shared/storage/pairing.ts";
import { getWebExt } from "../shared/webext.ts";
import { syncClipPage } from "./clip-sync.ts";
import { dispatchClipToAde, syncHighlightToInkade } from "./sync.ts";

const MAX_OFFLINE_QUEUE_ITEMS = 100;
const MAX_DEAD_LETTER_ITEMS = DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS;
const CLIPPER_OFFLINE_WORKSPACE_ID: WorkspaceId = asWorkspaceId("wsp_clipper_offline");

export interface OfflineFlushResult {
  readonly synced: number;
  readonly remaining: number;
  readonly deadLetterCount?: number | undefined;
  readonly lastError?: string | undefined;
}

export function countClipperQueueBuckets(items: readonly ClipperOfflineQueueItem[]): {
  readonly activeCount: number;
  readonly deadLetterCount: number;
  readonly evictedCount: number;
  readonly deadLetterItems: readonly ClipperOfflineQueueItem[];
} {
  const deadLetterItems = items.filter((item) => item.status === "dead_letter");
  const evictedCount = items.filter((item) => item.status === "evicted").length;
  return {
    activeCount: items.length - deadLetterItems.length - evictedCount,
    deadLetterCount: deadLetterItems.length,
    evictedCount,
    deadLetterItems,
  };
}

export function getOfflineQueueBadgeCount(items: readonly ClipperOfflineQueueItem[]): number {
  const counts = countClipperQueueBuckets(items);
  return counts.activeCount + counts.deadLetterCount;
}

/**
 * Caps active and dead-letter buckets independently. Overflow dead-letter items are transitioned
 * to `"evicted"` (never deleted) so user-captured content remains intact for manual recovery.
 */
function capClipperQueueItems(
  items: readonly ClipperOfflineQueueItem[],
  maxDeadLetterItems: number = MAX_DEAD_LETTER_ITEMS,
): ClipperOfflineQueueItem[] {
  const effectiveMaxDead = maxDeadLetterItems > 0 ? maxDeadLetterItems : MAX_DEAD_LETTER_ITEMS;
  const active = items.filter((item) => item.status !== "dead_letter" && item.status !== "evicted");
  const dead = items.filter((item) => item.status === "dead_letter");
  const dropActiveIds = new Set<string>();
  const evictDeadIds = new Set<string>();

  if (active.length > MAX_OFFLINE_QUEUE_ITEMS) {
    for (let i = 0; i < active.length - MAX_OFFLINE_QUEUE_ITEMS; i++) {
      const oldest = active[i];
      if (oldest) dropActiveIds.add(oldest.id);
    }
  }
  if (dead.length > effectiveMaxDead) {
    const sortedDead = [...dead].sort((a, b) =>
      (a.lastErrorDetail?.at ?? a.createdAt).localeCompare(b.lastErrorDetail?.at ?? b.createdAt),
    );
    for (let i = 0; i < sortedDead.length - effectiveMaxDead; i++) {
      const oldest = sortedDead[i];
      if (oldest) evictDeadIds.add(oldest.id);
    }
  }
  if (dropActiveIds.size === 0 && evictDeadIds.size === 0) return [...items];
  return items.flatMap((item) => {
    if (dropActiveIds.has(item.id)) return [];
    if (evictDeadIds.has(item.id)) return [{ ...item, status: "evicted" as const }];
    return [item];
  });
}

export type EnqueueOfflineActionInput = (
  | { readonly kind: "clip-page"; readonly payload: ClipPageOfflinePayload }
  | { readonly kind: "save-highlight"; readonly payload: SaveHighlightOfflinePayload }
  | { readonly kind: "append-daily"; readonly payload: AppendDailyOfflinePayload }
  | { readonly kind: "dispatch-ade"; readonly payload: DispatchAdeOfflinePayload }
  | { readonly kind: "ingest-url"; readonly payload: IngestUrlOfflinePayload }
) & {
  readonly label: string;
  readonly error?: unknown;
};

export class OfflineQueueStorageError extends Error {
  readonly code: SaveOfflineQueueError;

  constructor(code: SaveOfflineQueueError) {
    super(
      code === "quota_exceeded"
        ? "Offline queue storage quota exceeded"
        : "Failed to persist offline queue",
    );
    this.name = "OfflineQueueStorageError";
    this.code = code;
  }
}

function assertSavedOfflineQueue(result: SaveOfflineQueueResult): void {
  if (!result.ok) {
    throw new OfflineQueueStorageError(result.error);
  }
}

function buildDailyAppendMarkdown(payload: AppendDailyOfflinePayload): string {
  return payload.customMarkdown?.trim() || `- [[${payload.title}]] ([source](${payload.url})) #clip`;
}

function toSdkDailyAppendMutation(
  item: Extract<ClipperOfflineQueueItem, { readonly kind: "append-daily" }>,
): OfflineQueuedMutation {
  const base = {
    id: item.id,
    kind: "daily_append" as const,
    workspaceId: CLIPPER_OFFLINE_WORKSPACE_ID,
    date: item.payload.date ?? todayLocalDateString(),
    input: {
      contentMarkdown: buildDailyAppendMarkdown(item.payload),
      authorType: "human" as const,
    },
    queuedAt: item.createdAt,
    attempts: item.attempts,
  };
  const resolvedError =
    item.lastErrorDetail ??
    (item.lastError ? { message: item.lastError, at: item.createdAt } : undefined);

  if (item.status === "retry_wait" && item.nextRetryAt) {
    return {
      ...base,
      status: "retry_wait",
      nextRetryAt: item.nextRetryAt,
      lastError: resolvedError ?? { message: "Retry scheduled", at: item.createdAt },
    };
  }
  if (item.status === "dead_letter") {
    return {
      ...base,
      status: "dead_letter",
      nextRetryAt: null,
      lastError: resolvedError ?? { message: "Dead letter", at: item.createdAt },
    };
  }
  if (item.status === "evicted") {
    return {
      ...base,
      status: "evicted",
      nextRetryAt: null,
      ...(resolvedError ? { lastError: resolvedError } : {}),
    };
  }
  return {
    ...base,
    status: "pending",
    nextRetryAt: null,
  };
}

/**
 * `OfflineCacheBackend` implementation over `chrome.storage.local` (preserving `CLIPPER_OFFLINE_QUEUE_KEY`)
 * so `@inkade/sdk/offline` mutations (e.g. `daily_append`) share the unified Inkade offline contract.
 */
export class ChromeStorageOfflineBackend implements OfflineCacheBackend {
  private readonly docs = new Map<DocumentId, DocumentRecord>();
  private readonly pendingAppendMeta = new Map<
    string,
    {
      readonly label: string;
      readonly lastError?: string | undefined;
      readonly payload: AppendDailyOfflinePayload;
    }
  >();

  registerPendingAppendMeta(
    id: string,
    meta: {
      readonly label: string;
      readonly lastError?: string | undefined;
      readonly payload: AppendDailyOfflinePayload;
    },
  ): void {
    this.pendingAppendMeta.set(id, meta);
  }

  getDocument(documentId: DocumentId): Promise<DocumentRecord | null> {
    return Promise.resolve(this.docs.get(documentId) ?? null);
  }

  putDocument(document: DocumentRecord): Promise<void> {
    this.docs.set(document.id, document);
    return Promise.resolve();
  }

  listDocuments(): Promise<readonly DocumentRecord[]> {
    return Promise.resolve([...this.docs.values()]);
  }

  deleteDocument(documentId: DocumentId): Promise<void> {
    this.docs.delete(documentId);
    return Promise.resolve();
  }

  async listMutations(): Promise<readonly OfflineQueuedMutation[]> {
    const items = await loadOfflineQueueItems();
    const result: OfflineQueuedMutation[] = [];
    for (const item of items) {
      if (item.kind === "append-daily") {
        result.push(toSdkDailyAppendMutation(item));
      }
    }
    return result;
  }

  async putMutation(mutation: OfflineQueuedMutation): Promise<void> {
    if (mutation.kind !== "daily_append") return;
    const existing = await loadOfflineQueueItems();
    const existingItem = existing.find((entry) => entry.id === mutation.id);
    const meta = this.pendingAppendMeta.get(mutation.id);
    this.pendingAppendMeta.delete(mutation.id);

    const payload: AppendDailyOfflinePayload =
      meta?.payload ??
      (existingItem?.kind === "append-daily"
        ? existingItem.payload
        : {
            title: mutation.input.contentMarkdown,
            url: "",
            documentId: "",
            customMarkdown: mutation.input.contentMarkdown,
            date: mutation.date,
          });

    const nextItem: ClipperOfflineQueueItem = {
      id: mutation.id,
      kind: "append-daily",
      label: (meta?.label ?? existingItem?.label ?? payload.title).trim() || "append-daily",
      payload,
      createdAt: mutation.queuedAt,
      attempts: mutation.attempts,
      status: mutation.status ?? existingItem?.status ?? "pending",
      nextRetryAt: mutation.nextRetryAt ?? existingItem?.nextRetryAt ?? null,
      lastError: mutation.lastError?.message ?? meta?.lastError ?? existingItem?.lastError,
      lastErrorDetail: mutation.lastError ?? existingItem?.lastErrorDetail ?? null,
    };

    const idx = existing.findIndex((entry) => entry.id === mutation.id);
    const updated =
      idx >= 0
        ? existing.map((entry, i) => (i === idx ? nextItem : entry))
        : [...existing, nextItem];
    assertSavedOfflineQueue(
      await saveOfflineQueueItems(capClipperQueueItems(updated)),
    );
  }

  async deleteMutation(mutationId: string): Promise<void> {
    const existing = await loadOfflineQueueItems();
    const next = existing.filter((entry) => entry.id !== mutationId);
    if (next.length !== existing.length) {
      assertSavedOfflineQueue(await saveOfflineQueueItems(next));
    }
  }

  async clearMutations(): Promise<void> {
    const existing = await loadOfflineQueueItems();
    const remaining = existing.filter((entry) => entry.kind !== "append-daily");
    assertSavedOfflineQueue(await saveOfflineQueueItems(remaining));
  }
}

const sharedOfflineBackend = new ChromeStorageOfflineBackend();

class SingleDailyMutationBackend implements OfflineCacheBackend {
  private readonly inner: OfflineCacheBackend;
  private mutation: OfflineQueuedMutation | null;

  constructor(inner: OfflineCacheBackend, item: Extract<ClipperOfflineQueueItem, { readonly kind: "append-daily" }>) {
    this.inner = inner;
    this.mutation = toSdkDailyAppendMutation(item);
  }

  getDocument(documentId: DocumentId): Promise<DocumentRecord | null> {
    return this.inner.getDocument(documentId);
  }

  putDocument(document: DocumentRecord): Promise<void> {
    return this.inner.putDocument(document);
  }

  listDocuments(): Promise<readonly DocumentRecord[]> {
    return this.inner.listDocuments();
  }

  deleteDocument(documentId: DocumentId): Promise<void> {
    return this.inner.deleteDocument(documentId);
  }

  listMutations(): Promise<readonly OfflineQueuedMutation[]> {
    return Promise.resolve(this.mutation ? [this.mutation] : []);
  }

  putMutation(mutation: OfflineQueuedMutation): Promise<void> {
    this.mutation = mutation;
    return Promise.resolve();
  }

  deleteMutation(mutationId: string): Promise<void> {
    if (this.mutation?.id === mutationId) {
      this.mutation = null;
    }
    return Promise.resolve();
  }

  clearMutations(): Promise<void> {
    this.mutation = null;
    return Promise.resolve();
  }
}

export function isRetryableNetworkError(error: unknown): boolean {
  if (isInkadeApiError(error)) {
    return isRetryableOfflineStatus(error.status);
  }
  if (error instanceof TypeError) {
    return true;
  }
  const msg = error instanceof Error ? error.message : String(error);
  if (/failed to fetch|networkerror|network request failed|fetch failed|econnrefused|enotfound|etimedout|timeout|offline/i.test(msg)) {
    return true;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return true;
  }
  return false;
}

export async function updateOfflineBadge(count: number): Promise<void> {
  const ext = getWebExt();
  if (!ext?.action) return;
  try {
    if (count > 0) {
      await ext.action.setBadgeBackgroundColor({ color: "#d97706" });
      await ext.action.setBadgeText({ text: String(count) });
    } else {
      await ext.action.setBadgeText({ text: "" });
    }
  } catch {
    // ignore badge errors in headless/test environments
  }
}

function stringifyQueueError(err: unknown): string | undefined {
  if (err === undefined) return undefined;
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (typeof err === "number" || typeof err === "boolean" || typeof err === "bigint") {
    return String(err);
  }
  try {
    return JSON.stringify(err) ?? "[unserializable error]";
  } catch {
    return "[unserializable error]";
  }
}

export async function enqueueOfflineAction(
  input: EnqueueOfflineActionInput,
): Promise<ClipperOfflineQueueItem> {
  const id = `oq_${generateNonce()}`;
  const label = input.label.trim() || input.kind;
  const lastError = stringifyQueueError(input.error);

  if (input.kind === "append-daily") {
    sharedOfflineBackend.registerPendingAppendMeta(id, {
      label,
      lastError,
      payload: input.payload,
    });
    const sdkPayload: OfflineMutationPayload = {
      kind: "daily_append",
      workspaceId: CLIPPER_OFFLINE_WORKSPACE_ID,
      date: input.payload.date ?? todayLocalDateString(),
      input: {
        contentMarkdown: buildDailyAppendMarkdown(input.payload),
        authorType: "human",
      },
    };
    const queued = await enqueueOfflineMutationWithCache(sharedOfflineBackend, sdkPayload, id);
    const items = await loadOfflineQueueItems();
    await updateOfflineBadge(getOfflineQueueBadgeCount(items));
    const stored = items.find((item) => item.id === queued.id);
    if (stored) return stored;
    return {
      id: queued.id,
      kind: "append-daily",
      label,
      payload: input.payload,
      createdAt: queued.queuedAt,
      attempts: queued.attempts,
      lastError,
    };
  }

  const existing = await loadOfflineQueueItems();
  const base = {
    id,
    label,
    createdAt: new Date().toISOString(),
    attempts: 0,
    status: "pending" as const,
    nextRetryAt: null,
    lastError,
  };
  let entry: ClipperOfflineQueueItem;
  switch (input.kind) {
    case "clip-page":
      entry = { ...base, kind: "clip-page", payload: input.payload };
      break;
    case "save-highlight":
      entry = { ...base, kind: "save-highlight", payload: input.payload };
      break;
    case "dispatch-ade":
      entry = { ...base, kind: "dispatch-ade", payload: input.payload };
      break;
    case "ingest-url":
      entry = { ...base, kind: "ingest-url", payload: input.payload };
      break;
  }

  const next = capClipperQueueItems([...existing, entry]);
  assertSavedOfflineQueue(await saveOfflineQueueItems(next));
  await updateOfflineBadge(getOfflineQueueBadgeCount(next));
  return entry;
}

export async function listClipperDeadLetterItems(options?: {
  readonly includeEvicted?: boolean | undefined;
}): Promise<ClipperOfflineQueueItem[]> {
  const items = await loadOfflineQueueItems();
  return items.filter(
    (item) =>
      item.status === "dead_letter" ||
      (options?.includeEvicted === true && item.status === "evicted"),
  );
}

export async function listClipperEvictedItems(): Promise<ClipperOfflineQueueItem[]> {
  const items = await loadOfflineQueueItems();
  return items.filter((item) => item.status === "evicted");
}

export async function retryClipperDeadLetterItem(
  id: string,
): Promise<ClipperOfflineQueueItem | null> {
  const items = await loadOfflineQueueItems();
  const target = items.find((item) => item.id === id);
  if (!target) return null;

  const reset: ClipperOfflineQueueItem = {
    ...target,
    status: "pending",
    attempts: 0,
    nextRetryAt: null,
    lastError: undefined,
    lastErrorDetail: null,
  };
  const next = items.map((item) => (item.id === id ? reset : item));
  assertSavedOfflineQueue(await saveOfflineQueueItems(next));
  await updateOfflineBadge(getOfflineQueueBadgeCount(next));
  return reset;
}

export async function discardClipperDeadLetterItem(
  id: string,
): Promise<ClipperOfflineQueueItem[]> {
  return removeOfflineQueueItem(id);
}

export function formatClipperQueueItemAsMarkdown(item: ClipperOfflineQueueItem): string {
  const lines: string[] = [];
  const statusCode = item.lastErrorDetail?.status;
  const errCode = item.lastErrorDetail?.code;
  const errMsg = item.lastErrorDetail?.message ?? item.lastError;
  const errParts: string[] = [];
  if (statusCode !== undefined) errParts.push(`HTTP ${statusCode}`);
  if (errCode) errParts.push(errCode);
  if (errMsg) errParts.push(errMsg);

  switch (item.kind) {
    case "clip-page": {
      const title = item.payload.title?.trim() || item.payload.extracted.title || item.label;
      lines.push(`# ${title}`);
      lines.push("");
      lines.push(`- URL: ${item.payload.extracted.url}`);
      if (item.payload.tags && item.payload.tags.length > 0) {
        lines.push(`- Tags: ${item.payload.tags.map((tag) => `#${tag}`).join(" ")}`);
      }
      if (errParts.length > 0) lines.push(`- Error: ${errParts.join(" · ")}`);
      lines.push("");
      const body =
        item.payload.markdownOverride ??
        item.payload.extracted.markdown ??
        item.payload.extracted.excerpt;
      if (body) lines.push(body);
      break;
    }
    case "save-highlight": {
      lines.push(`# ${item.payload.title?.trim() || item.label}`);
      lines.push("");
      lines.push(`- URL: ${item.payload.url}`);
      if (item.payload.tags && item.payload.tags.length > 0) {
        lines.push(`- Tags: ${item.payload.tags.map((tag) => `#${tag}`).join(" ")}`);
      }
      if (errParts.length > 0) lines.push(`- Error: ${errParts.join(" · ")}`);
      lines.push("");
      lines.push(`> ${item.payload.anchor.quote}`);
      if (item.payload.noteMarkdown) {
        lines.push("");
        lines.push(item.payload.noteMarkdown);
      }
      break;
    }
    case "append-daily": {
      lines.push(`# Daily ${item.payload.date ?? ""}`.trim());
      lines.push("");
      if (item.payload.url) lines.push(`- URL: ${item.payload.url}`);
      if (errParts.length > 0) lines.push(`- Error: ${errParts.join(" · ")}`);
      lines.push("");
      lines.push(buildDailyAppendMarkdown(item.payload));
      break;
    }
    case "dispatch-ade": {
      lines.push(`# ${item.payload.title?.trim() || item.label}`);
      lines.push("");
      lines.push(`- URL: ${item.payload.url}`);
      lines.push(`- Host: ${item.payload.adeKind}`);
      if (errParts.length > 0) lines.push(`- Error: ${errParts.join(" · ")}`);
      lines.push("");
      lines.push(item.payload.prompt);
      if (item.payload.selectionAnchor?.quote) {
        lines.push("");
        lines.push(`> ${item.payload.selectionAnchor.quote}`);
      }
      break;
    }
    case "ingest-url": {
      lines.push(`# ${item.payload.title?.trim() || item.label || item.payload.url}`);
      lines.push("");
      lines.push(`- URL: ${item.payload.url}`);
      if (item.payload.tags && item.payload.tags.length > 0) {
        lines.push(`- Tags: ${item.payload.tags.map((tag) => `#${tag}`).join(" ")}`);
      }
      if (errParts.length > 0) lines.push(`- Error: ${errParts.join(" · ")}`);
      break;
    }
  }

  return lines.join("\n").trimEnd();
}

function buildFailedQueueItemPatch(
  item: ClipperOfflineQueueItem,
  err: unknown,
  nowMs: number,
): ClipperOfflineQueueItem {
  const classified = classifyOfflineMutationError(err);
  const nextAttempts = item.attempts + 1;
  const at = new Date(nowMs).toISOString();
  const lastErrorDetail: ClipperOfflineQueueItemError = {
    ...(classified.status !== undefined ? { status: classified.status } : {}),
    ...(classified.code !== undefined ? { code: classified.code } : {}),
    message: classified.message,
    at,
  };
  const isDead =
    classified.classification === "dead_letter" || nextAttempts >= DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS;
  const status: ClipperOfflineQueueItemStatus = isDead ? "dead_letter" : "retry_wait";

  return {
    ...item,
    attempts: nextAttempts,
    status,
    nextRetryAt: isDead ? null : computeOfflineNextRetryAt(nextAttempts, nowMs),
    lastError: classified.message,
    lastErrorDetail,
  };
}

export async function removeOfflineQueueItem(id: string): Promise<ClipperOfflineQueueItem[]> {
  const existing = await loadOfflineQueueItems();
  const next = existing.filter((item) => item.id !== id);
  assertSavedOfflineQueue(await saveOfflineQueueItems(next));
  await updateOfflineBadge(getOfflineQueueBadgeCount(next));
  return next;
}

export async function clearOfflineQueue(): Promise<void> {
  assertSavedOfflineQueue(await saveOfflineQueueItems([]));
  await updateOfflineBadge(0);
}

export async function retryOfflineQueueItem(
  client: InkadeClient,
  id: string,
): Promise<{
  readonly synced: boolean;
  readonly remaining: number;
  readonly deadLetterCount: number;
  readonly status?: ClipperOfflineQueueItemStatus | undefined;
  readonly error?: string | undefined;
}> {
  const items = await loadOfflineQueueItems();
  const target = items.find((item) => item.id === id);
  if (!target) {
    const counts = countClipperQueueBuckets(items);
    return {
      synced: false,
      remaining: counts.activeCount,
      deadLetterCount: counts.deadLetterCount,
    };
  }

  try {
    await executeOfflineQueueItem(client, target);
    const next = items.filter((item) => item.id !== id);
    const saveRes = await saveOfflineQueueItems(next);
    if (!saveRes.ok) {
      const counts = countClipperQueueBuckets(items);
      return {
        synced: false,
        remaining: counts.activeCount,
        deadLetterCount: counts.deadLetterCount,
        error: new OfflineQueueStorageError(saveRes.error).message,
      };
    }
    await updateOfflineBadge(getOfflineQueueBadgeCount(next));
    const counts = countClipperQueueBuckets(next);
    return {
      synced: true,
      remaining: counts.activeCount,
      deadLetterCount: counts.deadLetterCount,
    };
  } catch (err) {
    const updatedItem = buildFailedQueueItemPatch(target, err, Date.now());
    const next = capClipperQueueItems(items.map((item) => (item.id === id ? updatedItem : item)));
    const saveRes = await saveOfflineQueueItems(next);
    const msg = updatedItem.lastError ?? (err instanceof Error ? err.message : String(err));
    if (!saveRes.ok) {
      const counts = countClipperQueueBuckets(items);
      return {
        synced: false,
        remaining: counts.activeCount,
        deadLetterCount: counts.deadLetterCount,
        status: updatedItem.status,
        error: `${msg}; ${new OfflineQueueStorageError(saveRes.error).message}`,
      };
    }
    await updateOfflineBadge(getOfflineQueueBadgeCount(next));
    const counts = countClipperQueueBuckets(next);
    return {
      synced: false,
      remaining: counts.activeCount,
      deadLetterCount: counts.deadLetterCount,
      status: updatedItem.status,
      error: msg,
    };
  }
}

async function executeDailyAppendViaSdk(
  client: InkadeClient,
  item: Extract<ClipperOfflineQueueItem, { readonly kind: "append-daily" }>,
): Promise<void> {
  const singleBackend = new SingleDailyMutationBackend(sharedOfflineBackend, item);
  // The Clipper FIFO loop owns backoff decisions; re-applying the item's nextRetryAt here would stall it.
  const res = await flushOfflineMutationQueue(singleBackend, client, { respectBackoff: false });
  if (res.applied.includes(item.id)) {
    return;
  }
  const failure = res.failed[0];
  if (failure) {
    throw failure.error;
  }
  const conflict = res.conflicts[0];
  if (conflict) {
    throw new InkadeApiError(409, conflict.code, conflict.message, conflict.details);
  }
}

async function executeOfflineQueueItem(
  client: InkadeClient,
  item: ClipperOfflineQueueItem,
): Promise<void> {
  switch (item.kind) {
    case "clip-page":
      await syncClipPage(client, item.payload);
      return;
    case "save-highlight":
      await syncHighlightToInkade(client, item.payload);
      return;
    case "append-daily":
      await executeDailyAppendViaSdk(client, item);
      return;
    case "dispatch-ade":
      await dispatchClipToAde(client, item.payload);
      return;
    case "ingest-url": {
      const { tags, ...rest } = item.payload;
      await client.clips.ingestUrl({
        ...rest,
        ...(tags ? { tags: [...tags] } : {}),
      });
      return;
    }
  }
}

export async function flushOfflineQueue(
  client: InkadeClient,
  options?: {
    readonly respectBackoff?: boolean | undefined;
    readonly maxDeadLetterItems?: number | undefined;
    readonly now?: number | undefined;
  },
): Promise<OfflineFlushResult> {
  const items = await loadOfflineQueueItems();
  if (items.length === 0) {
    await updateOfflineBadge(0);
    return { synced: 0, remaining: 0 };
  }

  const nowMs = options?.now ?? Date.now();
  // Background/interval flushes must not hammer a throttled server; per-item retry
  // (`retryOfflineQueueItem`) remains the explicit way to bypass backoff.
  const respectBackoff = options?.respectBackoff ?? true;
  const requestedDeadCap = options?.maxDeadLetterItems ?? MAX_DEAD_LETTER_ITEMS;
  const maxDeadLetterItems = requestedDeadCap > 0 ? requestedDeadCap : MAX_DEAD_LETTER_ITEMS;
  let synced = 0;
  let lastError: string | undefined;
  const remaining: ClipperOfflineQueueItem[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    if (item.status === "dead_letter" || item.status === "evicted") {
      remaining.push(item);
      continue;
    }
    if (respectBackoff && item.status === "retry_wait" && item.nextRetryAt) {
      const retryAtMs = Date.parse(item.nextRetryAt);
      if (Number.isFinite(retryAtMs) && retryAtMs > nowMs) {
        for (let j = i; j < items.length; j++) {
          remaining.push(items[j]!);
        }
        break;
      }
    }

    try {
      await executeOfflineQueueItem(client, item);
      synced += 1;
    } catch (err) {
      const updated = buildFailedQueueItemPatch(item, err, nowMs);
      lastError = updated.lastError;
      remaining.push(updated);
      if (updated.status !== "dead_letter") {
        for (let j = i + 1; j < items.length; j++) {
          remaining.push(items[j]!);
        }
        break;
      }
    }
  }

  const capped = capClipperQueueItems(remaining, maxDeadLetterItems);
  const saveRes = await saveOfflineQueueItems(capped);
  if (!saveRes.ok) {
    const storageMsg = new OfflineQueueStorageError(saveRes.error).message;
    const prevCounts = countClipperQueueBuckets(items);
    return {
      synced,
      remaining: prevCounts.activeCount,
      deadLetterCount: prevCounts.deadLetterCount,
      lastError: lastError ? `${lastError}; ${storageMsg}` : storageMsg,
    };
  }
  await updateOfflineBadge(getOfflineQueueBadgeCount(capped));
  const counts = countClipperQueueBuckets(capped);
  return {
    synced,
    remaining: counts.activeCount,
    ...(counts.deadLetterCount > 0 ? { deadLetterCount: counts.deadLetterCount } : {}),
    ...(lastError ? { lastError } : {}),
  };
}
