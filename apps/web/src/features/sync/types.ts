import type {
  AccountSwitchGuardResult,
  AutoMergeReviewRecord,
  DeadLetterRecord,
  DomainMigrationResult,
  OutboxMutationRecord,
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
  readonly replicaDbNames: readonly string[] | null;
  readonly outboxDbNames: readonly string[] | null;
}

export interface OfflineSyncControlProps {
  readonly state?: SyncEngineState | null | undefined;
  readonly deadLetters?: readonly DeadLetterRecord[] | undefined;
  readonly diagnostics?: readonly SyncDiagnosticEntry[] | undefined;
  readonly syncing?: boolean | undefined;
  readonly verifying?: boolean | undefined;
  readonly exportingEscape?: boolean | undefined;
  readonly rebuildingReplica?: boolean | undefined;
  readonly busyDeadLetterId?: string | null | undefined;
  readonly onSyncNow?: (() => void | Promise<void>) | undefined;
  readonly onVerifyAndRepair?: (() => void | Promise<void>) | undefined;
  readonly onExportEscapeZip?: (() => void | Promise<void>) | undefined;
  readonly onRetryDeadLetter?: ((mutationId: string) => void | Promise<void>) | undefined;
  readonly onDiscardDeadLetter?: ((mutationId: string) => void | Promise<void>) | undefined;
  readonly onRebuildReplicaOnly?: (() => void | Promise<void>) | undefined;
}

export interface SyncStatusPillProps {
  readonly state: SyncEngineState;
  readonly syncingBusy?: boolean | undefined;
  readonly exportingEscape?: boolean | undefined;
  readonly onSyncNow?: (() => void | Promise<void>) | undefined;
  readonly onOpenConflicts?: (() => void) | undefined;
  readonly onExportEscapeZip?: (() => void | Promise<void>) | undefined;
  readonly onOpenSyncSettings?: (() => void) | undefined;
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

export interface ConflictResolutionDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly conflicts: readonly OutboxMutationRecord[];
  readonly documentTitles?: Readonly<Record<string, string>> | undefined;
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

export interface AccountSwitchGuardDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly guard: AccountSwitchGuardResult | null | undefined;
  readonly busyAction?: "sync" | "export" | "discard" | null | undefined;
  readonly onSyncFirst: () => void | Promise<void>;
  readonly onExportEscapeBundle: () => void | Promise<void>;
  readonly onDiscardAndSwitch: () => void | Promise<void>;
}

export type SyncPhaseTranslationMap = Readonly<Record<SyncEnginePhase, string>>;
