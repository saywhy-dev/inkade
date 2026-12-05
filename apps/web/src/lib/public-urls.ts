/**
 * Single source of truth for constructing human-facing public share URLs (`/share/<token>`).
 * Never hand-build `/api/v1/public/shares/<token>` URLs in UI copy or share buttons.
 */
export function buildPublicShareUrl(baseUrl: string, token: string): string {
  const trimmed = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const path = `/share/${encodeURIComponent(token)}`;
  return trimmed ? `${trimmed}${path}` : path;
}
