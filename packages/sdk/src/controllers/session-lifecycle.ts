import {
  buildAndVerifyIsolatedDraftArchive,
  formatLifecycleError,
  matchesAuthIdentity,
  nowIsoFrom,
  SessionExitExportError,
  type CollectInspectionOptions,
} from "./session-lifecycle-escape.ts";
import {
  completeVoluntaryExitOp,
  exportVerifiedBackupOp,
  switchAccountOp,
  switchWorkspaceOp,
  type ControllerExitStateOps,
} from "./session-lifecycle-exit-ops.ts";
import {
  buildAuthOutcome,
  collectReportForController,
  executeForcedRevocationWipeOp,
  reconcilePersistedFenceOp,
  retryPendingRevocationWipeOp,
  safeRecordLifecycleAudit,
  SessionExitBlockedError,
  SharedFenceWriteBlockedError,
  StaleSessionGenerationError,
} from "./session-lifecycle-ops.ts";
import type {
  AccountSwitchInput,
  AccountSwitchResult,
  AuthEventOutcome,
  AuthLifecycleEvent,
  FenceReconciliationResult,
  IsolatedDraftBackupReceipt,
  IsolatedOwnerDraft,
  IsolatedOwnerEscapeBundle,
  PersistedGenerationFence,
  PlatformSessionAdapter,
  PurgeNamespacesOutcome,
  SessionExitAuditCounts,
  SessionExitAuditKind,
  SessionExitAuditReason,
  SessionExitBackupReceipt,
  SessionExitRiskReport,
  SessionIdentity,
  SessionLifecycleControllerOptions,
  SessionLifecyclePhase,
  SessionLifecycleSnapshot,
  VoluntaryExitAuthorization,
  VoluntaryExitResult,
  WorkspaceSwitchInput,
  WorkspaceSwitchResult,
} from "./session-lifecycle-types.ts";

export { SessionExitBlockedError, SharedFenceWriteBlockedError, StaleSessionGenerationError };

const EXPLICIT_REVOCATION_CODES = new Set([
  "TOKEN_REVOKED",
  "SESSION_REVOKED",
  "REVOKED",
  "AUTH_REVOKED",
]);

export class SessionLifecycleController {
  private readonly adapter: PlatformSessionAdapter;
  private readonly listeners = new Set<(snapshot: SessionLifecycleSnapshot) => void>();
  private readonly quarantinedNamespaces = new Set<string>();
  private phase: SessionLifecyclePhase = "active";
  private generation: number;
  private identity: SessionIdentity | null;
  private writesFrozen = false;
  private sharedWritesBlocked = false;
  private activeExitGeneration: number | null = null;
  private lastRiskReport: SessionExitRiskReport | null = null;
  private lastBackupReceipt: SessionExitBackupReceipt | null = null;
  private lastError: string | null = null;
  private retryRequired = false;

  constructor(options: SessionLifecycleControllerOptions) {
    this.adapter = options.adapter;
    this.identity = options.initialIdentity ?? null;
    this.generation = options.initialGeneration ?? 1;
  }

  getGeneration(): number {
    return this.generation;
  }

  getSnapshot(): SessionLifecycleSnapshot {
    return {
      phase: this.phase,
      generation: this.generation,
      identity: this.identity,
      writesFrozen: this.writesFrozen,
      sharedWritesBlocked: this.sharedWritesBlocked,
      quarantinedNamespaces: [...this.quarantinedNamespaces],
      lastRiskReport: this.lastRiskReport,
      lastBackupReceipt: this.lastBackupReceipt,
      lastError: this.lastError,
      retryRequired: this.retryRequired,
    };
  }

  subscribe(listener: (snapshot: SessionLifecycleSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  setActiveIdentity(identity: SessionIdentity | null): void {
    this.identity = identity;
    this.emit();
  }

  blockSharedWrites(reason: string): void {
    if (
      this.sharedWritesBlocked &&
      this.phase === "cleanup_failed" &&
      this.retryRequired &&
      this.lastError === reason
    ) {
      return;
    }
    this.sharedWritesBlocked = true;
    this.retryRequired = true;
    this.phase = "cleanup_failed";
    this.lastError = reason;
    this.emit();
  }

  canWrite(expectedGeneration?: number, namespace?: string): boolean {
    if (this.writesFrozen || this.sharedWritesBlocked || this.isTerminalPhase()) return false;
    if (expectedGeneration !== undefined && expectedGeneration !== this.generation) return false;
    if (namespace !== undefined && this.quarantinedNamespaces.has(namespace)) return false;
    return true;
  }

  assertWriteAllowed(expectedGeneration?: number, namespace?: string): void {
    if (this.sharedWritesBlocked) {
      throw new SharedFenceWriteBlockedError("Writes blocked: failed to persist session generation fence");
    }
    if (expectedGeneration !== undefined && expectedGeneration !== this.generation) {
      throw new StaleSessionGenerationError(this.generation, expectedGeneration);
    }
    if (namespace !== undefined && this.quarantinedNamespaces.has(namespace)) {
      throw new SharedFenceWriteBlockedError(`Writes blocked: namespace "${namespace}" is quarantined`);
    }
    if (this.writesFrozen || this.isTerminalPhase()) {
      throw new SharedFenceWriteBlockedError(`Writes blocked while lifecycle phase is "${this.phase}"`);
    }
  }

  async reconcilePersistedFence(): Promise<FenceReconciliationResult> {
    const reconciled = await reconcilePersistedFenceOp({
      adapter: this.adapter,
      quarantinedNamespaces: this.quarantinedNamespaces,
      currentGeneration: this.generation,
      currentIdentity: this.identity,
      doesFenceMatch: (fence) => this.doesFenceMatchCurrentIdentity(fence),
    });
    this.generation = reconciled.generation;
    if (reconciled.sharedWritesBlocked) {
      this.sharedWritesBlocked = true;
    }
    if (reconciled.nextPhase !== undefined) {
      this.phase = reconciled.nextPhase;
      this.retryRequired = reconciled.retryRequired ?? false;
      this.lastError = reconciled.lastError ?? null;
    }
    if (reconciled.fenced) this.emit();
    return {
      fenced: reconciled.fenced,
      retryPending: reconciled.retryRequired ?? reconciled.fence?.retryPending ?? false,
      generation: this.generation,
      quarantinedNamespaces: [...this.quarantinedNamespaces],
      fence: reconciled.fence,
    };
  }

  async retryPendingRevocationWipe(): Promise<PurgeNamespacesOutcome> {
    const res = await retryPendingRevocationWipeOp({
      adapter: this.adapter,
      quarantinedNamespaces: this.quarantinedNamespaces,
      currentGeneration: this.generation,
      doesFenceMatch: (fence) => this.doesFenceMatchCurrentIdentity(fence),
    });
    this.generation = res.generation;
    if (res.sharedWritesBlocked) this.sharedWritesBlocked = true;
    this.retryRequired = res.retryRequired;
    this.lastError = res.lastError;
    this.phase = res.nextPhase;
    this.emit();
    return res.outcome;
  }

  async beginVoluntaryExit(): Promise<SessionExitRiskReport> {
    if (this.isRevokedPhase()) {
      throw new SharedFenceWriteBlockedError(`Cannot begin voluntary exit while phase is "${this.phase}"`);
    }
    const exitGen = this.generation;
    await this.adapter.freezeWrites(exitGen);
    this.writesFrozen = true;
    this.activeExitGeneration = exitGen;
    this.phase = "voluntary_exit_frozen";

    const report = await this.collectInspectionReport(exitGen);
    this.phase = report.blocked ? "voluntary_exit_blocked" : "voluntary_exit_frozen";
    if (report.blocked) {
      await this.safeRecordAudit("exit_blocked", null, report.totals, exitGen);
    }
    this.emit();
    return report;
  }

  async cancelVoluntaryExit(generation?: number): Promise<boolean> {
    if (this.isRevokedPhase()) return false;
    if (generation !== undefined && generation !== this.generation) return false;
    if (this.activeExitGeneration !== this.generation || !this.writesFrozen) return false;

    const releaseGen = this.generation;
    await this.adapter.releaseWrites(releaseGen);
    if (releaseGen !== this.generation || this.isRevokedPhase()) return false;

    this.writesFrozen = false;
    this.activeExitGeneration = null;
    this.phase = "active";
    this.emit();
    return true;
  }

  async syncBeforeExit(): Promise<SessionExitRiskReport> {
    const gen = this.generation;
    if (this.isRevokedPhase()) {
      throw new SharedFenceWriteBlockedError(`Cannot sync during "${this.phase}"`);
    }
    this.phase = "syncing_for_exit";
    this.emit();

    let syncError: string | undefined;
    await this.adapter.releaseWrites(gen);
    this.writesFrozen = false;
    try {
      await this.adapter.flushAllDrafts();
      await this.adapter.syncActive();
    } catch (error) {
      syncError = formatLifecycleError(error);
    } finally {
      if (gen === this.generation && !this.isRevokedPhase()) {
        await this.adapter.freezeWrites(gen);
        this.writesFrozen = true;
      }
    }

    if (gen !== this.generation) {
      throw new StaleSessionGenerationError(this.generation, gen);
    }
    const report = await this.collectInspectionReport(gen, { syncError });
    this.phase = report.blocked ? "voluntary_exit_blocked" : "voluntary_exit_frozen";
    this.emit();
    return report;
  }

  exportVerifiedBackup(options?: {
    readonly filename?: string | undefined;
    readonly deliver?: boolean | undefined;
  }): Promise<SessionExitBackupReceipt> {
    return exportVerifiedBackupOp(this.createExitStateOps(), options);
  }

  completeVoluntaryExit(authorization: VoluntaryExitAuthorization): Promise<VoluntaryExitResult> {
    return completeVoluntaryExitOp(this.createExitStateOps(), authorization);
  }

  switchWorkspace(input: WorkspaceSwitchInput): Promise<WorkspaceSwitchResult> {
    return switchWorkspaceOp(this.createExitStateOps(), input);
  }

  switchAccount(input: AccountSwitchInput): Promise<AccountSwitchResult> {
    return switchAccountOp(this.createExitStateOps(), input);
  }

  async handleAuthEvent(event: AuthLifecycleEvent): Promise<AuthEventOutcome> {
    if (event.generation !== undefined && event.generation !== this.generation) {
      return buildAuthOutcome("ignored", this.generation, {
        handled: false,
        ignoredReason: "stale_generation",
        preservedLocalWork: true,
      });
    }
    const idCheck = matchesAuthIdentity(this.identity, event.identity, event.kind === "token_revoked");
    if (idCheck !== "match") {
      return buildAuthOutcome("ignored", this.generation, {
        handled: false,
        ignoredReason: idCheck,
        preservedLocalWork: true,
      });
    }

    if (event.kind === "resource_forbidden") {
      const scope = {
        resourceType: event.resourceType,
        resourceId: event.resourceId,
        spaceId: event.spaceId,
      };
      await this.adapter.abortResourceOperation?.(scope);
      await this.adapter.reconcileScopeAccess?.(scope);
      return buildAuthOutcome("resource_denied", this.generation, { preservedLocalWork: true });
    }

    if (event.kind === "session_expired" || !EXPLICIT_REVOCATION_CODES.has(event.code.toUpperCase())) {
      this.phase = "paused_session_expired";
      await this.adapter.pauseTransport?.("session_expired");
      this.emit();
      return buildAuthOutcome("paused_session_expired", this.generation, { preservedLocalWork: true });
    }

    const revokedIdentity = this.identity;
    if (!revokedIdentity) {
      return buildAuthOutcome("ignored", this.generation, {
        handled: false,
        ignoredReason: "no_active_session",
        preservedLocalWork: true,
      });
    }
    const nextGen = this.advanceGeneration();
    this.phase = "revoked";
    this.writesFrozen = true;
    const wiped = await executeForcedRevocationWipeOp({
      adapter: this.adapter,
      quarantinedNamespaces: this.quarantinedNamespaces,
      initialSharedWritesBlocked: this.sharedWritesBlocked,
      nextGen,
      revokedIdentity,
      reason: event.reason ?? "token_revoked",
    });
    this.sharedWritesBlocked = wiped.sharedWritesBlocked;
    this.retryRequired = wiped.retryRequired;
    this.lastError = wiped.lastError;
    this.phase = wiped.nextPhase;
    this.emit();
    return wiped.outcome;
  }

  /**
   * Restores an active lifecycle phase and releases paused writes after re-authentication
   * from `paused_session_expired` without advancing past or wiping the live session's stores.
   */
  async resumeAfterRelogin(): Promise<boolean> {
    if (this.sharedWritesBlocked || this.isTerminalPhase()) return false;
    const gen = this.generation;
    await this.adapter.releaseWrites(gen);
    if (gen !== this.generation || this.sharedWritesBlocked || this.isTerminalPhase()) return false;
    this.writesFrozen = false;
    if (this.phase === "paused_session_expired") {
      this.phase = "active";
    }
    this.lastError = null;
    this.emit();
    return true;
  }

  async listIsolatedPersonalDrafts(ownerKey: string): Promise<readonly IsolatedOwnerDraft[]> {
    if (!ownerKey || !this.adapter.readOwnerIsolatedDrafts) return [];
    const drafts = await this.adapter.readOwnerIsolatedDrafts(ownerKey);
    return drafts.filter((draft) => draft.ownerKey === ownerKey);
  }

  async readIsolatedEscapeBundle(ownerKey: string): Promise<IsolatedOwnerEscapeBundle | null> {
    if (!ownerKey || !this.adapter.readIsolatedOwnerEscapeBundle) return null;
    const bundle = await this.adapter.readIsolatedOwnerEscapeBundle(ownerKey);
    return bundle && bundle.ownerKey === ownerKey ? bundle : null;
  }

  async exportIsolatedPersonalDraftsZip(
    ownerKey: string,
    options?: { readonly filename?: string | undefined; readonly deliver?: boolean | undefined },
  ): Promise<IsolatedDraftBackupReceipt> {
    if (!ownerKey) {
      throw new SessionExitExportError("Owner key is required for isolated draft export");
    }
    const drafts = await this.listIsolatedPersonalDrafts(ownerKey);
    if (drafts.length === 0) {
      throw new SessionExitExportError("No isolated personal drafts available for this owner");
    }
    const exportedAt = nowIsoFrom(this.adapter);
    const bytes = buildAndVerifyIsolatedDraftArchive(this.adapter.archiveCodec, ownerKey, drafts, exportedAt);
    const filename = options?.filename ?? `inkade-isolated-drafts-${exportedAt.replace(/[:.]/g, "-")}.zip`;
    if (options?.deliver !== false) {
      await this.adapter.deliverBackup(bytes, filename);
    }
    return { filename, byteSize: bytes.byteLength, draftCount: drafts.length, verifiedAt: exportedAt };
  }

  private createExitStateOps(): ControllerExitStateOps {
    return {
      adapter: this.adapter,
      quarantinedNamespaces: this.quarantinedNamespaces,
      getPhase: () => this.phase,
      setPhase: (phase) => { this.phase = phase; },
      getGeneration: () => this.generation,
      advanceGeneration: () => this.advanceGeneration(),
      getIdentity: () => this.identity,
      setIdentity: (id) => { this.identity = id; },
      setWritesFrozen: (frozen) => { this.writesFrozen = frozen; },
      setSharedWritesBlocked: (blocked) => { this.sharedWritesBlocked = blocked; },
      setActiveExitGeneration: (gen) => { this.activeExitGeneration = gen; },
      getLastRiskReport: () => this.lastRiskReport,
      setLastBackupReceipt: (receipt) => { this.lastBackupReceipt = receipt; },
      setRetryRequired: (retry) => { this.retryRequired = retry; },
      setLastError: (err) => { this.lastError = err; },
      emit: () => this.emit(),
      collectInspection: (gen, opts) => this.collectInspectionReport(gen, opts),
      assertExitRecheck: (auth, recheck) => this.assertExitRecheckSatisfied(auth, recheck),
      recordAudit: (kind, reason, counts, gen) => this.safeRecordAudit(kind, reason, counts, gen),
    };
  }

  private doesFenceMatchCurrentIdentity(fence: PersistedGenerationFence): boolean {
    return (
      this.identity !== null &&
      fence.endpoint === this.identity.endpoint &&
      fence.accountId === this.identity.accountId &&
      fence.sessionId === this.identity.sessionId
    );
  }

  private isRevokedPhase(): boolean {
    return this.phase === "revoked" || this.phase === "cleanup_failed";
  }

  private isTerminalPhase(): boolean {
    return this.isRevokedPhase() || this.phase === "signed_out";
  }

  private advanceGeneration(): number {
    this.generation += 1;
    return this.generation;
  }

  private assertExitRecheckSatisfied(
    authorization: VoluntaryExitAuthorization,
    recheck: SessionExitRiskReport,
  ): void {
    if (recheck.totals.inspectionErrors > 0) {
      this.phase = "voluntary_exit_blocked";
      this.emit();
      throw new SessionExitBlockedError(
        recheck,
        "Session exit blocked: store inspection failed during pre-exit recheck",
      );
    }
    if (authorization.kind === "guard_cleared" && recheck.blocked) {
      this.phase = "voluntary_exit_blocked";
      this.emit();
      throw new SessionExitBlockedError(recheck);
    }
    if (
      authorization.kind === "user_confirmed_discard" &&
      (recheck.fingerprint !== authorization.report.fingerprint ||
        recheck.totals.all > authorization.report.totals.all)
    ) {
      this.phase = "voluntary_exit_blocked";
      this.emit();
      throw new SessionExitBlockedError(
        recheck,
        "Session exit blocked: new unsynced data was written during confirmation",
      );
    }
  }

  private async collectInspectionReport(
    gen: number,
    options?: CollectInspectionOptions,
  ): Promise<SessionExitRiskReport> {
    const report = await collectReportForController(this.adapter, gen, options);
    this.lastRiskReport = report;
    return report;
  }

  private safeRecordAudit(
    kind: SessionExitAuditKind,
    reason: SessionExitAuditReason | null,
    counts: SessionExitAuditCounts,
    generation: number,
  ): Promise<void> {
    return safeRecordLifecycleAudit(this.adapter, kind, reason, counts, generation, (msg) => {
      this.lastError = msg;
    });
  }
}
