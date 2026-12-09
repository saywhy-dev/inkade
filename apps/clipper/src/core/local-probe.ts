import { DEFAULT_SERVER_URL, normalizeBaseUrl } from "@inkade/core";
import type { FetchLike } from "@inkade/sdk";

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

async function probeSingleCandidate(
  fetchFn: FetchLike | typeof fetch,
  rawCandidate: string,
): Promise<LocalInkadeProbeResult | null> {
  const base = normalizeBaseUrl(rawCandidate);
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 1500) : undefined;
  try {
    const res = await fetchFn(`${base}/api/v1/health`, {
      method: "GET",
      ...(controller ? { signal: controller.signal } : {}),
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
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Probes all local candidate ports in parallel (capped at ~1.5s worst-case)
 * while preserving deterministic priority order across candidates.
 */
export async function probeLocalInkadeServers(
  fetchFn: FetchLike | typeof fetch = globalThis.fetch,
  candidates: readonly string[] = DEFAULT_LOCAL_SERVER_CANDIDATES,
): Promise<LocalInkadeProbeResult | null> {
  if (candidates.length === 0) return null;
  const results = await Promise.all(
    candidates.map((candidate) => probeSingleCandidate(fetchFn, candidate)),
  );
  return results.find((item): item is LocalInkadeProbeResult => item !== null) ?? null;
}
