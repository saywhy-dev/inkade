import { useSyncExternalStore } from "react";

export type ConnectivityPhase =
  | "online"
  | "reconnecting"
  | "offline_local"
  | "server_unreachable"
  | "auth_expired"
  | "auth_revoked";

export type RealtimeConnectivityState =
  | "connected"
  | "connecting"
  | "reconnecting"
  | "fatal"
  | "disconnected";

export interface SyncAuthActionSignal {
  readonly kind: "session_expired" | "token_revoked";
  readonly reason?: string | undefined;
}

export interface PwaUpdateSignal {
  readonly available: boolean;
  readonly hasPendingOrDirty: boolean;
  readonly dismissed: boolean;
  readonly updating: boolean;
}

export interface SafariItpSignal {
  readonly risk: boolean;
  readonly hasPendingOutbox: boolean;
  readonly dismissed: boolean;
}

export interface DomainMigrationSignal {
  readonly previousOrigin: string;
  readonly nextOrigin: string;
  readonly ignored: boolean;
}

export interface SessionConnectivitySignals {
  readonly navigatorOnline: boolean;
  readonly authOfflineFallback: boolean;
  readonly serverUnreachable: boolean;
  readonly realtimeState: RealtimeConnectivityState;
  readonly realtimeAttempt: number;
  readonly syncAuthAction: SyncAuthActionSignal | null;
  readonly quotaDegradedLevel: 0 | 1 | 2 | 3;
  readonly pwaUpdate: PwaUpdateSignal;
  readonly safariItp: SafariItpSignal;
  readonly domainMigration: DomainMigrationSignal | null;
  readonly droppedLegacyMutations: { readonly count: number; readonly dismissed: boolean };
  readonly reauthModalOpen: boolean;
}

export type DeriveConnectivityPhaseInput = Omit<
  SessionConnectivitySignals,
  "serverUnreachable" | "droppedLegacyMutations"
> & {
  readonly serverUnreachable?: boolean | undefined;
};

export interface SessionConnectivityState extends SessionConnectivitySignals {
  readonly phase: ConnectivityPhase;
}

export type GlobalStatusBannerKind =
  | "auth_revoked"
  | "auth_expired"
  | "offline_local"
  | "server_unreachable"
  | "reconnecting"
  | "quota_degraded"
  | "dropped_legacy_mutations"
  | "domain_migration"
  | "pwa_update"
  | "safari_itp";

export type GlobalStatusBannerTone = "danger" | "warning" | "info";

export type GlobalStatusBannerModel =
  | { readonly kind: "auth_revoked"; readonly tone: "danger"; readonly reason?: string | undefined }
  | { readonly kind: "auth_expired"; readonly tone: "warning"; readonly reason?: string | undefined }
  | { readonly kind: "offline_local"; readonly tone: "warning" }
  | { readonly kind: "server_unreachable"; readonly tone: "warning" }
  | { readonly kind: "reconnecting"; readonly tone: "warning"; readonly attempt: number }
  | { readonly kind: "quota_degraded"; readonly tone: "danger" | "warning"; readonly level: 1 | 2 | 3 }
  | { readonly kind: "dropped_legacy_mutations"; readonly tone: "warning"; readonly count: number }
  | {
      readonly kind: "domain_migration";
      readonly tone: "info";
      readonly previousOrigin: string;
      readonly nextOrigin: string;
    }
  | {
      readonly kind: "pwa_update";
      readonly tone: "warning" | "info";
      readonly hasPendingOrDirty: boolean;
      readonly updating: boolean;
    }
  | { readonly kind: "safari_itp"; readonly tone: "warning"; readonly hasPendingOutbox: boolean };

/**
 * Pure finite-state derivation arbitrating Auth, Offline, Server reachability, and Realtime SSE
 * into a single canonical phase. Auth rejection suppresses false offline/SSE-fatal noise.
 */
export function deriveConnectivityPhase(signals: DeriveConnectivityPhaseInput): ConnectivityPhase {
  if (signals.syncAuthAction?.kind === "token_revoked") return "auth_revoked";
  if (signals.syncAuthAction?.kind === "session_expired") return "auth_expired";
  if (signals.authOfflineFallback || !signals.navigatorOnline) return "offline_local";
  if (signals.serverUnreachable) return "server_unreachable";
  if (signals.realtimeState === "fatal") return "auth_expired";
  if (signals.realtimeState === "reconnecting") return "reconnecting";
  return "online";
}

function selectOnlineAdvisoryBanner(
  state: SessionConnectivityState,
): GlobalStatusBannerModel | null {
  if (state.quotaDegradedLevel !== 0) {
    return {
      kind: "quota_degraded",
      tone: state.quotaDegradedLevel === 3 ? "danger" : "warning",
      level: state.quotaDegradedLevel,
    };
  }
  if (state.droppedLegacyMutations.count > 0 && !state.droppedLegacyMutations.dismissed) {
    return {
      kind: "dropped_legacy_mutations",
      tone: "warning",
      count: state.droppedLegacyMutations.count,
    };
  }
  if (state.domainMigration !== null && !state.domainMigration.ignored) {
    return {
      kind: "domain_migration",
      tone: "info",
      previousOrigin: state.domainMigration.previousOrigin,
      nextOrigin: state.domainMigration.nextOrigin,
    };
  }
  if (state.pwaUpdate.available && !state.pwaUpdate.dismissed) {
    return {
      kind: "pwa_update",
      tone: state.pwaUpdate.hasPendingOrDirty ? "warning" : "info",
      hasPendingOrDirty: state.pwaUpdate.hasPendingOrDirty,
      updating: state.pwaUpdate.updating,
    };
  }
  if (state.safariItp.risk && !state.safariItp.dismissed) {
    return {
      kind: "safari_itp",
      tone: "warning",
      hasPendingOutbox: state.safariItp.hasPendingOutbox,
    };
  }
  return null;
}

/**
 * Single-channel global banner selector (Budget = 1).
 * Priority: auth_revoked > auth_expired > offline_local > server_unreachable > reconnecting
 * > quota_degraded (level >= 1) > domain_migration > pwa_update > safari_itp > null.
 */
export function selectTopGlobalBanner(
  state: SessionConnectivityState,
): GlobalStatusBannerModel | null {
  switch (state.phase) {
    case "auth_revoked":
      return {
        kind: "auth_revoked",
        tone: "danger",
        ...(state.syncAuthAction?.reason !== undefined
          ? { reason: state.syncAuthAction.reason }
          : {}),
      };
    case "auth_expired":
      return {
        kind: "auth_expired",
        tone: "warning",
        ...(state.syncAuthAction?.reason !== undefined
          ? { reason: state.syncAuthAction.reason }
          : {}),
      };
    case "offline_local":
      return { kind: "offline_local", tone: "warning" };
    case "server_unreachable":
      return { kind: "server_unreachable", tone: "warning" };
    case "reconnecting":
      return { kind: "reconnecting", tone: "warning", attempt: state.realtimeAttempt };
    case "online":
      return selectOnlineAdvisoryBanner(state);
  }
}

function createInitialSignals(): SessionConnectivitySignals {
  return {
    navigatorOnline: typeof navigator === "undefined" ? true : navigator.onLine !== false,
    authOfflineFallback: false,
    serverUnreachable: false,
    realtimeState: "disconnected",
    realtimeAttempt: 0,
    syncAuthAction: null,
    quotaDegradedLevel: 0,
    pwaUpdate: { available: false, hasPendingOrDirty: false, dismissed: false, updating: false },
    safariItp: { risk: false, hasPendingOutbox: false, dismissed: false },
    domainMigration: null,
    droppedLegacyMutations: { count: 0, dismissed: false },
    reauthModalOpen: false,
  };
}

function buildState(signals: SessionConnectivitySignals): SessionConnectivityState {
  return { ...signals, phase: deriveConnectivityPhase(signals) };
}

function areStatesEqual(a: SessionConnectivityState, b: SessionConnectivityState): boolean {
  return (
    a.phase === b.phase &&
    a.navigatorOnline === b.navigatorOnline &&
    a.authOfflineFallback === b.authOfflineFallback &&
    a.serverUnreachable === b.serverUnreachable &&
    a.realtimeState === b.realtimeState &&
    a.realtimeAttempt === b.realtimeAttempt &&
    a.syncAuthAction?.kind === b.syncAuthAction?.kind &&
    a.syncAuthAction?.reason === b.syncAuthAction?.reason &&
    a.quotaDegradedLevel === b.quotaDegradedLevel &&
    a.droppedLegacyMutations.count === b.droppedLegacyMutations.count &&
    a.droppedLegacyMutations.dismissed === b.droppedLegacyMutations.dismissed &&
    a.pwaUpdate.available === b.pwaUpdate.available &&
    a.pwaUpdate.hasPendingOrDirty === b.pwaUpdate.hasPendingOrDirty &&
    a.pwaUpdate.dismissed === b.pwaUpdate.dismissed &&
    a.pwaUpdate.updating === b.pwaUpdate.updating &&
    a.safariItp.risk === b.safariItp.risk &&
    a.safariItp.hasPendingOutbox === b.safariItp.hasPendingOutbox &&
    a.safariItp.dismissed === b.safariItp.dismissed &&
    a.domainMigration?.previousOrigin === b.domainMigration?.previousOrigin &&
    a.domainMigration?.nextOrigin === b.domainMigration?.nextOrigin &&
    a.domainMigration?.ignored === b.domainMigration?.ignored &&
    a.reauthModalOpen === b.reauthModalOpen
  );
}

function areBannersEqual(
  a: GlobalStatusBannerModel | null,
  b: GlobalStatusBannerModel | null,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind || a.tone !== b.tone) return false;
  switch (a.kind) {
    case "auth_revoked":
      return b.kind === "auth_revoked" && a.reason === b.reason;
    case "auth_expired":
      return b.kind === "auth_expired" && a.reason === b.reason;
    case "offline_local":
    case "server_unreachable":
      return true;
    case "reconnecting":
      return b.kind === "reconnecting" && a.attempt === b.attempt;
    case "quota_degraded":
      return b.kind === "quota_degraded" && a.level === b.level;
    case "dropped_legacy_mutations":
      return b.kind === "dropped_legacy_mutations" && a.count === b.count;
    case "domain_migration":
      return (
        b.kind === "domain_migration" &&
        a.previousOrigin === b.previousOrigin &&
        a.nextOrigin === b.nextOrigin
      );
    case "pwa_update":
      return (
        b.kind === "pwa_update" &&
        a.hasPendingOrDirty === b.hasPendingOrDirty &&
        a.updating === b.updating
      );
    case "safari_itp":
      return b.kind === "safari_itp" && a.hasPendingOutbox === b.hasPendingOutbox;
  }
}

let currentState: SessionConnectivityState = buildState(createInitialSignals());
let currentTopBanner: GlobalStatusBannerModel | null = selectTopGlobalBanner(currentState);
const listeners = new Set<() => void>();

function commitSignals(nextSignals: SessionConnectivitySignals): void {
  const nextState = buildState(nextSignals);
  if (areStatesEqual(currentState, nextState)) return;
  currentState = nextState;
  const nextBanner = selectTopGlobalBanner(nextState);
  if (!areBannersEqual(currentTopBanner, nextBanner)) {
    currentTopBanner = nextBanner;
  }
  for (const listener of listeners) {
    listener();
  }
}

export const sessionConnectivityStore = {
  getState: (): SessionConnectivityState => currentState,
  getTopBanner: (): GlobalStatusBannerModel | null => currentTopBanner,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  setSyncAuthAction: (syncAuthAction: SyncAuthActionSignal | null): void => {
    commitSignals({ ...currentState, syncAuthAction });
  },
  setAuthOfflineFallback: (authOfflineFallback: boolean): void => {
    commitSignals({ ...currentState, authOfflineFallback });
  },
  setServerUnreachable: (serverUnreachable: boolean): void => {
    commitSignals({ ...currentState, serverUnreachable });
  },
  setRealtimeState: (realtimeState: RealtimeConnectivityState, attempt?: number): void => {
    let nextAttempt = currentState.realtimeAttempt;
    if (attempt !== undefined) nextAttempt = attempt;
    else if (realtimeState === "connected") nextAttempt = 0;
    commitSignals({ ...currentState, realtimeState, realtimeAttempt: nextAttempt });
  },
  setNavigatorOnline: (navigatorOnline: boolean): void => {
    commitSignals({ ...currentState, navigatorOnline });
  },
  setQuotaDegradedLevel: (quotaDegradedLevel: 0 | 1 | 2 | 3): void => {
    commitSignals({ ...currentState, quotaDegradedLevel });
  },
  setPwaUpdate: (patch: Partial<PwaUpdateSignal>): void => {
    commitSignals({ ...currentState, pwaUpdate: { ...currentState.pwaUpdate, ...patch } });
  },
  setSafariItp: (patch: Partial<SafariItpSignal>): void => {
    commitSignals({ ...currentState, safariItp: { ...currentState.safariItp, ...patch } });
  },
  setDomainMigration: (domainMigration: DomainMigrationSignal | null): void => {
    commitSignals({ ...currentState, domainMigration });
  },
  setDroppedLegacyMutations: (patch: {
    readonly count?: number | undefined;
    readonly dismissed?: boolean | undefined;
  }): void => {
    commitSignals({
      ...currentState,
      droppedLegacyMutations: {
        count: patch.count ?? currentState.droppedLegacyMutations.count,
        dismissed: patch.dismissed ?? currentState.droppedLegacyMutations.dismissed,
      },
    });
  },
  openReauthModal: (): void => {
    commitSignals({ ...currentState, reauthModalOpen: true });
  },
  closeReauthModal: (): void => {
    commitSignals({ ...currentState, reauthModalOpen: false });
  },
  resetAfterRelogin: (): void => {
    const nextRealtimeState: RealtimeConnectivityState =
      currentState.realtimeState === "fatal" || currentState.realtimeState === "reconnecting"
        ? "connecting"
        : currentState.realtimeState;
    commitSignals({
      ...currentState,
      syncAuthAction: null,
      authOfflineFallback: false,
      serverUnreachable: false,
      realtimeState: nextRealtimeState,
      realtimeAttempt: 0,
      reauthModalOpen: false,
    });
  },
  resetForTests: (): void => {
    commitSignals(createInitialSignals());
  },
};

export function useSessionConnectivity(): SessionConnectivityState {
  return useSyncExternalStore(
    sessionConnectivityStore.subscribe,
    sessionConnectivityStore.getState,
    sessionConnectivityStore.getState,
  );
}

export function useTopGlobalBanner(): GlobalStatusBannerModel | null {
  return useSyncExternalStore(
    sessionConnectivityStore.subscribe,
    sessionConnectivityStore.getTopBanner,
    sessionConnectivityStore.getTopBanner,
  );
}
