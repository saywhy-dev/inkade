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

export async function probeLocalInkadeServers(
  fetchFn: FetchLike | typeof fetch = globalThis.fetch,
  candidates: readonly string[] = DEFAULT_LOCAL_SERVER_CANDIDATES,
): Promise<LocalInkadeProbeResult | null> {
  for (const rawCandidate of candidates) {
    const base = normalizeBaseUrl(rawCandidate);
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 1500) : undefined;
    try {
      const res = await fetchFn(`${base}/api/v1/health`, {
        method: "GET",
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (!res.ok) continue;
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
    } catch {
      // try next candidate
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  return null;
}
