import { InkadeError } from "@inkade/core";

/**
 * Compute-plane mode. `embedded` (the default) drains `worker_jobs` inside `inkade-api`;
 * `remote` leaves the queues to one or more `inkade-worker` replicas and requires
 * `INKADE_WORKER_SECRET` so `/internal/worker/*` is the only way in.
 */
export const WORKER_MODES = {
  byKey: { Embedded: "embedded", Remote: "remote" },
  values: ["embedded", "remote"],
} as const;

export type WorkerMode = (typeof WORKER_MODES.values)[number];

/** Shortest acceptable `INKADE_WORKER_SECRET`; Hono still compares it in constant time. */
export const MIN_WORKER_SECRET_LENGTH = 32;

export interface WorkerRuntimeConfig {
  readonly mode: WorkerMode;
  /** `undefined` means `/internal/worker/*` is disabled and every endpoint answers `404`. */
  readonly secret: string | undefined;
}

function isWorkerMode(value: string): value is WorkerMode {
  return (WORKER_MODES.values as readonly string[]).includes(value);
}

/** Reads `INKADE_WORKER_MODE`; unknown values fail closed instead of silently picking a mode. */
export function resolveWorkerModeFromEnv(
  env: Record<string, string | undefined> = process.env,
): WorkerMode {
  const raw = env.INKADE_WORKER_MODE?.trim().toLowerCase();
  if (!raw) return WORKER_MODES.byKey.Embedded;
  if (!isWorkerMode(raw)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid INKADE_WORKER_MODE "${raw}"; expected one of ${WORKER_MODES.values.join(", ")}`,
    );
  }
  return raw;
}

export interface ResolveWorkerRuntimeConfigInput {
  readonly env?: Record<string, string | undefined> | undefined;
  /** Explicit mode (tests / embedders); still validated exactly like the env value. */
  readonly mode?: WorkerMode | undefined;
  /**
   * Explicit secret (tests / embedders); still validated exactly like the env value. `null` is a
   * deliberate "disable `/internal/worker/*`" decision and never falls back to the environment —
   * a desktop sidecar must not expose the worker surface just because the host exported one.
   */
  readonly secret?: string | null | undefined;
}

/**
 * Single startup gate for the compute plane:
 *
 * - `remote` without a secret (or with a secret shorter than 32 characters) fails closed, because
 *   an API that refuses every worker `401`s forever instead of degrading honestly;
 * - `embedded` without a secret keeps `/internal/worker/*` disabled (`404` on every endpoint);
 * - an explicit `secret: null` always means "disabled", even when the environment carries a
 *   valid `INKADE_WORKER_SECRET`: an embedder's decision outranks ambient host variables;
 * - any explicitly configured but too-short secret fails closed in both modes: a 6-character value
 *   is a typo, not a deliberate "no secret".
 */
export function resolveWorkerRuntimeConfig(
  input: ResolveWorkerRuntimeConfigInput = {},
): WorkerRuntimeConfig {
  const env = input.env ?? process.env;
  const mode = input.mode ?? resolveWorkerModeFromEnv(env);
  const rawSecret =
    input.secret === null ? undefined : (input.secret ?? env.INKADE_WORKER_SECRET);
  const secret = rawSecret?.trim();
  const secretLength = secret === undefined ? 0 : secret.length;
  if (secretLength > 0 && secretLength < MIN_WORKER_SECRET_LENGTH) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `INKADE_WORKER_SECRET must be at least ${MIN_WORKER_SECRET_LENGTH} characters when configured`,
    );
  }
  if (mode === WORKER_MODES.byKey.Remote && secretLength === 0) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "INKADE_WORKER_SECRET is required when INKADE_WORKER_MODE=remote",
    );
  }
  return { mode, secret: secretLength > 0 ? secret : undefined };
}
