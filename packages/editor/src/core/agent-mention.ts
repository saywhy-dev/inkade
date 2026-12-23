import {
  ADE_THREAD_STATUSES,
  asThreadBindingId,
  BRIDGE_SESSION_STATUSES,
  formatHostDisplayName,
  maskMarkdownCodeBlocksAndSpans,
} from "@inkade/core/pure";
import type {
  AdeKind,
  AdeThreadBinding,
  AdeThreadStatus,
  BridgeSessionRecord,
  EntityRef,
  ThreadBindingId,
} from "@inkade/core";
import { ADE_STATUS_META } from "./ade-status.ts";

export const AGENT_MENTION_SYNTAX_REGEX = /@\[([^\]\r\n]+)\]\(binding:([A-Za-z0-9_-]+)\)/g;

export interface ParsedAgentMention {
  readonly raw: string;
  readonly label: string;
  readonly bindingId: ThreadBindingId;
  readonly start: number;
  readonly end: number;
}

export interface AgentMentionCandidate {
  readonly bindingId: ThreadBindingId;
  readonly adeKind: AdeKind;
  readonly label: string;
  readonly status: AdeThreadStatus;
  readonly target: EntityRef;
  readonly externalThreadId: string;
  readonly binding: AdeThreadBinding;
}

export interface AgentMentionTrigger {
  readonly query: string;
  readonly rangeFrom: number;
  readonly rangeTo: number;
}

export interface StructuredCommentMentionOutput {
  readonly bodyMarkdown: string;
  readonly mentionBindingId?: ThreadBindingId | undefined;
  readonly mentionAdeKind?: AdeKind | undefined;
  readonly mentions: readonly ParsedAgentMention[];
}

function sanitizeMentionLabel(rawLabel: string): string {
  const cleaned = rawLabel.replace(/[\r\n[\]]+/g, " ").trim();
  return cleaned || "Agent";
}

export function isBindingActiveForAgentMention(binding: AdeThreadBinding): boolean {
  if (binding.releasedAt !== null) return false;
  return (
    binding.status === ADE_THREAD_STATUSES.byKey.Running ||
    binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput ||
    binding.status === ADE_THREAD_STATUSES.byKey.Queued
  );
}

/**
 * Formats a canonical structured `@agent` mention token: `@[AgentName](binding:bnd_...)`.
 */
export function formatAgentMentionMarkdown(input: {
  readonly label: string;
  readonly bindingId: ThreadBindingId | string;
}): string {
  const safeLabel = sanitizeMentionLabel(input.label);
  const id = String(input.bindingId).trim();
  return `@[${safeLabel}](binding:${id})`;
}

/**
 * Extracts structured `@[AgentName](binding:bnd_...)` mentions from Markdown outside code blocks/spans.
 */
export function extractAgentMentions(bodyMarkdown: string): readonly ParsedAgentMention[] {
  if (!bodyMarkdown.includes("@[")) return [];
  const masked = maskMarkdownCodeBlocksAndSpans(bodyMarkdown);
  AGENT_MENTION_SYNTAX_REGEX.lastIndex = 0;

  const results: ParsedAgentMention[] = [];
  let match: RegExpExecArray | null;
  while ((match = AGENT_MENTION_SYNTAX_REGEX.exec(masked)) !== null) {
    const label = match[1]?.trim();
    const rawBindingId = match[2]?.trim();
    if (!label || !rawBindingId) continue;
    results.push({
      raw: bodyMarkdown.slice(match.index, match.index + match[0].length),
      label,
      bindingId: asThreadBindingId(rawBindingId),
      start: match.index,
      end: match.index + match[0].length,
    });
  }
  return results;
}

/**
 * Filters and ranks active bound Agent threads as structured `@agent` mention candidates.
 */
export function buildAgentMentionCandidates(
  bindings: readonly AdeThreadBinding[],
  query = "",
): readonly AgentMentionCandidate[] {
  const q = query.trim().toLowerCase();
  const candidates: AgentMentionCandidate[] = [];

  for (const binding of bindings) {
    if (!isBindingActiveForAgentMention(binding)) continue;
    const label = binding.title.trim() || formatHostDisplayName(binding.adeKind, binding.adeKind);
    if (q) {
      const haystacks = [
        label.toLowerCase(),
        binding.adeKind.toLowerCase(),
        binding.externalThreadId.toLowerCase(),
        (binding.targetTitle ?? "").toLowerCase(),
      ];
      if (!haystacks.some((h) => h.includes(q))) continue;
    }
    candidates.push({
      bindingId: binding.id,
      adeKind: binding.adeKind,
      label,
      status: binding.status,
      target: binding.target,
      externalThreadId: binding.externalThreadId,
      binding,
    });
  }

  candidates.sort((a, b) => {
    const prioDiff =
      ADE_STATUS_META[a.status].priority - ADE_STATUS_META[b.status].priority;
    if (prioDiff !== 0) return prioDiff;
    return b.binding.lastSyncedAt.localeCompare(a.binding.lastSyncedAt);
  });

  return candidates;
}

/**
 * Detects an active `@query` trigger immediately preceding the cursor in a comment/reply input.
 */
export function detectAgentMentionTrigger(
  text: string,
  cursorPos?: number,
): AgentMentionTrigger | null {
  const safeEnd =
    cursorPos === undefined
      ? text.length
      : Math.max(0, Math.min(cursorPos, text.length));
  const before = text.slice(0, safeEnd);
  const match = /(?:^|\s)(@([^\s@]*))$/.exec(before);
  if (!match?.[1]) return null;
  return {
    query: match[2] ?? "",
    rangeFrom: safeEnd - match[1].length,
    rangeTo: safeEnd,
  };
}

/**
 * Replaces the active `@query` span in `draft` with `@[AgentName](binding:bnd_...) `.
 */
export function applyAgentMentionSelection(params: {
  readonly draft: string;
  readonly trigger: AgentMentionTrigger;
  readonly candidate: Pick<AgentMentionCandidate, "bindingId" | "adeKind" | "label">;
}): {
  readonly nextDraft: string;
  readonly nextCursorPos: number;
  readonly mentionBindingId: ThreadBindingId;
  readonly mentionAdeKind: AdeKind;
} {
  const token = `${formatAgentMentionMarkdown(params.candidate)} `;
  const nextDraft = `${params.draft.slice(0, params.trigger.rangeFrom)}${token}${params.draft.slice(params.trigger.rangeTo)}`;
  return {
    nextDraft,
    nextCursorPos: params.trigger.rangeFrom + token.length,
    mentionBindingId: params.candidate.bindingId,
    mentionAdeKind: params.candidate.adeKind,
  };
}

/**
 * Returns `true` if `bindingId` points to an active, unreleased binding in `bindings`.
 */
export function resolveActiveAgentMentionBindingId(
  bindingId: ThreadBindingId | null | undefined,
  bindings: readonly AdeThreadBinding[],
): ThreadBindingId | null {
  if (!bindingId) return null;
  const found = bindings.find(
    (b) => b.id === bindingId && isBindingActiveForAgentMention(b),
  );
  return found ? found.id : null;
}

/**
 * Returns `true` when at least one genuinely online bridge session can consume events.
 * When `binding` is provided, matches the binding's exact `externalThreadId` (never treating
 * an unrelated session on the same `adeKind` as an online consumer for a bound thread).
 */
export function hasOnlineBridgeConsumer(
  onlineBridgeSessions: readonly BridgeSessionRecord[] | undefined,
  binding?: Pick<AdeThreadBinding, "adeKind" | "externalThreadId"> | null,
): boolean {
  if (!onlineBridgeSessions || onlineBridgeSessions.length === 0) return false;
  const online = onlineBridgeSessions.filter(
    (session) => session.status === BRIDGE_SESSION_STATUSES.byKey.Online,
  );
  if (online.length === 0) return false;
  if (!binding) return true;
  if (binding.externalThreadId) {
    return online.some((session) => session.externalThreadId === binding.externalThreadId);
  }
  return binding.adeKind !== "any" && online.some((session) => session.adeKind === binding.adeKind);
}

/**
 * Returns `true` when at least one genuinely online Bridge session exists (and, when `bindings`
 * is non-empty, matches at least one active binding) for structured `@agent` collaboration.
 */
export function hasActiveAgentSurface(
  bindings?: readonly AdeThreadBinding[],
  onlineBridgeSessions?: readonly BridgeSessionRecord[],
): boolean {
  if (!hasOnlineBridgeConsumer(onlineBridgeSessions)) {
    return false;
  }
  if (bindings && bindings.length > 0) {
    return bindings.some(
      (b) => isBindingActiveForAgentMention(b) && hasOnlineBridgeConsumer(onlineBridgeSessions, b),
    );
  }
  return true;
}

/**
 * Inserts or replaces an `@agent` mention token in `draft` for a selected candidate.
 */
export function applyCandidateMentionToDraft(params: {
  readonly draft: string;
  readonly trigger: AgentMentionTrigger | null;
  readonly candidate: Pick<AgentMentionCandidate, "bindingId" | "adeKind" | "label">;
}): {
  readonly nextDraft: string;
  readonly nextCursorPos: number;
  readonly mentionBindingId: ThreadBindingId;
  readonly mentionAdeKind: AdeKind;
} {
  if (params.trigger) {
    return applyAgentMentionSelection({
      draft: params.draft,
      trigger: params.trigger,
      candidate: params.candidate,
    });
  }
  const prefix = params.draft && !params.draft.endsWith(" ") ? `${params.draft} ` : params.draft;
  const token = `${formatAgentMentionMarkdown(params.candidate)} `;
  const nextDraft = `${prefix}${token}`;
  return {
    nextDraft,
    nextCursorPos: nextDraft.length,
    mentionBindingId: params.candidate.bindingId,
    mentionAdeKind: params.candidate.adeKind,
  };
}

/**
 * Produces structured `@agent` mention output (`{ bodyMarkdown, mentionBindingId?, mentionAdeKind? }`)
 * ready for Wake V2 `comment_mention` dispatch, filtering out stale/released bindings when `bindings`
 * is provided.
 */
export function buildStructuredCommentReplyPayload(params: {
  readonly bodyMarkdown: string;
  readonly selectedBindingId?: ThreadBindingId | null | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
}): StructuredCommentMentionOutput {
  const mentions = extractAgentMentions(params.bodyMarkdown);
  let resolvedId: ThreadBindingId | undefined;
  let matchedBinding: AdeThreadBinding | undefined;

  if (params.bindings) {
    const activeSelected = resolveActiveAgentMentionBindingId(
      params.selectedBindingId,
      params.bindings,
    );
    const activeFromBody = mentions
      .map((mention) => resolveActiveAgentMentionBindingId(mention.bindingId, params.bindings!))
      .find((id): id is ThreadBindingId => id !== null);
    const activeId = activeSelected ?? activeFromBody ?? null;
    if (activeId) {
      resolvedId = activeId;
      matchedBinding = params.bindings.find((b) => b.id === activeId);
    }
  } else {
    resolvedId = params.selectedBindingId ?? mentions[0]?.bindingId;
  }

  return {
    bodyMarkdown: params.bodyMarkdown,
    ...(resolvedId ? { mentionBindingId: resolvedId } : {}),
    ...(matchedBinding ? { mentionAdeKind: matchedBinding.adeKind } : {}),
    mentions,
  };
}
