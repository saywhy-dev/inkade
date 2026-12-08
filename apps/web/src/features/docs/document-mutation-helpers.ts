import {
  normalizeTagKey,
  stripLeadingDuplicateTitle,
  type BatchOutlineNodesResult,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, type InkadeClient } from "@inkade/sdk";
import { isOfflineOrNetworkFailure } from "@inkade/sdk/react";
import type { SyncEngine } from "@inkade/sync-engine";
import { runDailyOutlineBatchWithRecovery } from "../shell/daily-studio.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

export function isSyncOfflineNow(engine: SyncEngine | null | undefined): boolean {
  return (
    Boolean(engine && engine.getState().online === false) ||
    (typeof navigator !== "undefined" && navigator.onLine === false)
  );
}

export async function runOnlineWithLocalFirstFallback<T>({
  engine,
  runOnline,
  runLocalFirst,
}: {
  readonly engine: SyncEngine | null | undefined;
  readonly runOnline: () => Promise<T>;
  readonly runLocalFirst: () => Promise<T | null>;
}): Promise<T> {
  if (isSyncOfflineNow(engine) && engine) {
    const queued = await runLocalFirst();
    if (queued !== null) return queued;
  }
  try {
    return await runOnline();
  } catch (err) {
    if (engine && isOfflineOrNetworkFailure(err, engine)) {
      const queued = await runLocalFirst();
      if (queued !== null) return queued;
    }
    throw err;
  }
}

export function buildPropertiesPatch(
  prevProps: Readonly<Record<string, unknown>> | null | undefined,
  nextProps: Readonly<Record<string, unknown>> | null,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(prevProps ?? {})) {
    if (!nextProps || !(key in nextProps) || nextProps[key] === null || nextProps[key] === undefined) {
      patch[key] = null;
    }
  }
  if (nextProps) {
    for (const [key, value] of Object.entries(nextProps)) {
      patch[key] = value;
    }
  }
  return patch;
}

export function buildTagsDiffPatch(
  prevTags: readonly string[],
  nextTags: readonly string[],
): { readonly addTags?: readonly string[] | undefined; readonly removeTags?: readonly string[] | undefined } {
  const prevKeys = new Set(prevTags.map(normalizeTagKey));
  const nextKeys = new Set(nextTags.map(normalizeTagKey));
  const addTags = nextTags.filter((tag) => !prevKeys.has(normalizeTagKey(tag)));
  const removeTags = prevTags.filter((tag) => !nextKeys.has(normalizeTagKey(tag)));
  return {
    ...(addTags.length > 0 ? { addTags } : {}),
    ...(removeTags.length > 0 ? { removeTags } : {}),
  };
}

export async function saveDocumentContentWithConflictHeal({
  client,
  engine,
  payload,
  runLocalFirst,
  conflictLatestDocMap,
}: {
  readonly client: InkadeClient;
  readonly engine: SyncEngine | null | undefined;
  readonly payload: {
    readonly targetDocId: DocumentId;
    readonly markdown: string;
    readonly expectedVersion: number;
  };
  readonly runLocalFirst: () => Promise<DocumentRecord | null>;
  readonly conflictLatestDocMap: WeakMap<object, DocumentRecord>;
}): Promise<DocumentRecord> {
  if (isSyncOfflineNow(engine) && engine) {
    const queued = await runLocalFirst();
    if (queued) return queued;
  }
  try {
    return await client.documents.update(payload.targetDocId, {
      contentMarkdown: payload.markdown,
      expectedVersion: payload.expectedVersion,
    });
  } catch (err) {
    if (engine && isOfflineOrNetworkFailure(err, engine)) {
      const queued = await runLocalFirst();
      if (queued) return queued;
    }
    if (err instanceof InkadeApiError && (err.status === 409 || err.code === "VERSION_CONFLICT")) {
      const latest = await client.documents.get(payload.targetDocId).catch(() => null);
      if (latest) {
        const normalizedLatest = stripLeadingDuplicateTitle(latest.contentMarkdown, latest.title);
        if (latest.contentMarkdown === payload.markdown || normalizedLatest === payload.markdown) {
          return latest;
        }
        if (typeof err === "object" && err !== null) conflictLatestDocMap.set(err, latest);
      }
    }
    throw err;
  }
}

export function runDocOutlineBatch(options: {
  readonly execute: () => Promise<BatchOutlineNodesResult>;
  readonly applyNodesToCache: (nodes: readonly OutlineNode[]) => void;
  readonly onFullFailureInvalidate: () => void;
  readonly onPartialOrSuccessInvalidate?: () => void;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}): Promise<BatchOutlineNodesResult | void> {
  return runDailyOutlineBatchWithRecovery({
    ...options,
    onErrorToast: (message, err) => inkadeNotifier.error(message, err),
  });
}
