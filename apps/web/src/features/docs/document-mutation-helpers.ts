import {
  stripLeadingDuplicateTitle,
  type BatchOutlineNodesResult,
  type DocumentId,
  type DocumentRecord,
  type OutlineNode,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, type InkadeClient } from "@inkade/sdk";
import { isOfflineOrNetworkFailure } from "@inkade/client-runtime";
import type { SyncEngine } from "@inkade/sync-engine";
import { runDailyOutlineBatchWithRecovery } from "../shell/daily-studio.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { isSyncOfflineNow } from "../shared/mutation-helpers.ts";

function isPushBusy(state: { readonly inFlightCount: number; readonly phase: string }): boolean {
  return state.inFlightCount > 0 || state.phase === "syncing";
}

async function waitForInFlightSyncPush(
  engine: SyncEngine | null | undefined,
  timeoutMs = 5_000,
): Promise<void> {
  if (!engine || typeof engine.getState !== "function" || typeof engine.subscribe !== "function") {
    return;
  }
  if (!isPushBusy(engine.getState())) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const unsubscribe = engine.subscribe((next) => {
      if (!isPushBusy(next)) {
        finish();
      }
    });
    const timer = setTimeout(finish, timeoutMs);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      timer.unref();
    }
    if (!isPushBusy(engine.getState())) {
      finish();
    }
  });
}

function isSameNormalizedMarkdown(a: string, b: string, docTitle: string): boolean {
  if (a === b) return true;
  return stripLeadingDuplicateTitle(a, docTitle) === stripLeadingDuplicateTitle(b, docTitle);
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
    readonly baseCleanMarkdown?: string | undefined;
  };
  readonly runLocalFirst: () => Promise<DocumentRecord | null>;
  readonly conflictLatestDocMap: WeakMap<object, DocumentRecord>;
}): Promise<DocumentRecord> {
  if (isSyncOfflineNow(engine) && engine) {
    const queued = await runLocalFirst();
    if (queued) return queued;
  }
  // Serialize direct REST PATCH behind any in-flight SyncEngine push to avoid self-409 races.
  await waitForInFlightSyncPush(engine);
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
        if (isSameNormalizedMarkdown(latest.contentMarkdown, payload.markdown, latest.title)) {
          return latest;
        }
        if (
          payload.baseCleanMarkdown !== undefined &&
          isSameNormalizedMarkdown(latest.contentMarkdown, payload.baseCleanMarkdown, latest.title)
        ) {
          return await client.documents.update(payload.targetDocId, {
            contentMarkdown: payload.markdown,
            expectedVersion: latest.version,
          });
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
