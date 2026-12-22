/**
 * Compute-plane mode. `embedded` (the default) drains `worker_jobs` inside `inkade-api`;
 * `remote` leaves the queue to one or more `inkade-worker` replicas and requires
 * `INKADE_WORKER_SECRET` (validated by the internal worker router in S2-3).
 */
export const WORKER_MODES = {
  byKey: { Embedded: "embedded", Remote: "remote" },
  values: ["embedded", "remote"],
} as const;

export type WorkerMode = (typeof WORKER_MODES.values)[number];

function isWorkerMode(value: string): value is WorkerMode {
  return (WORKER_MODES.values as readonly string[]).includes(value);
}

/** Reads `INKADE_WORKER_MODE`; unknown values fail closed instead of silently picking a mode. */
export function resolveWorkerModeFromEnv(env: Record<string, string | undefined> = process.env): WorkerMode {
  const raw = env.INKADE_WORKER_MODE?.trim().toLowerCase();
  if (!raw) return WORKER_MODES.byKey.Embedded;
  if (!isWorkerMode(raw)) {
    throw new Error(
      `Invalid INKADE_WORKER_MODE "${raw}"; expected one of ${WORKER_MODES.values.join(", ")}`,
    );
  }
  return raw;
}
