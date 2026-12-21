import { DEFAULT_SERVER_URL, ignoreExpectedError, normalizeBaseUrl } from "@inkade/core/pure";
import { composeSignalWithDeadline, type FetchLike } from "@inkade/sdk";

export interface LocalInkadeProbeResult {
  readonly serverUrl: string;
  readonly service: string;
  readonly dialect: string;
}

const DEFAULT_LOCAL_SERVER_CANDIDATES = [
  DEFAULT_SERVER_URL,
  "http://localhost:3456",
  "http://127.0.0.1:4100",
  "http://localhost:4100",
] as const;

const DEFAULT_LOCAL_PROBE_TIMEOUT_MS = 1_500;

async function probeSingleCandidate(
  fetchFn: FetchLike | typeof fetch,
  rawCandidate: string,
  callerSignal?: AbortSignal,
): Promise<LocalInkadeProbeResult | null> {
  if (callerSignal?.aborted) return null;
  const base = normalizeBaseUrl(rawCandidate);
  const composed = composeSignalWithDeadline(callerSignal, DEFAULT_LOCAL_PROBE_TIMEOUT_MS, {
    message: `Local server probe timed out after ${DEFAULT_LOCAL_PROBE_TIMEOUT_MS}ms`,
  });
  try {
    const res = await fetchFn(`${base}/api/v1/health`, {
      method: "GET",
      signal: composed.signal,
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      readonly ok?: boolean;
      readonly service?: string;
      readonly dialect?: string;
    };
    if (body?.ok) {
      return {
        serverUrl: base,
        service: body.service ?? "inkade",
        dialect: body.dialect ?? "sqlite",
      };
    }
    return null;
  } catch (err) {
    ignoreExpectedError(err, composed.signal.aborted ? "abort_cancelled" : "network_offline");
    return null;
  } finally {
    composed.cleanup();
  }
}

/**
 * Probes all local candidate ports in parallel (capped at ~1.5s worst-case)
 * while preserving deterministic priority order across candidates and honoring caller cancellation.
 */
export async function probeLocalInkadeServers(
  fetchFn: FetchLike | typeof fetch = globalThis.fetch,
  candidates: readonly string[] = DEFAULT_LOCAL_SERVER_CANDIDATES,
  signal?: AbortSignal,
): Promise<LocalInkadeProbeResult | null> {
  if (candidates.length === 0 || signal?.aborted) return null;
  const results = await Promise.all(
    candidates.map((candidate) => probeSingleCandidate(fetchFn, candidate, signal)),
  );
  return results.find((item): item is LocalInkadeProbeResult => item !== null) ?? null;
}
