export function isHostnameBlocked(hostname: string, patterns: readonly string[]): boolean {
  const normalizedHost = hostname.trim().toLowerCase();
  if (!normalizedHost || patterns.length === 0) return false;
  for (const raw of patterns) {
    const pattern = raw.trim().toLowerCase();
    if (!pattern) continue;
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(2);
      if (normalizedHost === suffix || normalizedHost.endsWith(`.${suffix}`)) {
        return true;
      }
    } else if (normalizedHost === pattern) {
      return true;
    }
  }
  return false;
}
