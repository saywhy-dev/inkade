/**
 * In-flight + short cooldown dedupe for repeated submit gestures.
 *
 * A key is released immediately when the task rejects so users can retry after a
 * real failure; a successful task keeps a short cooldown to absorb double clicks.
 */
type SubmissionDedupeResult<T> =
  | { readonly status: "ran"; readonly value: T }
  | { readonly status: "duplicate" };

interface SubmissionDedupe {
  readonly run: <T>(key: string, task: () => Promise<T>) => Promise<SubmissionDedupeResult<T>>;
  readonly isPending: (key: string) => boolean;
  readonly reset: () => void;
}

export function createSubmissionDedupe(options?: {
  readonly cooldownMs?: number | undefined;
  readonly maxEntries?: number | undefined;
  readonly now?: (() => number) | undefined;
}): SubmissionDedupe {
  const cooldownMs = options?.cooldownMs ?? 3_000;
  const maxEntries = options?.maxEntries ?? 200;
  const nowFn = options?.now ?? Date.now;
  const inFlight = new Set<string>();
  const recentSuccess = new Map<string, number>();

  const pruneRecent = (now: number): void => {
    for (const [key, timestamp] of recentSuccess) {
      if (now - timestamp >= cooldownMs) recentSuccess.delete(key);
    }
    while (recentSuccess.size > maxEntries) {
      const oldest = recentSuccess.keys().next().value;
      if (oldest === undefined) break;
      recentSuccess.delete(oldest);
    }
  };

  const run = async <T>(
    key: string,
    task: () => Promise<T>,
  ): Promise<SubmissionDedupeResult<T>> => {
    const now = nowFn();
    pruneRecent(now);
    if (inFlight.has(key)) return { status: "duplicate" };
    const lastSuccess = recentSuccess.get(key);
    if (lastSuccess !== undefined && now - lastSuccess < cooldownMs) {
      return { status: "duplicate" };
    }
    inFlight.add(key);
    try {
      const value = await task();
      recentSuccess.set(key, nowFn());
      return { status: "ran", value };
    } finally {
      inFlight.delete(key);
    }
  };

  return {
    run,
    isPending: (key) => inFlight.has(key),
    reset: () => {
      inFlight.clear();
      recentSuccess.clear();
    },
  };
}
