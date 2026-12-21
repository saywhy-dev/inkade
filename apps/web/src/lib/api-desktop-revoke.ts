import { AUDIT_PRINCIPAL_KINDS, normalizeBaseUrl } from "@inkade/core";
import { createInkadeClient, type FetchLike, InkadeApiError } from "@inkade/sdk";
import { getAppBasePath } from "@inkade/editor/base-path";

export function resolveClientBaseUrl(desktopServerUrl: string | null): string {
  if (desktopServerUrl && /^https?:\/\//i.test(desktopServerUrl)) {
    return normalizeBaseUrl(desktopServerUrl);
  }
  return getAppBasePath();
}

export async function bestEffortRevokeDesktopToken(
  desktopToken: string,
  desktopServerUrl: string | null,
  sessionBearerToken: string | null,
  sidecarFetch?: FetchLike,
): Promise<void> {
  try {
    const baseUrl = resolveClientBaseUrl(desktopServerUrl);
    const desktopClient = createInkadeClient({
      baseUrl,
      token: desktopToken,
      ...(sidecarFetch ? { fetch: sidecarFetch } : {}),
    });
    const whoami = await desktopClient.auth.whoami();
    if (whoami.principalKind !== AUDIT_PRINCIPAL_KINDS.byKey.Token || !whoami.tokenId) return;

    const sessionToken =
      sessionBearerToken && !sessionBearerToken.startsWith("ink_emb_")
        ? sessionBearerToken
        : undefined;
    const sessionClient = createInkadeClient({
      baseUrl,
      credentials: "include",
      ...(sessionToken ? { token: sessionToken } : {}),
      ...(sidecarFetch ? { fetch: sidecarFetch } : {}),
    });
    try {
      await sessionClient.tokens.revoke(whoami.tokenId);
    } catch (err) {
      if (
        err instanceof InkadeApiError &&
        (err.status === 401 || err.status === 403) &&
        desktopToken !== sessionBearerToken
      ) {
        await desktopClient.tokens.revoke(whoami.tokenId).catch(() => undefined);
      }
    }
  } catch {
    // Best-effort revocation must never block local sign-out cleanup
  }
}
