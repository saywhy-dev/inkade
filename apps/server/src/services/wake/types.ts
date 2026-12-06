import type {
  AdeKind,
  DocumentId,
  HighlightId,
  OutlineNodeId,
  ThreadBindingId,
  WakeReason,
  WakeSenderKind,
  WorkspaceId,
} from "@inkade/core";
import type {
  DocumentRepo,
  SpaceRepo,
  ThreadBindingRepo,
  TransactionRunner,
  WakeRepo,
} from "@inkade/db";

export const WAKE_COALESCE_WINDOW_MS = 1_500;
export const WAKE_RATE_LIMIT_MAX_PER_MIN = 20;
export const WAKE_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_WAIT_TIMEOUT_MS = 25_000;
export const MAX_WAIT_TIMEOUT_MS = 30_000;
export const WAKE_PENDING_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Per-poll sweep budget for dead queue entries, so cleanup never spikes one poll. */
export const WAKE_TRASHED_SWEEP_LIMIT = 200;
/** Bridge sessions keep their owning token in `capabilities` so wakes can be addressed to it. */
export const BRIDGE_TOKEN_CAPABILITY_KEY = "inkadeTokenId";

export interface WakeServiceRepos {
  readonly tx: TransactionRunner;
  readonly threadBindingRepo: ThreadBindingRepo;
  readonly wakeRepo: WakeRepo;
  readonly documentRepo: DocumentRepo;
  readonly spaceRepo: SpaceRepo;
}

export interface EnqueueWakeInput {
  readonly documentId: DocumentId;
  readonly bindingId?: ThreadBindingId | null | undefined;
  readonly bridgeSessionId?: string | null | undefined;
  readonly targetAdeKind?: AdeKind | null | undefined;
  readonly targetExternalThreadId?: string | null | undefined;
  readonly targetWorkspacePath?: string | null | undefined;
  readonly nodeId?: OutlineNodeId | null | undefined;
  readonly highlightId?: HighlightId | null | undefined;
  readonly reason: WakeReason;
  readonly senderKind?: WakeSenderKind | undefined;
  readonly senderName?: string | undefined;
  readonly summary: string;
  readonly messageText: string;
}

const FEEDBACK_START_TAG = "<inkade_wake_feedback>\n";
const FEEDBACK_END_TAG = "\n</inkade_wake_feedback>";

export function extractWakeFeedbackBody(formattedPromptText: string): string {
  const startIdx = formattedPromptText.indexOf(FEEDBACK_START_TAG);
  const endIdx = formattedPromptText.lastIndexOf(FEEDBACK_END_TAG);
  if (startIdx >= 0 && endIdx > startIdx) {
    return formattedPromptText
      .slice(startIdx + FEEDBACK_START_TAG.length, endIdx)
      .replace(/&lt;(\/?inkade_wake_feedback)(?=[\s>/])/gi, "<$1");
  }
  return formattedPromptText;
}

export function readHeaderValue(
  headers: Headers | Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(name) ?? undefined;
  }
  const record = headers as Readonly<Record<string, string | undefined>>;
  return record[name] ?? record[name.toLowerCase()];
}

export function buildWakeRateLimitKey(
  workspaceId: WorkspaceId,
  bindingId: ThreadBindingId | string | null | undefined,
  documentId: DocumentId,
): string {
  return bindingId ? `${workspaceId}:bnd:${bindingId}` : `${workspaceId}:doc:${documentId}`;
}
