import {
  buildAndVerifyIsolatedDraftArchive,
  collectInspectionReportWithAdapter,
  executePhysicalNamespacePurge,
  executeVerifiedBackupExport,
  formatLifecycleError,
  isExactSameIdentityState,
  isolateStandalonePersonalDraftsWithAdapter,
  preserveIsolatedOwnerEscapeBundleWithAdapter,
  isSameIdentity,
  matchesAuthIdentity,
  nowIsoFrom,
  runWithBoundedTimeout,
  SessionExitExportError,
  type CollectInspectionOptions,
} from "./session-lifecycle-escape.ts";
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
  RemoteRevocationResult,
  ResourceDenialScope,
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

export class SessionExitBlockedError extends Error {
  readonly report: SessionExitRiskReport;

  constructor(report: SessionExitRiskReport, message?: string) {
    super(message ?? "Session exit blocked: unsynced local data or failed inspection");
    this.name = "SessionExitBlockedError";
    this.report = report;
  }
}

export class StaleSessionGenerationError extends Error {
  readonly expectedGeneration: number;
  readonly actualGeneration: number;

  constructor(expectedGeneration: number, actualGeneration: number) {
    super(`Stale session generation ${actualGeneration} (current ${expectedGeneration})`);
    this.name = "StaleSessionGenerationError";
    this.expectedGeneration = expectedGeneration;
    this.actualGeneration = actualGeneration;
  }
}

export class SharedFenceWriteBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SharedFenceWriteBlockedError";
  }
}

const DEFAULT_PEER_ACK_TIMEOUT_MS = 500;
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
    for (const listener of [...this.listeners]) {
      listener(snap);
    }
  }

  setActiveIdentity(identity: SessionIdentity | null): void {
    this.identity = identity;
    this.emit();
  }

  canWrite(writerGeneration: number, namespace?: string): boolean {
    if (this.sharedWritesBlocked && this.adapter.ephemeralIsolated !== true) return false;
    if (this.writesFrozen || this.isTerminalPhase()) return false;
    if (writerGeneration !== this.generation) return false;
    if (namespace !== undefined && this.quarantinedNamespaces.has(namespace)) return false;
    return true;
  }

  assertWriteAllowed(writerGeneration: number, namespace?: string): void {
    if (this.sharedWritesBlocked && this.adapter.ephemeralIsolated !== true) {
      throw new SharedFenceWriteBlockedError("Shared storage writes blocked: fence unavailable");
    }
    if (writerGeneration !== this.generation) {
      throw new StaleSessionGenerationError(this.generation, writerGeneration);
    }
    if (namespace !== undefined && this.quarantinedNamespaces.has(namespace)) {
      throw new SharedFenceWriteBlockedError(`Namespace "${namespace}" is quarantined`);
    }
    if (this.writesFrozen || this.isTerminalPhase()) {
      throw new SharedFenceWriteBlockedError(`Writes blocked while lifecycle phase is "${this.phase}"`);
    }
  }

  async reconcilePersistedFence(): Promise<FenceReconciliationResult> {
    const fence = await this.adapter.readPersistedGenerationFence();
    if (!fence) {
      return {
        fenced: false,
        retryPending: false,
        generation: this.generation,
        quarantinedNamespaces: [],
        fence: null,
      };
    }
    const prevGeneration = this.generation;
    this.generation = Math.max(this.generation, fence.generation);
    if (fence.generation >= prevGeneration) {
      this.quarantinedNamespaces.clear();
    }
    for (const ns of fence.quarantinedNamespaces) {
      this.quarantinedNamespaces.add(ns);
    }
    const matchesCurrent = this.doesFenceMatchCurrentIdentity(fence);
    if (fence.reason === "identity_switch" && !matchesCurrent) {
      this.phase = "active";
      this.retryRequired = fence.retryPending;
      this.lastError = fence.localError ?? null;
    } else if (fence.retryPending || fence.quarantinedNamespaces.length > 0 || matchesCurrent) {
      this.phase = fence.retryPending ? "cleanup_failed" : "revoked";
      this.retryRequired = fence.retryPending;
      this.lastError = fence.localError ?? null;
    }
    this.emit();
    return {
      fenced: true,
      retryPending: fence.retryPending,
      generation: this.generation,
      quarantinedNamespaces: [...this.quarantinedNamespaces],
      fence,
    };
  }

  async retryPendingRevocationWipe(): Promise<PurgeNamespacesOutcome> {
    const targets = [...this.quarantinedNamespaces];
    const purgeResult = await this.deleteNamespacesPhysically(targets);
    this.clearSucceededQuarantines(targets, purgeResult.failedNamespaces);

    const fence = await this.adapter.readPersistedGenerationFence();
    let combinedError = purgeResult.localError;
    let retryRequired = purgeResult.retryRequired;
    let localCleared = purgeResult.localCleared;

    if (fence) {
      this.generation = Math.max(this.generation, fence.generation);
      const { localError: _omitPrevError, ...fenceWithoutError } = fence;
      const persistErr = await this.tryPersistFence({
        ...fenceWithoutError,
        retryPending: purgeResult.retryRequired,
        quarantinedNamespaces: [...this.quarantinedNamespaces],
        ...(purgeResult.localError ? { localError: purgeResult.localError } : {}),
      });
      if (persistErr && this.adapter.ephemeralIsolated !== true) {
        this.sharedWritesBlocked = true;
        retryRequired = true;
        localCleared = false;
        combinedError = [combinedError, `persistGenerationFence failed: ${persistErr}`]
          .filter(Boolean)
          .join("; ");
      }
    }

    const isExternalIdentitySwitch =
      fence !== null &&
      fence.reason === "identity_switch" &&
      !this.doesFenceMatchCurrentIdentity(fence);

    this.retryRequired = retryRequired;
    this.lastError = combinedError ?? null;
    if (isExternalIdentitySwitch) {
      this.phase = "active";
    } else {
      this.phase = localCleared ? "revoked" : "cleanup_failed";
    }
    this.emit();
    return {
      localCleared,
      retryRequired,
      failedNamespaces: purgeResult.failedNamespaces,
      ...(combinedError ? { localError: combinedError } : {}),
    };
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

  async exportVerifiedBackup(options?: {
    readonly filename?: string | undefined;
    readonly deliver?: boolean | undefined;
  }): Promise<SessionExitBackupReceipt> {
    const gen = this.generation;
    await this.adapter.freezeWrites(gen);
    this.writesFrozen = true;
    this.phase = "exporting_backup";
    this.emit();

    try {
      const receipt = await executeVerifiedBackupExport(this.adapter, options);
      this.lastBackupReceipt = receipt;
      await this.safeRecordAudit(
        "backup_exported",
        null,
        {
          pending: receipt.mutations,
          conflicts: 0,
          deadLetters: receipt.deadLetters,
          attachments: receipt.attachments,
          mergeReviews: 0,
          localDrafts: receipt.supplementalDrafts,
        },
        gen,
      );
      const recheck = await this.collectInspectionReport(gen, { flushDrafts: false });
      this.phase = recheck.blocked ? "voluntary_exit_blocked" : "voluntary_exit_frozen";
      this.emit();
      return receipt;
    } catch (error) {
      this.phase = this.lastRiskReport?.blocked ? "voluntary_exit_blocked" : "voluntary_exit_frozen";
      this.emit();
      if (error instanceof SessionExitExportError) throw error;
      throw new SessionExitExportError("Backup export failed before verification", { cause: error });
    }
  }

  async completeVoluntaryExit(authorization: VoluntaryExitAuthorization): Promise<VoluntaryExitResult> {
    if (authorization.generation !== undefined && authorization.generation !== this.generation) {
      throw new StaleSessionGenerationError(this.generation, authorization.generation);
    }
    const gen = this.generation;
    await this.adapter.freezeWrites(gen);
    this.writesFrozen = true;

    const recheck = await this.collectInspectionReport(gen);
    this.assertExitRecheckSatisfied(authorization, recheck);

    const remoteRes = await this.invokeRemoteRevocation();
    const targetIdentity = this.identity;
    const namespaces = recheck.namespaces.map((n) => n.namespace);
    const nextGen = this.advanceGeneration();

    const purge = await this.deleteNamespacesPhysically(namespaces);
    this.clearSucceededQuarantines(namespaces, purge.failedNamespaces);
    for (const failedNs of purge.failedNamespaces) {
      this.quarantinedNamespaces.add(failedNs);
    }

    let credentialError: string | undefined;
    if (targetIdentity) {
      try {
        await this.adapter.clearCredentialsAndCaches(targetIdentity);
      } catch (error) {
        credentialError = formatLifecycleError(error);
      }
    }

    let combinedError = [purge.localError, credentialError].filter(Boolean).join("; ") || undefined;
    let localCleared = purge.localCleared && credentialError === undefined;
    let retryRequired = purge.retryRequired || credentialError !== undefined;

    const fenceOutcome = await this.persistAndBroadcastGenerationFence({
      generation: nextGen,
      endpoint: targetIdentity?.endpoint ?? "",
      accountId: targetIdentity?.accountId ?? "",
      sessionId: targetIdentity?.sessionId ?? "",
      ownerKey: targetIdentity?.ownerKey ?? "",
      reason: authorization.kind === "user_confirmed_discard" ? "user_confirmed" : "session_revoked",
      retryPending: retryRequired,
      quarantinedNamespaces: [...this.quarantinedNamespaces],
      fencedAt: nowIsoFrom(this.adapter),
      ...(combinedError ? { localError: combinedError } : {}),
    });
    if (fenceOutcome.sharedBlocked) {
      this.sharedWritesBlocked = true;
      localCleared = false;
      retryRequired = true;
    }
    if (fenceOutcome.error) {
      combinedError = [combinedError, fenceOutcome.error].filter(Boolean).join("; ");
    }

    await this.safeRecordAudit(
      authorization.kind === "user_confirmed_discard" ? "user_confirmed_discard" : "user_sign_out",
      authorization.kind === "user_confirmed_discard" ? "user_confirmed" : null,
      recheck.totals,
      nextGen,
    );

    this.identity = null;
    this.activeExitGeneration = null;
    this.writesFrozen = false;
    this.retryRequired = retryRequired;
    this.lastError = combinedError ?? null;
    this.phase = localCleared ? "signed_out" : "cleanup_failed";
    this.emit();

    return {
      remoteStatus: remoteRes.status,
      ...(remoteRes.error ? { remoteError: remoteRes.error } : {}),
      localCleared,
      retryRequired,
      ...(combinedError ? { localError: combinedError } : {}),
      failedNamespaces: purge.failedNamespaces,
      report: recheck,
      generation: nextGen,
    };
  }

  async switchWorkspace(input: WorkspaceSwitchInput): Promise<WorkspaceSwitchResult> {
    if (this.isRevokedPhase()) return this.workspaceSwitchFail("revoked");
    const cleanTarget = input.targetWorkspaceId.trim();
    if (!cleanTarget || !this.identity) return this.workspaceSwitchFail("invalid_target");
    if (input.expectedGeneration !== undefined && input.expectedGeneration !== this.generation) {
      return this.workspaceSwitchFail("stale_generation");
    }

    const startGen = this.generation;
    const startIdentity = this.identity;
    let verified: SessionIdentity | null;
    try {
      verified = await input.verifyWorkspace(cleanTarget, startGen);
    } catch (error) {
      const message = formatLifecycleError(error);
      return this.workspaceSwitchFail("verification_failed", message);
    }

    if (this.isRevokedPhase()) return this.workspaceSwitchFail("revoked");
    if (this.generation !== startGen || !isExactSameIdentityState(this.identity, startIdentity)) {
      return this.workspaceSwitchFail("stale_generation");
    }
    if (!verified) return this.workspaceSwitchFail("verification_failed");

    await this.adapter.freezeWrites(startGen);
    if (this.isRevokedPhase()) return this.workspaceSwitchFail("revoked");
    if (this.generation !== startGen || !isExactSameIdentityState(this.identity, startIdentity)) {
      return this.workspaceSwitchFail("stale_generation");
    }

    const nextGen = this.advanceGeneration();
    this.identity = verified;
    this.writesFrozen = false;
    this.phase = "active";
    await input.onActivateWorkspace?.(verified, nextGen);
    await this.adapter.releaseWrites(nextGen);
    this.emit();
    return { switched: true, reason: "switched", generation: nextGen, identity: verified };
  }

  async switchAccount(input: AccountSwitchInput): Promise<AccountSwitchResult> {
    if (this.isRevokedPhase()) return this.accountSwitchFail("revoked");
    if (input.expectedGeneration !== undefined && input.expectedGeneration !== this.generation) {
      return this.accountSwitchFail("stale_generation");
    }

    const startGen = this.generation;
    const prevIdentity = this.identity;
    let verifiedNext: SessionIdentity | null = input.nextIdentity;
    if (input.verifyAccount) {
      try {
        verifiedNext = await input.verifyAccount(input.nextIdentity, startGen);
      } catch (error) {
        const message = formatLifecycleError(error);
        return this.accountSwitchFail("verification_failed", message);
      }
    }
    if (this.isRevokedPhase()) return this.accountSwitchFail("revoked");
    if (!verifiedNext) return this.accountSwitchFail("verification_failed");
    if (this.generation !== startGen || !isExactSameIdentityState(this.identity, prevIdentity)) {
      return this.accountSwitchFail("stale_generation");
    }

    let previousPurgeStatus: AccountSwitchResult["previousPurgeStatus"] = "none";
    let purgeError: string | undefined;
    if (prevIdentity && !isSameIdentity(prevIdentity, verifiedNext)) {
      await this.adapter.freezeWrites(startGen);
      if (this.isRevokedPhase()) return this.accountSwitchFail("revoked");
      if (input.purgePreviousNamespaces) {
        const res = await this.purgePreviousIdentityNamespaces(prevIdentity, startGen, input.authorization);
        previousPurgeStatus = res.status;
        purgeError = res.error;
      }
      await this.adapter.clearCredentialsAndCaches(prevIdentity);
    }

    const nextGen = this.advanceGeneration();
    const fenceIdentity = prevIdentity && !isSameIdentity(prevIdentity, verifiedNext) ? prevIdentity : null;
    const hasPendingQuarantine = this.quarantinedNamespaces.size > 0;
    const fenceOutcome = await this.persistAndBroadcastGenerationFence({
      generation: nextGen,
      endpoint: fenceIdentity?.endpoint ?? verifiedNext.endpoint,
      accountId: fenceIdentity?.accountId ?? "",
      sessionId: fenceIdentity?.sessionId ?? "",
      ownerKey: fenceIdentity?.ownerKey ?? "",
      reason: "identity_switch",
      retryPending: hasPendingQuarantine,
      quarantinedNamespaces: [...this.quarantinedNamespaces],
      fencedAt: nowIsoFrom(this.adapter),
      ...(purgeError ? { localError: purgeError } : {}),
    });
    const combinedError = [purgeError, fenceOutcome.error].filter(Boolean).join("; ") || undefined;

    this.identity = verifiedNext;
    this.writesFrozen = false;
    this.activeExitGeneration = null;
    this.sharedWritesBlocked = fenceOutcome.sharedBlocked;
    this.retryRequired = hasPendingQuarantine || fenceOutcome.sharedBlocked;
    this.phase = "active";
    this.lastError = combinedError ?? null;
    await input.onActivateAccount?.(verifiedNext, nextGen);
    await this.adapter.releaseWrites(nextGen);
    this.emit();

    return {
      switched: true,
      reason: "switched",
      previousPurgeStatus,
      generation: nextGen,
      identity: verifiedNext,
      ...(combinedError ? { error: combinedError } : {}),
    };
  }

  async handleAuthEvent(event: AuthLifecycleEvent): Promise<AuthEventOutcome> {
    if (event.generation !== undefined && event.generation !== this.generation) {
      return this.buildAuthOutcome("ignored", this.generation, {
        handled: false,
        ignoredReason: "stale_generation",
        preservedLocalWork: true,
      });
    }
    const idCheck = matchesAuthIdentity(this.identity, event.identity, event.kind === "token_revoked");
    if (idCheck !== "match") {
      return this.buildAuthOutcome("ignored", this.generation, {
        handled: false,
        ignoredReason: idCheck,
        preservedLocalWork: true,
      });
    }

    if (event.kind === "resource_forbidden") {
      const scope: ResourceDenialScope = {
        resourceType: event.resourceType,
        resourceId: event.resourceId,
        spaceId: event.spaceId,
      };
      await this.adapter.abortResourceOperation?.(scope);
      await this.adapter.reconcileScopeAccess?.(scope);
      return this.buildAuthOutcome("resource_denied", this.generation, { preservedLocalWork: true });
    }

    if (event.kind === "session_expired" || !EXPLICIT_REVOCATION_CODES.has(event.code.toUpperCase())) {
      this.phase = "paused_session_expired";
      await this.adapter.pauseTransport?.("session_expired");
      this.emit();
      return this.buildAuthOutcome("paused_session_expired", this.generation, { preservedLocalWork: true });
    }

    const revokedIdentity = this.identity;
    if (!revokedIdentity) {
      return this.buildAuthOutcome("ignored", this.generation, {
        handled: false,
        ignoredReason: "no_active_session",
        preservedLocalWork: true,
      });
    }
    return this.executeForcedRevocationWipe(revokedIdentity, event.reason ?? "token_revoked");
  }

  /**
   * Restores an active lifecycle phase and releases paused writes after re-authentication
   * from `paused_session_expired` without advancing past or wiping the live session's stores.
   */
  async resumeAfterRelogin(): Promise<boolean> {
    if (this.isTerminalPhase()) return false;
    const gen = this.generation;
    await this.adapter.releaseWrites(gen);
    if (gen !== this.generation || this.isTerminalPhase()) return false;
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

  private workspaceSwitchFail(
    reason: Exclude<WorkspaceSwitchResult["reason"], "switched">,
    error?: string,
  ): WorkspaceSwitchResult {
    return {
      switched: false,
      reason,
      generation: this.generation,
      identity: this.identity,
      ...(error ? { error } : {}),
    };
  }

  private accountSwitchFail(
    reason: Exclude<AccountSwitchResult["reason"], "switched">,
    error?: string,
  ): AccountSwitchResult {
    return {
      switched: false,
      reason,
      previousPurgeStatus: "none",
      generation: this.generation,
      identity: this.identity,
      ...(error ? { error } : {}),
    };
  }

  private buildAuthOutcome(
    action: AuthEventOutcome["action"],
    generation: number,
    overrides: Partial<AuthEventOutcome>,
  ): AuthEventOutcome {
    return {
      handled: overrides.handled ?? true,
      action,
      generation,
      localCleared: overrides.localCleared ?? false,
      preservedLocalWork: overrides.preservedLocalWork ?? false,
      retryRequired: overrides.retryRequired ?? false,
      failedNamespaces: overrides.failedNamespaces ?? [],
      isolatedDraftCount: overrides.isolatedDraftCount ?? 0,
      isolatedDraftsVerified: overrides.isolatedDraftsVerified ?? false,
      isolatedDraftIds: overrides.isolatedDraftIds ?? [],
      rejectedCandidateCount: overrides.rejectedCandidateCount ?? 0,
      ...(overrides.ignoredReason ? { ignoredReason: overrides.ignoredReason } : {}),
      ...(overrides.peerAckTimedOut !== undefined ? { peerAckTimedOut: overrides.peerAckTimedOut } : {}),
      ...(overrides.localError ? { localError: overrides.localError } : {}),
      ...(overrides.isolationError ? { isolationError: overrides.isolationError } : {}),
    };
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

  private async purgePreviousIdentityNamespaces(
    prevIdentity: SessionIdentity,
    startGen: number,
    authorization: VoluntaryExitAuthorization | undefined,
  ): Promise<{ readonly status: AccountSwitchResult["previousPurgeStatus"]; readonly error?: string | undefined }> {
    const prevNamespaces = this.adapter.listNamespacesForIdentity
      ? await this.adapter.listNamespacesForIdentity(prevIdentity)
      : [];
    const report = await this.collectInspectionReport(startGen, {
      namespacesOverride: prevNamespaces,
      includeSupplemental: false,
    });
    const allowDiscard =
      authorization?.kind === "user_confirmed_discard" &&
      report.totals.inspectionErrors === 0 &&
      report.fingerprint === authorization.report.fingerprint;
    if (!report.blocked || allowDiscard) {
      const purge = await this.deleteNamespacesPhysically(prevNamespaces);
      this.clearSucceededQuarantines(prevNamespaces, purge.failedNamespaces);
      for (const failedNs of purge.failedNamespaces) {
        this.quarantinedNamespaces.add(failedNs);
      }
      await this.safeRecordAudit("identity_switch_purged", "identity_switch", report.totals, startGen);
      return {
        status: purge.localCleared ? "purged" : "purge_failed",
        ...(purge.localError ? { error: purge.localError } : {}),
      };
    }
    await this.safeRecordAudit("identity_switch_deferred", "identity_switch", report.totals, startGen);
    return { status: "deferred_blocked" };
  }

  private async collectInspectionReport(
    gen: number,
    options?: CollectInspectionOptions,
  ): Promise<SessionExitRiskReport> {
    const report = await collectInspectionReportWithAdapter(this.adapter, gen, options);
    this.lastRiskReport = report;
    return report;
  }

  private async executeForcedRevocationWipe(
    revokedIdentity: SessionIdentity,
    reason: SessionExitAuditReason,
  ): Promise<AuthEventOutcome> {
    const nextGen = this.advanceGeneration();
    this.phase = "revoked";
    this.writesFrozen = true;
    await this.adapter.freezeWrites(nextGen);

    const errors: string[] = [];
    let targetNamespaces: readonly string[] = [];
    let listFailed = false;
    try {
      targetNamespaces = this.adapter.listNamespacesForIdentity
        ? await this.adapter.listNamespacesForIdentity(revokedIdentity)
        : await this.adapter.listNamespaces();
    } catch (error) {
      listFailed = true;
      errors.push(`listNamespaces failed: ${formatLifecycleError(error)}`);
    }
    for (const ns of targetNamespaces) this.quarantinedNamespaces.add(ns);
    const wipeTargets = [...new Set([...this.quarantinedNamespaces, ...targetNamespaces])];

    const fenceBase: PersistedGenerationFence = {
      generation: nextGen,
      endpoint: revokedIdentity.endpoint,
      accountId: revokedIdentity.accountId,
      sessionId: revokedIdentity.sessionId,
      ownerKey: revokedIdentity.ownerKey,
      reason,
      retryPending: true,
      quarantinedNamespaces: wipeTargets,
      fencedAt: nowIsoFrom(this.adapter),
    };
    const fenceErr = await this.tryPersistFence(fenceBase);
    if (fenceErr && this.adapter.ephemeralIsolated !== true) {
      this.sharedWritesBlocked = true;
      errors.push(`persistGenerationFence failed: ${fenceErr}`);
    }

    const peerTimeoutMs = this.adapter.peerAckTimeoutMs ?? DEFAULT_PEER_ACK_TIMEOUT_MS;
    const broadcastRes = await runWithBoundedTimeout(
      () => this.adapter.broadcastGenerationFence(nextGen),
      peerTimeoutMs,
    );
    if (broadcastRes.error) errors.push(`broadcastGenerationFence failed: ${broadcastRes.error}`);

    const isolation = await isolateStandalonePersonalDraftsWithAdapter(
      this.adapter,
      revokedIdentity,
      nextGen,
    );
    const escapeBundle = await preserveIsolatedOwnerEscapeBundleWithAdapter(
      this.adapter,
      revokedIdentity,
      wipeTargets,
      nextGen,
    );
    if (escapeBundle.error) errors.push(`escape bundle isolation: ${escapeBundle.error}`);

    let localCleared = false;
    let retryRequired = true;
    let failedNamespaces: readonly string[] = [...this.quarantinedNamespaces];
    try {
      const purge = await this.deleteNamespacesPhysically(wipeTargets);
      this.clearSucceededQuarantines(wipeTargets, purge.failedNamespaces);
      failedNamespaces = purge.failedNamespaces;
      if (purge.localError) errors.push(purge.localError);
      localCleared = !listFailed && purge.localCleared && !this.sharedWritesBlocked;
      retryRequired = listFailed || purge.retryRequired || this.sharedWritesBlocked;
    } finally {
      try {
        await this.adapter.clearCredentialsAndCaches(revokedIdentity);
      } catch (error) {
        localCleared = false;
        retryRequired = true;
        errors.push(`clearCredentialsAndCaches failed: ${formatLifecycleError(error)}`);
      }
    }

    const combinedError = errors.length > 0 ? errors.join("; ") : undefined;
    await this.tryPersistFence({
      ...fenceBase,
      retryPending: retryRequired,
      quarantinedNamespaces: [...this.quarantinedNamespaces],
      ...(combinedError ? { localError: combinedError } : {}),
    });
    await this.safeRecordAudit(
      "forced_revocation",
      reason,
      { pending: 0, conflicts: 0, deadLetters: 0, attachments: 0, mergeReviews: 0, localDrafts: isolation.isolatedDraftCount },
      nextGen,
    );

    this.retryRequired = retryRequired;
    this.lastError = combinedError ?? isolation.isolationError ?? null;
    this.phase = localCleared ? "revoked" : "cleanup_failed";
    this.emit();

    return this.buildAuthOutcome(
      localCleared ? "token_revoked" : "token_revoked_cleanup_failed",
      nextGen,
      {
        localCleared,
        preservedLocalWork: false,
        retryRequired,
        peerAckTimedOut: broadcastRes.timedOut,
        ...(combinedError ? { localError: combinedError } : {}),
        failedNamespaces,
        ...isolation,
      },
    );
  }

  private clearSucceededQuarantines(targets: readonly string[], failed: readonly string[]): void {
    const failedSet = new Set(failed);
    for (const ns of targets) {
      if (!failedSet.has(ns)) this.quarantinedNamespaces.delete(ns);
    }
  }

  private async deleteNamespacesPhysically(namespaces: readonly string[]): Promise<PurgeNamespacesOutcome> {
    const deleteFn = this.adapter.deleteNamespaceStoragePhysically;
    return executePhysicalNamespacePurge(
      typeof deleteFn === "function" ? (ns) => deleteFn(ns) : undefined,
      namespaces,
    );
  }

  private async invokeRemoteRevocation(): Promise<RemoteRevocationResult> {
    try {
      const res = await this.adapter.revokeRemoteSession();
      return res ?? { status: "revoked" };
    } catch (error) {
      const message = formatLifecycleError(error);
      return { status: "failed", error: message };
    }
  }

  private async persistAndBroadcastGenerationFence(fence: PersistedGenerationFence): Promise<{
    readonly sharedBlocked: boolean;
    readonly error?: string | undefined;
  }> {
    const errors: string[] = [];
    let sharedBlocked = false;
    const fenceErr = await this.tryPersistFence(fence);
    if (fenceErr) {
      errors.push(`persistGenerationFence failed: ${fenceErr}`);
      if (this.adapter.ephemeralIsolated !== true) {
        sharedBlocked = true;
      }
    }
    const peerTimeoutMs = this.adapter.peerAckTimeoutMs ?? DEFAULT_PEER_ACK_TIMEOUT_MS;
    const broadcastRes = await runWithBoundedTimeout(
      () => this.adapter.broadcastGenerationFence(fence.generation),
      peerTimeoutMs,
    );
    if (broadcastRes.error) {
      errors.push(`broadcastGenerationFence failed: ${broadcastRes.error}`);
    }
    return {
      sharedBlocked,
      ...(errors.length > 0 ? { error: errors.join("; ") } : {}),
    };
  }

  private async tryPersistFence(fence: PersistedGenerationFence): Promise<string | undefined> {
    try {
      await this.adapter.persistGenerationFence(fence);
      return undefined;
    } catch (error) {
      const message = formatLifecycleError(error);
      return message;
    }
  }

  private async safeRecordAudit(
    kind: SessionExitAuditKind,
    reason: SessionExitAuditReason | null,
    counts: SessionExitAuditCounts,
    generation: number,
  ): Promise<void> {
    try {
      await this.adapter.recordClosedSetAudit({
        at: nowIsoFrom(this.adapter),
        kind,
        reason,
        counts,
        generation,
      });
    } catch (error) {
      this.lastError = `recordClosedSetAudit failed: ${formatLifecycleError(error)}`;
    }
  }
}
