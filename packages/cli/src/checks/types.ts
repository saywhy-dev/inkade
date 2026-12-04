import type { IsPidAliveFn } from "../nudge.ts";

export type DoctorCheckStatus = "pass" | "warn" | "fail";
export type DoctorCheckId =
  | "server_connectivity"
  | "token_scope"
  | "harness_profile"
  | "nudge_runtime"
  | "sandbox_posture";

export type SandboxPosture = "localhost_isolated" | "dual_origin" | "unknown";

export interface DoctorCheckResult {
  readonly id: DoctorCheckId;
  readonly status: DoctorCheckStatus;
  readonly summary: string;
  readonly details: Readonly<Record<string, unknown>>;
}

export type DoctorFetchFn = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/** Resolved inputs shared by every read-only check module. */
export interface DoctorContext {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly baseUrl: string;
  readonly token: string | undefined;
  readonly fetchImpl: DoctorFetchFn;
  readonly timeoutMs: number;
  readonly homeDir: string;
  readonly configDir: string;
  readonly isPidAlive: IsPidAliveFn;
  readonly targetHarness: string | null;
  readonly platform: string | undefined;
  readonly darwinScutilOutput: string | undefined;
}
