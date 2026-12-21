import { ignoreExpectedError } from "@inkade/core";
import type { KeyValueStorageLike } from "@inkade/sync-engine/browser";

/** Legacy unscoped root; kept only as the prefix base for scoped keys and for sign-out cleanup. */
export const WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY = "inkade:web:markdown-export-baseline:v1";
export const WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY_PREFIX = `${WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY}:`;

export interface WebMirrorExportBaselineScope {
  readonly namespace?: string | null | undefined;
  readonly workspaceId?: string | null | undefined;
  readonly principalId?: string | null | undefined;
}

export function getWebMirrorExportBaselineNamespaceKey(namespace: string): string {
  return `${WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY_PREFIX}ns:${encodeURIComponent(namespace)}`;
}

/** Resolves the per-identity baseline slot, never returning an unscoped global key. */
export function resolveWebMirrorExportBaselineStorageKey(
  scope?: WebMirrorExportBaselineScope | null,
): string | null {
  const namespace = scope?.namespace?.trim();
  if (namespace) {
    return getWebMirrorExportBaselineNamespaceKey(namespace);
  }
  const workspaceId = scope?.workspaceId?.trim();
  const principalId = scope?.principalId?.trim();
  if (workspaceId || principalId) {
    return `${WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY_PREFIX}ws:${encodeURIComponent(workspaceId || "_")}:actor:${encodeURIComponent(principalId || "_")}`;
  }
  return null;
}

function defaultBaselineStorage(): KeyValueStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch (err) {
    ignoreExpectedError(err, "storage_unavailable");
    return null;
  }
}

/**
 * Copies the raw Markdown export baseline JSON verbatim between storage namespaces without
 * swallowing storage write errors (such as `QuotaExceededError`).
 */
export function copyWebMirrorExportBaselineBetweenNamespaces(
  fromNamespace: string,
  toNamespace: string,
  storage: KeyValueStorageLike | null = defaultBaselineStorage(),
): { readonly copied: boolean; readonly rawValue: string | null } {
  if (!storage || fromNamespace === toNamespace) {
    return { copied: false, rawValue: null };
  }
  const sourceKey = getWebMirrorExportBaselineNamespaceKey(fromNamespace);
  const raw = storage.getItem(sourceKey);
  if (raw === null) {
    return { copied: false, rawValue: null };
  }
  const targetKey = getWebMirrorExportBaselineNamespaceKey(toNamespace);
  storage.setItem(targetKey, raw);
  return { copied: true, rawValue: raw };
}

/**
 * Removes the namespace-scoped Markdown export baseline key without touching sibling namespaces.
 */
export function removeWebMirrorExportBaselineForNamespace(
  namespace: string,
  storage: KeyValueStorageLike | null = defaultBaselineStorage(),
): boolean {
  if (!storage) return false;
  const key = getWebMirrorExportBaselineNamespaceKey(namespace);
  const existed = storage.getItem(key) !== null;
  if (existed) {
    storage.removeItem(key);
  }
  return existed;
}
