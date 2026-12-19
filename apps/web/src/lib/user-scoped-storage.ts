import { CONTINUE_LAST_OUTLINE_STORAGE_PREFIX } from "./continue-last-storage.ts";
import { PROTOCOL_MISMATCH_FLAG_PREFIX } from "./protocol-mismatch-storage.ts";
import { readStorageRaw, removeStorageKey, removeStorageKeysByPrefix } from "./storage.ts";

/**
 * Every `localStorage` prefix that holds user-authored, not-yet-synced content for the current
 * identity. A sign-out / account switch wipes exactly these keys, so the session-exit guard must
 * inspect the same single source of truth instead of re-listing prefixes at each call site.
 */
const USER_SCOPED_DRAFT_STORAGE_PREFIXES = [
  "inkade:new-doc-draft:v1:",
  "inkade:new-doc-draft-active:v1:",
  "inkade:new-doc-draft-create-started:v1:",
  "inkade:doc-emergency-draft:v1:",
  "inkade:doc-emergency-conflict:v1:",
  "inkade:outline-emergency-ops:v1:",
  "inkade:offline-create-queue:v1:",
  "inkade:inbox:binding-",
  "inkade:qc-offline-queue",
  "inkade:qc-cached-spaces",
  "inkade:qc-cached-whoami:v1",
  "inkade:quick-capture-draft",
] as const;

/**
 * Derived export baselines are per-identity cache state, never unsynced user drafts. They are
 * wiped on sign-out but must not block it through the draft risk guard.
 */
const USER_SCOPED_CACHE_STORAGE_PREFIXES = [
  "inkade:web:markdown-export-baseline:v1:",
  CONTINUE_LAST_OUTLINE_STORAGE_PREFIX,
  PROTOCOL_MISMATCH_FLAG_PREFIX,
] as const;

/**
 * User-scoped keys that are pure UI state (tabs, recents, legacy export baseline). They are
 * cleared on sign-out but never count as unsynced content, so they stay out of the guard's risk
 * accounting.
 */
const USER_SCOPED_UI_STORAGE_KEYS = [
  "inkade:preferences:v1",
  "inkade:workspace-tabs",
  "inkade:desktop:markdown-mirror-config:v1",
  "inkade:command:recent-visits:v1",
  "inkade:web:markdown-export-baseline:v1",
] as const;

const WORKSPACE_SCOPED_UI_STORAGE_KEYS = [
  "inkade:workspace-tabs",
] as const;

export type ClientStateScope = "identity" | "workspace";

export interface ScopedClientStateDescriptor {
  readonly scope: ClientStateScope;
  readonly storageKey?: string | undefined;
  readonly reset: () => void;
}

const scopedClientStateRegistry = new Map<string, ScopedClientStateDescriptor>();

/**
 * Registers an in-memory client store (and optional localStorage persistence key) for
 * deterministic reset + persistence cleanup when switching identity or active workspace.
 */
export function registerScopedClientState(
  id: string,
  descriptor: ScopedClientStateDescriptor,
): () => void {
  scopedClientStateRegistry.set(id, descriptor);
  return () => {
    if (scopedClientStateRegistry.get(id) === descriptor) {
      scopedClientStateRegistry.delete(id);
    }
  };
}

function clearRegisteredClientStates(scopeFilter?: ClientStateScope): void {
  const storage = backingStorage();
  const keysToRemove: string[] = [];
  for (const descriptor of scopedClientStateRegistry.values()) {
    if (scopeFilter && descriptor.scope !== scopeFilter) continue;
    // Reset in-memory Zustand/store state BEFORE removing persisted keys so synchronous persist
    // middleware re-writes from reset() are removed right after and never linger in localStorage.
    descriptor.reset();
    if (descriptor.storageKey) {
      keysToRemove.push(descriptor.storageKey);
    }
  }
  if (!storage) return;
  for (const key of keysToRemove) {
    removeStorageKey(storage, key);
  }
}

/**
 * Prefixes whose value is a JSON array of queued items; every entry is one recoverable item.
 * All other draft prefixes hold a single draft object and count as one.
 */
const QUEUE_STORAGE_PREFIXES: readonly string[] = [
  "inkade:offline-create-queue:v1:",
  "inkade:qc-offline-queue",
] as const;

const DRAFT_STORAGE_PREFIXES: readonly string[] = [
  "inkade:new-doc-draft:v1:",
  "inkade:doc-emergency-draft:v1:",
  "inkade:outline-emergency-ops:v1:",
  "inkade:inbox:binding-",
  "inkade:quick-capture-draft",
] as const;

export interface LocalDraftRiskSummary {
  /** Number of single-draft slots (new-doc / emergency / outline / capture / attachment binding). */
  readonly drafts: number;
  /** Number of queued items across the offline create and quick-capture queues. */
  readonly queuedItems: number;
  readonly total: number;
}

function backingStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

function listKeys(storage: Storage): string[] {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key) keys.push(key);
  }
  return keys;
}

function countQueuedItems(raw: string | null): number {
  if (!raw) return 0;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.length;
    return parsed ? 1 : 0;
  } catch {
    // A corrupted queue payload is still unsynced content the user must not lose silently.
    return 1;
  }
}

/**
 * Counts unsynced drafts and queued items currently held in `localStorage` for the active identity.
 * A non-zero total means an active sign-out would destroy content that never reached the server.
 */
export function inspectLocalDraftRisk(): LocalDraftRiskSummary {
  const storage = backingStorage();
  if (!storage) return { drafts: 0, queuedItems: 0, total: 0 };
  let drafts = 0;
  let queuedItems = 0;
  for (const key of listKeys(storage)) {
    if (DRAFT_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      if (readStorageRaw(storage, key) !== null) drafts += 1;
      continue;
    }
    const queuePrefix = QUEUE_STORAGE_PREFIXES.find((prefix) => key.startsWith(prefix));
    if (queuePrefix) queuedItems += countQueuedItems(readStorageRaw(storage, key));
  }
  return { drafts, queuedItems, total: drafts + queuedItems };
}

/** Resets workspace-scoped in-memory stores and removes workspace-scoped persistence keys. */
export function resetAllWorkspaceScopedClientState(): void {
  clearRegisteredClientStates("workspace");
  const storage = backingStorage();
  if (!storage) return;
  for (const key of WORKSPACE_SCOPED_UI_STORAGE_KEYS) {
    removeStorageKey(storage, key);
  }
}

/** Resets every identity + workspace store and removes every user-scoped draft/queue/UI key. */
export function clearUserScopedLocalStorage(): void {
  clearRegisteredClientStates();
  const storage = backingStorage();
  if (!storage) return;
  removeStorageKeysByPrefix(storage, [...USER_SCOPED_DRAFT_STORAGE_PREFIXES]);
  removeStorageKeysByPrefix(storage, [...USER_SCOPED_CACHE_STORAGE_PREFIXES]);
  for (const key of USER_SCOPED_UI_STORAGE_KEYS) {
    removeStorageKey(storage, key);
  }
}
