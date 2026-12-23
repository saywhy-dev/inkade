"use client";

import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  ThreadBindingId,
} from "@inkade/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  applyCandidateMentionToDraft,
  buildAgentMentionCandidates,
  buildStructuredCommentReplyPayload,
  detectAgentMentionTrigger,
  hasActiveAgentSurface,
  hasOnlineBridgeConsumer,
  resolveActiveAgentMentionBindingId,
  type AgentMentionCandidate,
  type AgentMentionTrigger,
  type StructuredCommentMentionOutput,
} from "./agent-mention.ts";

const EMPTY_BINDINGS: readonly AdeThreadBinding[] = [];
const EMPTY_BRIDGE_SESSIONS: readonly BridgeSessionRecord[] = [];

export interface UseAgentMentionComposerOptions {
  readonly draft: string;
  readonly onDraftChange: (nextDraft: string) => void;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly onlineBridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly initialBindingId?: ThreadBindingId | null | undefined;
}

export interface AgentMentionComposerState {
  readonly mentionCandidates: readonly AgentMentionCandidate[];
  readonly filteredMentionCandidates: readonly AgentMentionCandidate[];
  readonly activeTrigger: AgentMentionTrigger | null;
  readonly selectedMentionBindingId: ThreadBindingId | null;
  readonly setSelectedMentionBindingId: (bindingId: ThreadBindingId | null) => void;
  readonly selectedMentionCandidate: AgentMentionCandidate | null;
  readonly structuredPayload: StructuredCommentMentionOutput;
  readonly mentionPickerOpen: boolean;
  readonly setMentionPickerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly showMentionMenu: boolean;
  readonly hasAgentSurface: boolean;
  readonly handleSelectMentionCandidate: (candidate: AgentMentionCandidate) => void;
  readonly clearMentionSelection: () => void;
}

/**
 * Shared stateful controller for structured `@agent` mentions across Marginalia replies,
 * track-changes rework inputs, selection notes, document discussions, and task comments.
 * Automatically clears stale `selectedMentionBindingId` values once a binding becomes inactive
 * or released, and reports `hasAgentSurface` for neutral idle placeholders.
 */
export function useAgentMentionComposer({
  draft,
  onDraftChange,
  bindings = EMPTY_BINDINGS,
  onlineBridgeSessions = EMPTY_BRIDGE_SESSIONS,
  initialBindingId = null,
}: UseAgentMentionComposerOptions): AgentMentionComposerState {
  const onlineBindings = useMemo(
    () => bindings.filter((b) => hasOnlineBridgeConsumer(onlineBridgeSessions, b)),
    [bindings, onlineBridgeSessions],
  );
  const [selectedMentionBindingId, setSelectedMentionBindingId] = useState<ThreadBindingId | null>(
    () => resolveActiveAgentMentionBindingId(initialBindingId, onlineBindings),
  );
  const [mentionPickerOpen, setMentionPickerOpen] = useState(false);

  const mentionCandidates = useMemo(
    () => buildAgentMentionCandidates(onlineBindings),
    [onlineBindings],
  );
  const activeTrigger = useMemo(() => detectAgentMentionTrigger(draft), [draft]);
  const filteredMentionCandidates = useMemo(
    () =>
      activeTrigger
        ? buildAgentMentionCandidates(onlineBindings, activeTrigger.query)
        : mentionCandidates,
    [activeTrigger, mentionCandidates, onlineBindings],
  );
  const validSelectedBindingId = useMemo(
    () => resolveActiveAgentMentionBindingId(selectedMentionBindingId, onlineBindings),
    [onlineBindings, selectedMentionBindingId],
  );

  // Auto-clear stale selected bindings whenever a bound session ends, cancels, or releases.
  useEffect(() => {
    if (selectedMentionBindingId !== null && validSelectedBindingId === null) {
      setSelectedMentionBindingId(null);
    }
  }, [selectedMentionBindingId, validSelectedBindingId]);

  const structuredPayload = useMemo(
    () =>
      buildStructuredCommentReplyPayload({
        bodyMarkdown: draft,
        selectedBindingId: validSelectedBindingId,
        bindings: onlineBindings,
      }),
    [draft, onlineBindings, validSelectedBindingId],
  );

  const selectedMentionCandidate = useMemo(
    () =>
      structuredPayload.mentionBindingId
        ? mentionCandidates.find((c) => c.bindingId === structuredPayload.mentionBindingId) ?? null
        : null,
    [mentionCandidates, structuredPayload.mentionBindingId],
  );

  const hasAgentSurface = useMemo(
    () => hasActiveAgentSurface(bindings, onlineBridgeSessions),
    [bindings, onlineBridgeSessions],
  );

  const showMentionMenu =
    (Boolean(activeTrigger) && mentionCandidates.length > 0) || mentionPickerOpen;

  const handleSelectMentionCandidate = useCallback(
    (candidate: AgentMentionCandidate): void => {
      const applied = applyCandidateMentionToDraft({
        draft,
        trigger: activeTrigger,
        candidate,
      });
      onDraftChange(applied.nextDraft);
      setSelectedMentionBindingId(applied.mentionBindingId);
      setMentionPickerOpen(false);
    },
    [activeTrigger, draft, onDraftChange],
  );

  const clearMentionSelection = useCallback((): void => {
    setSelectedMentionBindingId(null);
    setMentionPickerOpen(false);
  }, []);

  return {
    mentionCandidates,
    filteredMentionCandidates,
    activeTrigger,
    selectedMentionBindingId: validSelectedBindingId,
    setSelectedMentionBindingId,
    selectedMentionCandidate,
    structuredPayload,
    mentionPickerOpen,
    setMentionPickerOpen,
    showMentionMenu,
    hasAgentSurface,
    handleSelectMentionCandidate,
    clearMentionSelection,
  };
}
