import { maskApiKey } from "@inkade/core";
import { fetchJsonSafely, type ServerConnectivityOutcome } from "./server-connectivity.ts";
import type { DoctorCheckResult, DoctorContext } from "./types.ts";

export async function buildTokenScopeCheck(
  ctx: DoctorContext,
  server: ServerConnectivityOutcome,
): Promise<DoctorCheckResult> {
  const maskedTokenPrefix = ctx.token ? maskApiKey(ctx.token) : null;

  if (!server.serverReachable) {
    return {
      id: "token_scope",
      status: "warn",
      summary: ctx.token
        ? `Skipped live token verification while server is unreachable (token ${maskedTokenPrefix})`
        : "No token configured and server is unreachable",
      details: {
        tokenConfigured: Boolean(ctx.token),
        tokenPrefix: maskedTokenPrefix,
        verified: false,
      },
    };
  }

  const whoamiRes = await fetchJsonSafely(ctx.fetchImpl, `${ctx.baseUrl}/api/v1/whoami`, {
    token: ctx.token,
    timeoutMs: ctx.timeoutMs,
  });

  if (whoamiRes.ok && whoamiRes.data) {
    const scopeObj =
      typeof whoamiRes.data.scope === "object" && whoamiRes.data.scope !== null
        ? (whoamiRes.data.scope as Record<string, unknown>)
        : {};
    const visibleSpaces = Array.isArray(whoamiRes.data.visibleSpaces)
      ? (whoamiRes.data.visibleSpaces as Record<string, unknown>[])
      : [];
    const permission = typeof scopeObj.permission === "string" ? scopeObj.permission : "unknown";
    const principalKind =
      typeof whoamiRes.data.principalKind === "string" ? whoamiRes.data.principalKind : "unknown";
    const tokenName = typeof whoamiRes.data.tokenName === "string" ? whoamiRes.data.tokenName : null;
    const allowedEntityTypes = Array.isArray(scopeObj.allowedEntityTypes)
      ? scopeObj.allowedEntityTypes
      : null;
    const emptyEntityScope = Array.isArray(allowedEntityTypes) && allowedEntityTypes.length === 0;
    const baseSummary = ctx.token
      ? `Token ${maskedTokenPrefix} active (${tokenName ?? principalKind}, permission=${permission}, spaces=${visibleSpaces.length})`
      : `Authenticated via ${server.authMode ?? principalKind} session (permission=${permission}, spaces=${visibleSpaces.length})`;

    return {
      id: "token_scope",
      status: emptyEntityScope ? "warn" : "pass",
      summary: emptyEntityScope
        ? `${baseSummary} (warning: allowedEntityTypes=[] yields fail-closed zero entity access)`
        : baseSummary,
      details: {
        tokenConfigured: Boolean(ctx.token),
        tokenPrefix: maskedTokenPrefix,
        verified: true,
        principalKind,
        tokenName,
        permission,
        allowedSpaceIds: scopeObj.spaceIds ?? null,
        allowedEntityTypes,
        denyHardDelete: scopeObj.denyHardDelete ?? null,
        allowGovernanceMutation: scopeObj.allowGovernanceMutation === true,
        visibleSpaces: visibleSpaces.map((sp) => ({
          id: sp.id ?? null,
          slug: sp.slug ?? null,
          name: sp.name ?? null,
        })),
      },
    };
  }

  if (ctx.token) {
    return {
      id: "token_scope",
      status: "fail",
      summary: `Configured token ${maskedTokenPrefix} rejected by /api/v1/whoami (${whoamiRes.error ?? `HTTP ${whoamiRes.status}`})`,
      details: {
        tokenConfigured: true,
        tokenPrefix: maskedTokenPrefix,
        verified: false,
        httpStatus: whoamiRes.status,
        error: whoamiRes.error ?? null,
      },
    };
  }

  return {
    id: "token_scope",
    status: "warn",
    summary: "No INKADE_TOKEN configured and server requires authentication",
    details: {
      tokenConfigured: false,
      tokenPrefix: null,
      verified: false,
      httpStatus: whoamiRes.status,
    },
  };
}
