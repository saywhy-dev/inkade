import { ADE_THREAD_STATUSES, resolveInboxSpaceId, BRIEFING_RUN_STATUSES } from "@inkade/core";
import { buildUnifiedInboxEntries, reconcileUnreadDigestCount } from "./inbox-engine.ts";
import {
  useInkadeBriefingRuns,
  useInkadeDocuments,
  useInkadeSpaces,
  useInkadeWorkspaceSummary,
} from "@inkade/client-runtime";
import { useMemo } from "react";
import { useWorkspaceThreadBindings } from "../../lib/useWorkspaceThreadBindings.ts";
import { useInboxLocalState } from "./inbox-local-state.ts";

export interface UnifiedWorkspaceBadges {
  readonly inboxExceptionsCount: number;
  readonly waitingThreadsCount: number;
  readonly failedThreadsCount: number;
  readonly runningThreadsCount: number;
  readonly attentionThreadsCount: number;
  readonly totalUnreadDigestCount: number;
  readonly isLoading: boolean;
}

/**
 * Single source of truth for workspace navigation badges (Sidebar, TopHeaderBar, MobileNavChrome).
 * Combines TanStack Query shared caches with client-side Inbox local snooze/unread state so all
 * chrome surfaces display identical counts and zero stale split numbers.
 */
export function useUnifiedWorkspaceBadges(): UnifiedWorkspaceBadges {
  const summaryQuery = useInkadeWorkspaceSummary();
  const spacesQuery = useInkadeSpaces();
  const docsQuery = useInkadeDocuments({ limit: 300 });
  const bindingsQuery = useWorkspaceThreadBindings({});
  const briefingRunsQuery = useInkadeBriefingRuns({
    status: BRIEFING_RUN_STATUSES.byKey.Failed,
    undismissedOnly: true,
    limit: 50,
  });
  const inboxLocalState = useInboxLocalState();

  return useMemo<UnifiedWorkspaceBadges>(() => {
    const spaces = spacesQuery.data ?? [];
    const docs = docsQuery.data ?? [];
    const bindings = bindingsQuery.data ?? [];
    const briefingRuns = briefingRunsQuery.data ?? [];
    const summary = summaryQuery.data;

    const inboxSpaceId = resolveInboxSpaceId(spaces);
    const inboxResult = buildUnifiedInboxEntries({
      docs,
      bindings,
      briefingRuns,
      inboxSpaceId,
      bindingSnoozeMap: inboxLocalState.snoozeMap,
      bindingUnreadMap: inboxLocalState.unreadMap,
    });

    const hasBindingsLoaded = bindingsQuery.data !== undefined;
    const hasDocsLoaded = docsQuery.data !== undefined;

    let runningThreadsCount = 0;
    let failedThreadsCount = 0;
    let waitingThreadsCount = 0;
    let attentionThreadsCount = 0;

    if (hasBindingsLoaded) {
      for (const binding of bindings) {
        const hasPendingApproval = Boolean(
          binding.pendingApproval && binding.pendingApproval.decision == null,
        );
        if (binding.status === ADE_THREAD_STATUSES.byKey.Running || binding.status === ADE_THREAD_STATUSES.byKey.Queued) {
          runningThreadsCount++;
        }
        if (binding.status === ADE_THREAD_STATUSES.byKey.Failed) {
          failedThreadsCount++;
        }
        if (binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput || hasPendingApproval) {
          waitingThreadsCount++;
        }
        if (
          binding.status === ADE_THREAD_STATUSES.byKey.WaitingInput ||
          binding.status === ADE_THREAD_STATUSES.byKey.Failed ||
          hasPendingApproval ||
          binding.unreadResult
        ) {
          attentionThreadsCount++;
        }
      }
    } else if (summary) {
      runningThreadsCount = summary.runningThreadsCount;
      failedThreadsCount = summary.failedThreadsCount;
      waitingThreadsCount = summary.waitingThreadsCount;
      attentionThreadsCount = summary.attentionThreadsCount;
    }

    const inboxExceptionsCount =
      hasDocsLoaded || hasBindingsLoaded
        ? inboxResult.counts.exceptions
        : (summary?.failedBriefingsCount ?? 0);

    // Same reconciliation the Inbox tab uses: a digest outside the loaded 300-document page is
    // invisible to the client model, so the sidebar badge must not disagree with the Inbox tab.
    const totalUnreadDigestCount = reconcileUnreadDigestCount({
      rawDigestCount: inboxResult.counts.digest,
      snoozedDigestCount: inboxResult.snoozed.filter((item) => item.kind === "digest").length,
      serverUnreadDigest: summary?.unreadDigestDocsCount,
    });

    return {
      inboxExceptionsCount,
      waitingThreadsCount,
      failedThreadsCount,
      runningThreadsCount,
      attentionThreadsCount,
      totalUnreadDigestCount,
      isLoading:
        summaryQuery.isLoading ||
        docsQuery.isLoading ||
        bindingsQuery.isLoading,
    };
  }, [
    bindingsQuery.data,
    bindingsQuery.isLoading,
    briefingRunsQuery.data,
    docsQuery.data,
    docsQuery.isLoading,
    inboxLocalState.snoozeMap,
    inboxLocalState.unreadMap,
    spacesQuery.data,
    summaryQuery.data,
    summaryQuery.isLoading,
  ]);
}
