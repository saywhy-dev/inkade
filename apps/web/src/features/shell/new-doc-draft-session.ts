import { readStorageString, removeStorageKey, writeStorageString } from "../../lib/storage.ts";
import { createRandomId } from "../../lib/random-id.ts";

const DRAFT_STORAGE_PREFIX = "inkade:new-doc-draft:v1:";
const ACTIVE_DRAFT_KEY_PREFIX = "inkade:new-doc-draft-active:v1:";
const CREATE_STARTED_PREFIX = "inkade:new-doc-draft-create-started:v1:";

export function draftStorageKey(workspaceScope: string, draftKey: string): string {
  return `${DRAFT_STORAGE_PREFIX}${workspaceScope}:${draftKey}`;
}

function activeDraftKeyStorageKey(workspaceScope: string): string {
  return `${ACTIVE_DRAFT_KEY_PREFIX}${workspaceScope}`;
}

function createStartedStorageKey(workspaceScope: string, draftKey: string): string {
  return `${CREATE_STARTED_PREFIX}${workspaceScope}:${draftKey}`;
}

/** Stable server idempotency key for a single new-document draft session. */
export function createDocumentIdempotencyKey(draftKey: string): string {
  return `draft_${draftKey}`;
}

/** Generates a fresh per-session draft key; never reuses the historical global `"default"` key. */
function createFreshNewDocDraftKey(): string {
  return createRandomId("draft");
}

/** True once a create for this draft has been dispatched (the response may have been lost). */
export function hasNewDocDraftCreateStarted(workspaceScope: string, draftKey: string): boolean {
  if (typeof window === "undefined") return false;
  return readStorageString(window.localStorage, createStartedStorageKey(workspaceScope, draftKey)) !== null;
}

export function markNewDocDraftCreateStarted(workspaceScope: string, draftKey: string): void {
  if (typeof window === "undefined") return;
  writeStorageString(
    window.localStorage,
    createStartedStorageKey(workspaceScope, draftKey),
    new Date().toISOString(),
  );
}

export function clearNewDocDraftCreateStarted(workspaceScope: string, draftKey: string): void {
  if (typeof window === "undefined") return;
  removeStorageKey(window.localStorage, createStartedStorageKey(workspaceScope, draftKey));
}

/** Clears the persisted active draft key only when it still points to the finished `draftKey`. */
export function clearActiveNewDocDraftKey(workspaceScope: string, draftKey: string): void {
  if (typeof window === "undefined") return;
  const activeStorageKey = activeDraftKeyStorageKey(workspaceScope);
  const current = readStorageString(window.localStorage, activeStorageKey)?.trim();
  if (current === draftKey) {
    removeStorageKey(window.localStorage, activeStorageKey);
  }
}

/**
 * Resolves the draft key for `/docs/new`: explicit URL draft keys win; otherwise the same tab keeps
 * its current key across reloads UNTIL a create has started, at which point the draft is treated as
 * consumed and a brand-new key is issued. This prevents a stale `new-doc-draft` from resurrecting
 * and being merged into the next new document after a lost create response.
 */
export function resolveActiveNewDocDraftKey(
  workspaceScope: string,
  explicitDraftKey?: string,
): string {
  const explicit = explicitDraftKey?.trim();
  if (explicit) return explicit;
  if (typeof window === "undefined") return createFreshNewDocDraftKey();

  const activeStorageKey = activeDraftKeyStorageKey(workspaceScope);
  const active = readStorageString(window.localStorage, activeStorageKey)?.trim();
  if (active && !hasNewDocDraftCreateStarted(workspaceScope, active)) return active;
  if (active) {
    removeStorageKey(window.localStorage, draftStorageKey(workspaceScope, active));
    clearNewDocDraftCreateStarted(workspaceScope, active);
  }
  const fresh = createFreshNewDocDraftKey();
  writeStorageString(window.localStorage, activeStorageKey, fresh);
  return fresh;
}
