export function findMatchingBlockPatterns(
  hostname: string,
  patterns: readonly string[],
): string[] {
  const normalizedHost = hostname.trim().toLowerCase();
  if (!normalizedHost || patterns.length === 0) return [];
  const matches: string[] = [];
  for (const raw of patterns) {
    const pattern = raw.trim().toLowerCase();
    if (!pattern) continue;
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(2);
      if (normalizedHost === suffix || normalizedHost.endsWith(`.${suffix}`)) {
        matches.push(pattern);
      }
    } else if (normalizedHost === pattern) {
      matches.push(pattern);
    }
  }
  return matches;
}

export function isHostnameBlocked(hostname: string, patterns: readonly string[]): boolean {
  return findMatchingBlockPatterns(hostname, patterns).length > 0;
}
