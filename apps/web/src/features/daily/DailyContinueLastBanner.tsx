import { DAILY_VIEW_MODES, DOCUMENT_KINDS, type OutlineNodeId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeDocument, useInkadeOutlineNodes } from "@inkade/client-runtime";
import { Button } from "@inkade/ui";
import { ArrowRightIcon, ClockIcon } from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  clearContinueLastOutline,
  dismissContinueLastOutlineForDate,
  readContinueLastOutline,
  type ContinueLastOutlineRecord,
} from "../../lib/continue-last-storage.ts";
import { resolveWebContinueLastIdentity } from "../../lib/continue-last-record.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import type { DailyWorkspaceState } from "./useDailyWorkspace.ts";

function findLiveNode(
  nodes: readonly { readonly id: OutlineNodeId; readonly deletedAt: string | null }[],
  nodeId: OutlineNodeId,
): boolean {
  return nodes.some((node) => node.id === nodeId && node.deletedAt === null);
}

export function DailyContinueLastBanner({
  state,
}: {
  readonly state: DailyWorkspaceState;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const identity = useMemo(
    () =>
      resolveWebContinueLastIdentity({
        client,
        queryClient,
        whoami: state.whoamiQuery.data,
      }),
    [client, queryClient, state.whoamiQuery.data],
  );
  const [record, setRecord] = useState<ContinueLastOutlineRecord | null>(() =>
    identity ? readContinueLastOutline(identity) : null,
  );

  useEffect(() => {
    setRecord(identity ? readContinueLastOutline(identity) : null);
  }, [identity]);

  const todayDate = state.todayStr;
  const candidate = record && record.dismissedDate !== todayDate ? record : null;
  const visibleOnToday = state.isToday && !state.isReadOnly;
  const docQuery = useInkadeDocument(candidate?.docId, {
    enabled: Boolean(candidate) && visibleOnToday,
  });
  const isCurrentDailyDoc = Boolean(candidate && candidate.docId === state.dailyDoc?.id);
  const outlineNodesQuery = useInkadeOutlineNodes(candidate?.docId, {
    enabled: Boolean(candidate) && visibleOnToday && !isCurrentDailyDoc,
  });

  const doc = docQuery.data;
  const validDoc =
    candidate && doc && doc.kind === DOCUMENT_KINDS.byKey.Outline && doc.trashedAt === null ? doc : null;

  const handleDismiss = useCallback(() => {
    if (!identity) return;
    dismissContinueLastOutlineForDate(identity, todayDate);
    setRecord(readContinueLastOutline(identity));
  }, [identity, todayDate]);

  const handleClear = useCallback(() => {
    if (!identity) return;
    clearContinueLastOutline(identity);
    setRecord(null);
  }, [identity]);

  const handleContinue = useCallback(() => {
    if (!candidate || !validDoc || !identity) return;
    const currentNodes = isCurrentDailyDoc ? state.nodes : (outlineNodesQuery.data ?? []);
    const nodesChecked = isCurrentDailyDoc || outlineNodesQuery.data !== undefined;
    if (nodesChecked && !findLiveNode(currentNodes, candidate.nodeId)) {
      state.navigation.openDocument(candidate.docId);
      inkadeNotifier.info(t("daily.continueLastNodeMissing"));
      return;
    }
    if (isCurrentDailyDoc) {
      if (state.viewMode === DAILY_VIEW_MODES.byKey.Tasks) state.setViewMode(DAILY_VIEW_MODES.byKey.Outline);
      state.setHighlightedNodeId(candidate.nodeId);
      return;
    }
    state.navigation.openDocument(candidate.docId, { nodeId: candidate.nodeId });
  }, [
    candidate,
    identity,
    isCurrentDailyDoc,
    outlineNodesQuery.data,
    state,
    t,
    validDoc,
  ]);

  if (!visibleOnToday || !candidate || !validDoc || !identity) return null;
  const title = validDoc.title.trim() || t("common.untitled");
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs"
      data-testid="daily-continue-last-banner"
    >
      <div className="flex min-w-0 items-center gap-2">
        <ClockIcon className="size-3.5 shrink-0 text-primary" />
        <span className="shrink-0 text-muted-foreground">{t("daily.continueLastPrompt")}</span>
        <span className="truncate font-medium text-foreground" data-testid="daily-continue-last-title">
          {title}
        </span>
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          data-testid="daily-continue-last-open"
          onClick={handleContinue}
          size="xs"
          variant="secondary"
        >
          <ArrowRightIcon />
          <span>{t("daily.continueLastOpen")}</span>
        </Button>
        <Button
          data-testid="daily-continue-last-dismiss"
          onClick={handleDismiss}
          size="xs"
          variant="ghost"
        >
          {t("daily.continueLastDismissToday")}
        </Button>
        <Button
          data-testid="daily-continue-last-clear"
          onClick={handleClear}
          size="xs"
          variant="ghost"
        >
          {t("daily.continueLastClear")}
        </Button>
      </div>
    </div>
  );
}
