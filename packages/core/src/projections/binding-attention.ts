import type { AdeThreadBinding } from "../types/index.ts";
import { ADE_THREAD_STATUSES } from "../types/common.ts";

export type BindingAttentionReason = "stalled" | "stuck" | "quiet";

export interface BindingAttentionItem {
  readonly binding: AdeThreadBinding;
  readonly reason: BindingAttentionReason;
}

const ATTENTION_STALLED_MS = 45 * 60 * 1000;
const ATTENTION_STUCK_MS = 2 * 60 * 60 * 1000;
const ATTENTION_QUIET_MS = 7 * 24 * 60 * 60 * 1000;

/** Derives idle/stalled/stuck attention alerts for non-terminal ADE thread bindings. */
export function deriveBindingAttention(
  bindings: readonly AdeThreadBinding[],
  nowMs: number = Date.now(),
): readonly BindingAttentionItem[] {
  const items: BindingAttentionItem[] = [];
  for (const binding of bindings) {
    if (
      binding.status === ADE_THREAD_STATUSES.byKey.Completed ||
      binding.status === ADE_THREAD_STATUSES.byKey.Archived ||
      binding.status === ADE_THREAD_STATUSES.byKey.Failed ||
      binding.pendingApproval
    ) {
      continue;
    }
    const lastActiveMs = Date.parse(binding.runningSince ?? binding.lastSyncedAt ?? binding.createdAt);
    if (!Number.isFinite(lastActiveMs)) continue;
    const idleMs = nowMs - lastActiveMs;
    if (binding.status === ADE_THREAD_STATUSES.byKey.Running && idleMs >= ATTENTION_STALLED_MS) {
      items.push({ binding, reason: "stalled" });
    } else if (binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput && idleMs >= ATTENTION_STUCK_MS) {
      items.push({ binding, reason: "stuck" });
    } else if (idleMs >= ATTENTION_QUIET_MS) {
      items.push({ binding, reason: "quiet" });
    }
  }
  return items;
}
