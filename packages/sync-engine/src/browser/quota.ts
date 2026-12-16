export {
  DEFAULT_MAX_WARM_DOCS,
  isQuotaExceededError,
  isReplicaCorruptionError,
  runQuotaDegradationChain,
  type QuotaDegradationDeps,
} from "../core/quota.ts";

export interface PersistentStorageStatus {
  readonly persisted: boolean;
  readonly usageBytes?: number;
  readonly quotaBytes?: number;
}

export async function requestPersistentStorage(): Promise<PersistentStorageStatus> {
  const storage =
    typeof navigator !== "undefined" && "storage" in navigator ? navigator.storage : undefined;
  if (storage === undefined) {
    return { persisted: false };
  }

  let persisted = false;
  if (typeof storage.persist === "function") {
    try {
      persisted = await storage.persist();
    } catch {
      // intentional-fallback: storage.persist() can throw in restricted frames; check persisted().
      persisted = false;
    }
  }
  if (!persisted && typeof storage.persisted === "function") {
    try {
      persisted = await storage.persisted();
    } catch {
      // intentional-fallback: storage.persisted() is unavailable in restricted contexts.
      persisted = false;
    }
  }

  if (typeof storage.estimate === "function") {
    try {
      const estimate = await storage.estimate();
      return {
        persisted,
        ...(typeof estimate.usage === "number" ? { usageBytes: estimate.usage } : {}),
        ...(typeof estimate.quota === "number" ? { quotaBytes: estimate.quota } : {}),
      };
    } catch {
      // intentional-fallback: quota estimation is optional when StorageManager blocks estimate().
    }
  }

  return { persisted };
}
