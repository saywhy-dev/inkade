import { signOutSession } from "../../lib/api.ts";
import {
  authorizeSessionExitDiscard,
  beginSessionExitGuard,
  cancelSessionExitGuard,
  exportSessionExitBackup,
  SessionExitBlockedError,
  SessionExitExportError,
  syncBeforeSessionExit,
  type SessionExitAuthorization,
  type SessionExitBackupReceipt,
} from "../../lib/sync-runtime/session-exit-guard.ts";
import type { SessionExitRiskReport } from "../../lib/sync-runtime/types.ts";
import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

export type SessionExitPhase =
  | "idle"
  | "checking"
  | "blocked"
  | "syncing"
  | "exporting"
  | "exported"
  | "exiting";

export type SessionExitErrorKey =
  | "sync.sessionExitExportFailed"
  | "sync.sessionExitStillBlocked"
  | "sync.sessionExitUnknownError";

export interface SessionExitGuardState {
  readonly phase: SessionExitPhase;
  readonly report: SessionExitRiskReport | null;
  readonly backup: SessionExitBackupReceipt | null;
  /** Full i18n key for the inline warning; no raw UI copy is stored here. */
  readonly errorKey: SessionExitErrorKey | null;
}

const INITIAL_STATE: SessionExitGuardState = {
  phase: "idle",
  report: null,
  backup: null,
  errorKey: null,
};

let state: SessionExitGuardState = INITIAL_STATE;
let queryClient: QueryClient | undefined;
let openerElement: HTMLElement | null = null;
const listeners = new Set<() => void>();

function restoreOpenerFocus(): void {
  const target = openerElement;
  openerElement = null;
  if (target && typeof target.focus === "function" && target.isConnected) {
    window.requestAnimationFrame(() => {
      if (target.isConnected) target.focus({ preventScroll: true });
    });
  }
}

function emit(next: SessionExitGuardState): void {
  state = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): SessionExitGuardState {
  return state;
}

/** React subscription to the shared session-exit guard state (one dialog for every exit entry). */
export function useSessionExitGuardState(): SessionExitGuardState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function errorKeyFor(error: unknown): SessionExitErrorKey {
  if (error instanceof SessionExitExportError) return "sync.sessionExitExportFailed";
  if (error instanceof SessionExitBlockedError) return "sync.sessionExitStillBlocked";
  return "sync.sessionExitUnknownError";
}

async function runGuardedExit(
  report: SessionExitRiskReport,
  authorizationFactory: (report: SessionExitRiskReport) => SessionExitAuthorization,
): Promise<void> {
  emit({ ...INITIAL_STATE, phase: "exiting", report });
  try {
    await signOutSession(queryClient, authorizationFactory(report));
    emit(INITIAL_STATE);
  } catch (error) {
    const fresh = error instanceof SessionExitBlockedError ? error.report : report;
    emit({
      phase: "blocked",
      report: fresh,
      backup: state.backup,
      errorKey: errorKeyFor(error),
    });
  }
}

/**
 * The single public entry point every active sign-out / account-switch UI must call.
 *
 * Freezes writes, flushes drafts and inspects every namespace and local draft slot that a purge
 * would destroy. A zero-risk report signs out immediately; anything else opens the shared guard
 * dialog and leaves all local data untouched.
 */
export async function requestSessionExit(client: QueryClient): Promise<void> {
  if (state.phase === "checking" || state.phase === "exiting") return;
  if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
    openerElement = document.activeElement;
  }
  queryClient = client;
  emit({ ...INITIAL_STATE, phase: "checking" });
  try {
    const report = await beginSessionExitGuard();
    if (!report.blocked) {
      await runGuardedExit(report, () => ({
        kind: "guard_cleared",
        report,
      }));
      return;
    }
    emit({ phase: "blocked", report, backup: null, errorKey: null });
  } catch (error) {
    emit({ ...INITIAL_STATE, errorKey: errorKeyFor(error) });
  }
}

/** "Sync, re-check, then sign out": only proceeds when the fresh report is completely clear. */
export async function sessionExitSyncAndExit(): Promise<void> {
  const previous = state;
  if (!previous.report) return;
  emit({ ...previous, phase: "syncing", errorKey: null });
  try {
    const report = await syncBeforeSessionExit();
    if (report.blocked) {
      emit({ ...previous, phase: "blocked", report, errorKey: "sync.sessionExitStillBlocked" });
      return;
    }
    await runGuardedExit(report, () => ({ kind: "guard_cleared", report }));
  } catch (error) {
    emit({ ...previous, phase: "blocked", errorKey: errorKeyFor(error) });
  }
}

/** Exports and verifies an offline backup; never clears anything, even on success. */
export async function sessionExitExportBackup(): Promise<void> {
  const previous = state;
  emit({ ...previous, phase: "exporting", errorKey: null });
  try {
    const backup = await exportSessionExitBackup();
    emit({ ...previous, phase: "exported", backup, errorKey: null });
  } catch (error) {
    emit({ ...previous, phase: "blocked", errorKey: errorKeyFor(error) });
  }
}

/** Only enabled after the user explicitly ticks the destructive confirmation checkbox. */
export async function sessionExitConfirmDiscard(): Promise<void> {
  const report = state.report;
  if (!report) return;
  await runGuardedExit(report, authorizeSessionExitDiscard);
}

/** Keeps every local byte exactly as it was and resumes normal syncing. */
export function sessionExitCancel(): void {
  cancelSessionExitGuard();
  queryClient = undefined;
  emit(INITIAL_STATE);
  restoreOpenerFocus();
}

/** Resets the shared dialog state when its host unmounts, without touching session data. */
export function resetSessionExitGuardState(): void {
  cancelSessionExitGuard();
  queryClient = undefined;
  openerElement = null;
  emit(INITIAL_STATE);
}
