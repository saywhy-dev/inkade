import { parseApiErrorFromResponse } from "@inkade/sdk";
import type { DoctorCheckResult, DoctorContext, DoctorFetchFn } from "./types.ts";

export interface ServerConnectivityOutcome {
  readonly check: DoctorCheckResult;
  readonly serverReachable: boolean;
  readonly authMode: string | null;
}

export async function fetchJsonSafely(
  fetchImpl: DoctorFetchFn,
  url: string,
  options: {
    readonly token?: string | undefined;
    readonly timeoutMs: number;
  },
): Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly data?: Record<string, unknown> | undefined;
  readonly error?: string | undefined;
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  timer.unref?.();

  try {
    const headers: Record<string, string> = { accept: "application/json" };
    if (options.token) {
      headers.authorization = `Bearer ${options.token}`;
    }
    const res = await fetchImpl(url, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      const apiError = await parseApiErrorFromResponse(res, `HTTP ${res.status}`);
      return {
        ok: false,
        status: res.status,
        error: apiError.message,
      };
    }
    const text = await res.text();
    let parsed: Record<string, unknown> | undefined;
    try {
      const jsonVal = JSON.parse(text) as unknown;
      if (typeof jsonVal === "object" && jsonVal !== null && !Array.isArray(jsonVal)) {
        parsed = jsonVal as Record<string, unknown>;
      }
    } catch {
      parsed = undefined;
    }
    return {
      ok: true,
      status: res.status,
      data: parsed,
    };
  } catch (err) {
    // intentional-fallback: best-effort operation failed; return structured fallback result
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function buildServerConnectivityCheck(
  ctx: DoctorContext,
): Promise<ServerConnectivityOutcome> {
  const [healthRes, bootstrapRes, connectStatusRes] = await Promise.all([
    fetchJsonSafely(ctx.fetchImpl, `${ctx.baseUrl}/api/v1/health`, { timeoutMs: ctx.timeoutMs }),
    fetchJsonSafely(ctx.fetchImpl, `${ctx.baseUrl}/api/v1/bootstrap`, {
      timeoutMs: ctx.timeoutMs,
    }),
    fetchJsonSafely(ctx.fetchImpl, `${ctx.baseUrl}/api/v1/connect/status`, {
      token: ctx.token,
      timeoutMs: ctx.timeoutMs,
    }),
  ]);

  const serverReachable = healthRes.ok && bootstrapRes.ok && healthRes.data?.ok === true;
  const serverVersion =
    typeof connectStatusRes.data?.serverVersion === "string"
      ? connectStatusRes.data.serverVersion
      : null;
  const authMode =
    typeof bootstrapRes.data?.authMode === "string" ? bootstrapRes.data.authMode : null;
  const initialized =
    typeof bootstrapRes.data?.initialized === "boolean" ? bootstrapRes.data.initialized : null;
  const workspaceObj =
    typeof bootstrapRes.data?.workspace === "object" && bootstrapRes.data.workspace !== null
      ? (bootstrapRes.data.workspace as Record<string, unknown>)
      : null;

  const check: DoctorCheckResult = serverReachable
    ? {
        id: "server_connectivity",
        status: "pass",
        summary: `Reachable at ${ctx.baseUrl}${serverVersion ? ` (v${serverVersion})` : ""}`,
        details: {
          baseUrl: ctx.baseUrl,
          reachable: true,
          service: healthRes.data?.service ?? "inkade-server",
          dialect: healthRes.data?.dialect ?? null,
          serverVersion,
          initialized,
          authMode,
          workspaceId: workspaceObj?.id ?? null,
          workspaceName: workspaceObj?.name ?? null,
        },
      }
    : {
        id: "server_connectivity",
        status: "fail",
        summary: `Failed to reach Inkade server at ${ctx.baseUrl}: ${healthRes.error ?? bootstrapRes.error ?? "unreachable"}`,
        details: {
          baseUrl: ctx.baseUrl,
          reachable: false,
          healthStatus: healthRes.status,
          healthError: healthRes.error ?? null,
          bootstrapStatus: bootstrapRes.status,
          bootstrapError: bootstrapRes.error ?? null,
        },
      };

  return { check, serverReachable, authMode };
}
