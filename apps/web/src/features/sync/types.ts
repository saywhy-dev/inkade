import type { DocumentKind, SpaceId } from "@inkade/core";
import type { SessionExitRiskReport, WebSyncDegradedState } from "../../lib/sync-runtime/types.ts";
import type {
  AutoMergeReviewRecord,
  BlockedMutationDetail,
  DeadLetterExportPayload,
  DeadLetterRecord,
  DiscardBlockedMutationOptions,
  DiscardDeadLetterOptions,
  DiscardMutationPreview,
  DomainMigrationResult,
  OutboxMutationRecord,
  ProtocolMismatchBlockedReason,
  SyncAuthAction,
  SyncDiagnosticEntry,
  SyncEnginePhase,
  SyncEngineState,
} from "@inkade/sync-engine";

export type SyncStatusPillTone = "quiet" | "syncing" | "warning" | "destructive";

export interface BrowserStorageHealthSnapshot {
  readonly supported: boolean;
  readonly usage: number;
  readonly quota: number;
  readonly persisted: boolean | null;
  readonly storageEngine: "sqlite-opfs" | "sqlite-idb" | "sqlite-memory" | "memory" | "unavailable";
  readonly sqliteVfsKind: "opfs" | "idb" | "memory" | null;
  readonly sqliteJournalMode: string | null;
  readonly replicaEntityCount: number | null;
  readonly outboxMutationCount: number | null;
}

export interface OfflineSyncControlProps {
  readonly state?: SyncEngineState | null | undefined;
  readonly degraded?: WebSyncDegradedState | undefined;
  readonly deadLetters?: readonly DeadLetterRecord[] | undefined;
  readonly blockedMutations?: readonly BlockedMutationDetail[] | undefined;
  readonly diagnostics?: readonly SyncDiagnosticEntry[] | undefined;
  readonly syncing?: boolean | undefined;
  readonly verifying?: boolean | undefined;
  readonly exportingEscape?: boolean | undefined;
  readonly rebuildingReplica?: boolean | undefined;
  readonly busyDeadLetterId?: string | null | undefined;
  readonly busyBlockedMutationId?: string | null | undefined;
  readonly onSyncNow?: (() => void | Promise<void>) | undefined;
  readonly onRetryStart?: (() => void | Promise<void>) | undefined;
  readonly onVerifyAndRepair?: (() => void | Promise<void>) | undefined;
  readonly onExportEscapeZip?: (() => void | Promise<void>) | undefined;
  readonly onRetryDeadLetter?: ((mutationId: string) => void | Promise<void>) | undefined;
  readonly onExportDeadLetter?:
    | ((mutationId: string) => Promise<DeadLetterExportPayload>)
    | undefined;
  readonly onPreviewDiscardDeadLetter?:
    | ((mutationId: string) => Promise<DiscardMutationPreview>)
    | undefined;
  readonly onDiscardDeadLetter?:
    | ((mutationId: string, options?: DiscardDeadLetterOptions) => void | Promise<void>)
    | undefined;
  readonly onPreviewDiscardBlockedMutation?:
    | ((mutationId: string) => Promise<DiscardMutationPreview>)
    | undefined;
  readonly onDiscardBlockedMutation?:
    | ((mutationId: string, options?: DiscardBlockedMutationOptions) => void | Promise<void>)
    | undefined;
  readonly onRetryBlockedMutation?: ((mutationId: string) => void | Promise<void>) | undefined;
  readonly onRebuildReplicaOnly?: (() => void | Promise<void>) | undefined;
  readonly onRecheckProtocolCompatibility?: (() => void | Promise<void>) | undefined;
  readonly onConfirmDiscardProtocolMismatchAndResetReplica?: (() => void | Promise<void>) | undefined;
  readonly onExportAllEscapeBundles?: (() => void | Promise<void>) | undefined;
}

export interface SyncStatusPillProps {
  readonly state: SyncEngineState;
  readonly degraded?: WebSyncDegradedState | undefined;
  readonly syncingBusy?: boolean | undefined;
  readonly exportingEscape?: boolean | undefined;
  readonly onSyncNow?: (() => void | Promise<void>) | undefined;
  readonly onRetryStart?: (() => void | Promise<void>) | undefined;
  readonly onOpenConflicts?: (() => void) | undefined;
  readonly onExportEscapeZip?: (() => void | Promise<void>) | undefined;
  readonly onOpenSyncSettings?: (() => void) | undefined;
  /** True while another modal layer (conflict drawer) owns the page; the sync menu must close. */
  readonly suppressMenu?: boolean | undefined;
  readonly className?: string | undefined;
}

export interface AutoMergeReviewBannerProps {
  readonly reviews: readonly AutoMergeReviewRecord[];
  readonly rollingBackReviewId?: string | null | undefined;
  readonly dismissingReviewId?: string | null | undefined;
  readonly defaultDiffOpen?: boolean | undefined;
  readonly onRollback: (reviewId: string) => void | Promise<void>;
  readonly onDismiss: (reviewId: string) => void | Promise<void>;
  readonly className?: string | undefined;
}

export interface OrphanedHighlightBadgeProps {
  readonly className?: string | undefined;
}

export interface ConflictDiffSummary {
  readonly additions: number;
  readonly deletions: number;
  readonly changedSections: number;
}

/** Human-readable conflict document identity resolved from the replica/React Query cache. */
export interface ConflictDocumentIdentity {
  readonly mutationId: string;
  readonly entityId: string;
  readonly title: string | null;
  readonly kind: DocumentKind | null;
  readonly spaceId: SpaceId | null;
  readonly spaceName: string | null;
  readonly diff: ConflictDiffSummary;
}

export interface ConflictResolutionDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly conflicts: readonly OutboxMutationRecord[];
  readonly focusedMutationId?: string | null | undefined;
  readonly documentIdentities?: Readonly<Record<string, ConflictDocumentIdentity>> | undefined;
  /** Focus target restored when the layer closes; the popover action that opened it is gone. */
  readonly resolveReturnFocus?: (() => HTMLElement | null) | undefined;
  readonly busyMutationId?: string | null | undefined;
  readonly onKeepLocal: (mutationId: string) => void | Promise<void>;
  readonly onAcceptServer: (mutationId: string) => void | Promise<void>;
  readonly onManualMerge: (mutationId: string, mergedMarkdown: string) => void | Promise<void>;
  readonly onDuplicateAsNew: (mutationId: string) => void | Promise<void>;
}

export interface AuthSyncBannerProps {
  readonly action: SyncAuthAction | null | undefined;
  readonly busy?: boolean | undefined;
  readonly onSignInToResume?: (() => void | Promise<void>) | undefined;
  readonly onExportEscapeZip?: (() => void | Promise<void>) | undefined;
  readonly className?: string | undefined;
}

export interface PwaUpdatePromptBannerProps {
  readonly updateAvailable: boolean;
  readonly hasPendingOrDirty?: boolean | undefined;
  readonly updating?: boolean | undefined;
  readonly onUpdateSafely: () => void | Promise<void>;
  readonly onDismissLater: () => void;
  readonly className?: string | undefined;
}

export interface SafariItpNoticeBannerProps {
  readonly showSafariItpNotice: boolean;
  readonly hasPendingOutbox?: boolean | undefined;
  readonly exportingEscape?: boolean | undefined;
  readonly onDismiss: () => void;
  readonly onExportEscapeZip?: (() => void | Promise<void>) | undefined;
  readonly className?: string | undefined;
}

export interface QuotaDegradedBannerProps {
  readonly quotaDegradedLevel: 0 | 1 | 2 | 3;
  readonly onOpenSyncSettings?: (() => void) | undefined;
  readonly onExportEscapeZip?: (() => void | Promise<void>) | undefined;
  readonly onDismiss?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export interface DomainMigrationBannerProps {
  readonly domainMigration: DomainMigrationResult | null | undefined;
  readonly migrating?: boolean | undefined;
  readonly onMigrateQueue: () => void | Promise<void>;
  readonly onIgnore: () => void;
  readonly className?: string | undefined;
}

export interface ProtocolMismatchBannerProps {
  readonly blocked: boolean;
  readonly blockedReason?: ProtocolMismatchBlockedReason | null | undefined;
  readonly busy?: boolean | undefined;
  readonly onRecheck?: (() => void | Promise<void>) | undefined;
  readonly onExportEscapeZip?: (() => void | Promise<void>) | undefined;
  readonly onConfirmDiscardAndReset?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export interface SessionExitGuardDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly report: SessionExitRiskReport | null;
  readonly phase:
    | "idle"
    | "checking"
    | "blocked"
    | "syncing"
    | "exporting"
    | "exported"
    | "exiting";
  readonly errorMessage?: string | undefined;
  readonly backupVerified: boolean;
  readonly discardConfirmed: boolean;
  readonly onDiscardConfirmedChange: (confirmed: boolean) => void;
  readonly onSyncAndExit: () => void | Promise<void>;
  readonly onExportBackup: () => void | Promise<void>;
  readonly onConfirmDiscard: () => void | Promise<void>;
  readonly onCancel: () => void;
}

export type SyncPhaseTranslationMap = Readonly<Record<SyncEnginePhase, string>>;
