import type {
  AgentSteeringMode,
  DocumentId,
  OutlineNodeId,
  ThreadBindingId,
} from "@inkade/core";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";

interface DailyDialogTargetsState {
  readonly dispatchTarget: DispatchAdeTarget | null;
  readonly quotingDocId: DocumentId | null;
  readonly schedulePopoverTaskId: OutlineNodeId | null;
}

interface DailySteeringUiState {
  readonly draftById: Readonly<Record<ThreadBindingId, string>>;
  readonly modeById: Readonly<Record<ThreadBindingId, AgentSteeringMode>>;
  readonly recentApprovalIds: ReadonlySet<ThreadBindingId>;
}

interface DailyRolloverDismissState {
  readonly extraDatesById: Map<DocumentId, string>;
  readonly dismissedRolloverDocIds: Set<DocumentId>;
  readonly dismissedTemplateDocIds: Set<DocumentId>;
}

function applyUpdater<T>(updater: React.SetStateAction<T>, prev: T): T {
  return typeof updater === "function" ? (updater as (val: T) => T)(prev) : updater;
}

export function useDailyInteractionState() {
  const [dialogs, setDialogs] = useState<DailyDialogTargetsState>({
    dispatchTarget: null,
    quotingDocId: null,
    schedulePopoverTaskId: null,
  });

  const [steering, setSteering] = useState<DailySteeringUiState>({
    draftById: {},
    modeById: {},
    recentApprovalIds: new Set(),
  });

  const [rolloverState, setRolloverState] = useState<DailyRolloverDismissState>(() => ({
    extraDatesById: new Map(),
    dismissedRolloverDocIds: new Set(),
    dismissedTemplateDocIds: new Set(),
  }));

  const [serendipitySeedOffset, setSerendipitySeedOffset] = useState(0);

  const setDispatchTarget = useCallback(
    (u: React.SetStateAction<DispatchAdeTarget | null>) =>
      setDialogs((p) => ({ ...p, dispatchTarget: applyUpdater(u, p.dispatchTarget) })),
    [],
  );
  const setQuotingDocId = useCallback(
    (u: React.SetStateAction<DocumentId | null>) =>
      setDialogs((p) => ({ ...p, quotingDocId: applyUpdater(u, p.quotingDocId) })),
    [],
  );
  const setSchedulePopoverTaskId = useCallback(
    (u: React.SetStateAction<OutlineNodeId | null>) =>
      setDialogs((p) => ({ ...p, schedulePopoverTaskId: applyUpdater(u, p.schedulePopoverTaskId) })),
    [],
  );

  const setSteeringDraftById = useCallback(
    (u: React.SetStateAction<Readonly<Record<ThreadBindingId, string>>>) =>
      setSteering((p) => ({ ...p, draftById: applyUpdater(u, p.draftById) })),
    [],
  );
  const setSteeringModeById = useCallback(
    (u: React.SetStateAction<Readonly<Record<ThreadBindingId, AgentSteeringMode>>>) =>
      setSteering((p) => ({ ...p, modeById: applyUpdater(u, p.modeById) })),
    [],
  );
  const setRecentApprovalIds = useCallback(
    (u: React.SetStateAction<ReadonlySet<ThreadBindingId>>) =>
      setSteering((p) => ({ ...p, recentApprovalIds: applyUpdater(u, p.recentApprovalIds) })),
    [],
  );

  const setExtraRolloverDatesById = useCallback(
    (u: React.SetStateAction<Map<DocumentId, string>>) =>
      setRolloverState((p) => ({ ...p, extraDatesById: applyUpdater(u, p.extraDatesById) })),
    [],
  );
  const setDismissedRolloverDocIds = useCallback(
    (u: React.SetStateAction<Set<DocumentId>>) =>
      setRolloverState((p) => ({ ...p, dismissedRolloverDocIds: applyUpdater(u, p.dismissedRolloverDocIds) })),
    [],
  );
  const setDismissedTemplateDocIds = useCallback(
    (u: React.SetStateAction<Set<DocumentId>>) =>
      setRolloverState((p) => ({ ...p, dismissedTemplateDocIds: applyUpdater(u, p.dismissedTemplateDocIds) })),
    [],
  );

  // Stable identity so `{...interactions}` spreads stop invalidating downstream memos/effects.
  return useMemo(
    () => ({
      dispatchTarget: dialogs.dispatchTarget,
      setDispatchTarget,
      quotingDocId: dialogs.quotingDocId,
      setQuotingDocId,
      schedulePopoverTaskId: dialogs.schedulePopoverTaskId,
      setSchedulePopoverTaskId,
      steeringDraftById: steering.draftById,
      setSteeringDraftById,
      steeringModeById: steering.modeById,
      setSteeringModeById,
      recentApprovalIds: steering.recentApprovalIds,
      setRecentApprovalIds,
      extraRolloverDatesById: rolloverState.extraDatesById,
      setExtraRolloverDatesById,
      dismissedRolloverDocIds: rolloverState.dismissedRolloverDocIds,
      setDismissedRolloverDocIds,
      dismissedTemplateDocIds: rolloverState.dismissedTemplateDocIds,
      setDismissedTemplateDocIds,
      serendipitySeedOffset,
      setSerendipitySeedOffset,
    }),
    [
      dialogs,
      steering,
      rolloverState,
      serendipitySeedOffset,
      setDispatchTarget,
      setQuotingDocId,
      setSchedulePopoverTaskId,
      setSteeringDraftById,
      setSteeringModeById,
      setRecentApprovalIds,
      setExtraRolloverDatesById,
      setDismissedRolloverDocIds,
      setDismissedTemplateDocIds,
    ],
  );
}
