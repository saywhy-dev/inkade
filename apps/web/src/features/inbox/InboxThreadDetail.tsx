import type {
  AdeThreadBinding,
  AgentApprovalDecision,
  AgentSteeringMode,
  BridgeSessionRecord,
  BriefingJobId,
  BriefingRunId,
  DocumentId,
  DocumentSummary,
  ThreadBindingId,
} from "@inkade/core";
import type React from "react";
import { InboxBindingOutcomeView } from "./InboxBindingOutcomeView.tsx";
import { InboxBlockingQuestionView } from "./InboxBlockingQuestionView.tsx";
import { InboxBriefingFailedView } from "./InboxBriefingFailedView.tsx";
import { InboxConflictView } from "./InboxConflictView.tsx";
import {
  resolveBindingTargetDoc,
  getConflictDocumentId,
  type InboxDocumentOpenOptions,
} from "./inbox-binding-helpers.ts";
import type { ExceptionInboxEntry } from "./inbox-kind-registry.ts";

export interface InboxThreadDetailProps {
  readonly item: ExceptionInboxEntry;
  readonly docsById: ReadonlyMap<DocumentId, DocumentSummary>;
  readonly docTitlesRecord: Readonly<Record<string, string>>;
  readonly metaControls: React.ReactNode;
  readonly isReadOnly?: boolean | undefined;
  readonly onlineBridgeSessions?: readonly BridgeSessionRecord[] | undefined;
  readonly onBackToQueue: () => void;
  readonly onOpenDocument: (docId: DocumentId, options?: InboxDocumentOpenOptions) => void;
  readonly onOpenDocumentDiff?: ((docId: DocumentId, options?: InboxDocumentOpenOptions) => void) | undefined;
  readonly onOpenEntityTarget?:
    | ((
        target: AdeThreadBinding["target"],
        docOptions?: InboxDocumentOpenOptions,
      ) => void)
    | undefined;
  readonly approvePending: boolean;
  readonly onApprove: (vars: {
    readonly bindingId: ThreadBindingId;
    readonly approvalId?: string | undefined;
    readonly decision: AgentApprovalDecision;
    readonly note?: string | undefined;
  }) => Promise<unknown>;
  readonly onUndoApproval: (binding: AdeThreadBinding) => Promise<unknown>;
  readonly steeringDraftById: Readonly<Record<ThreadBindingId, string>>;
  readonly steeringModeById: Readonly<Record<ThreadBindingId, AgentSteeringMode>>;
  readonly onChangeSteeringDraft: (bindingId: ThreadBindingId, text: string) => void;
  readonly onToggleSteeringMode: (bindingId: ThreadBindingId, nextMode: AgentSteeringMode) => void;
  readonly steerPending: boolean;
  readonly onSteer: (vars: {
    readonly bindingId: ThreadBindingId;
    readonly text: string;
    readonly mode: AgentSteeringMode;
  }) => void;
  readonly retryPending: boolean;
  readonly archivePending: boolean;
  readonly cancelPending?: boolean | undefined;
  readonly cancelingBindingId?: ThreadBindingId | undefined;
  readonly releasePending?: boolean | undefined;
  readonly retryBriefingPending?: boolean | undefined;
  readonly dismissBriefingPending?: boolean | undefined;
  readonly onRetryBinding: (bindingId: ThreadBindingId) => void;
  readonly onArchiveBinding: (bindingId: ThreadBindingId) => void;
  readonly onCancelBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onReleaseBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onRetryBriefing?: ((jobId: BriefingJobId, itemId: string) => void) | undefined;
  readonly onDismissBriefing?: ((runId: BriefingRunId) => void) | undefined;
}

export function InboxThreadDetail(props: InboxThreadDetailProps): React.ReactElement {
  const { item, docsById } = props;

  if (item.kind === "blocking_question") {
    return (
      <InboxBlockingQuestionView
        approvePending={props.approvePending}
        cancelPending={props.cancelPending}
        cancelingBindingId={props.cancelingBindingId}
        isReadOnly={props.isReadOnly}
        item={item}
        metaControls={props.metaControls}
        onApprove={props.onApprove}
        onBackToQueue={props.onBackToQueue}
        onCancelBinding={props.onCancelBinding}
        onOpenDocument={props.onOpenDocument}
        onOpenEntityTarget={props.onOpenEntityTarget}
        onReleaseBinding={props.onReleaseBinding}
        onUndoApproval={props.onUndoApproval}
        releasePending={props.releasePending}
        targetDoc={resolveBindingTargetDoc(item.binding, docsById)}
      />
    );
  }

  if (item.kind === "conflict") {
    const conflictDocId = getConflictDocumentId(item.conflict);
    return (
      <InboxConflictView
        cancelPending={props.cancelPending}
        cancelingBindingId={props.cancelingBindingId}
        docTitlesRecord={props.docTitlesRecord}
        isReadOnly={props.isReadOnly}
        item={item}
        metaControls={props.metaControls}
        onBackToQueue={props.onBackToQueue}
        onCancelBinding={props.onCancelBinding}
        onChangeSteeringDraft={props.onChangeSteeringDraft}
        onOpenDocument={props.onOpenDocument}
        onOpenDocumentDiff={props.onOpenDocumentDiff}
        onOpenEntityTarget={props.onOpenEntityTarget}
        onReleaseBinding={props.onReleaseBinding}
        onSteer={props.onSteer}
        onToggleSteeringMode={props.onToggleSteeringMode}
        onlineBridgeSessions={props.onlineBridgeSessions}
        releasePending={props.releasePending}
        steerPending={props.steerPending}
        steeringDraftById={props.steeringDraftById}
        steeringModeById={props.steeringModeById}
        targetDoc={conflictDocId ? docsById.get(conflictDocId) : undefined}
      />
    );
  }

  if (item.kind === "briefing_failed") {
    return (
      <InboxBriefingFailedView
        dismissBriefingPending={props.dismissBriefingPending ?? false}
        isReadOnly={props.isReadOnly}
        item={item}
        metaControls={props.metaControls}
        onBackToQueue={props.onBackToQueue}
        onDismissBriefing={props.onDismissBriefing}
        onOpenDocument={props.onOpenDocument}
        onRetryBriefing={props.onRetryBriefing}
        retryBriefingPending={props.retryBriefingPending ?? false}
        targetDoc={item.briefingRun.documentId ? docsById.get(item.briefingRun.documentId) : undefined}
      />
    );
  }

  return (
    <InboxBindingOutcomeView
      archivePending={props.archivePending}
      cancelPending={props.cancelPending}
      cancelingBindingId={props.cancelingBindingId}
      isReadOnly={props.isReadOnly}
      item={item}
      metaControls={props.metaControls}
      onArchiveBinding={props.onArchiveBinding}
      onBackToQueue={props.onBackToQueue}
      onCancelBinding={props.onCancelBinding}
      onOpenDocument={props.onOpenDocument}
      onOpenEntityTarget={props.onOpenEntityTarget}
      onReleaseBinding={props.onReleaseBinding}
      onRetryBinding={props.onRetryBinding}
      releasePending={props.releasePending}
      retryPending={props.retryPending}
      targetDoc={resolveBindingTargetDoc(item.binding, docsById)}
    />
  );
}
