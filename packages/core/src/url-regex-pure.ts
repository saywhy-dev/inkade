/**
 * Zod-free safe regular-expression guard and LRU compiler. Kept separate from `url.ts`
 * so lightweight hosts (Clipper content scripts) never pull the zod runtime.
 */

const MAX_REGEX_PATTERN_CHARS = 256;
const REGEX_CACHE_LIMIT = 512;

export const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f]/;

const safeRegexCache = new Map<string, RegExp | null>();

function rememberRegex(key: string, value: RegExp | null): RegExp | null {
  if (safeRegexCache.size >= REGEX_CACHE_LIMIT) {
    const oldest = safeRegexCache.keys().next();
    if (!oldest.done) safeRegexCache.delete(oldest.value);
  }
  safeRegexCache.set(key, value);
  return value;
}

/** Consumes a group prefix (`?:`, `?=`, `?!`, `?<=`, `?<!`, `?<name>`) so its `?` is not read as a quantifier. */
function skipGroupPrefix(pattern: string, openIndex: number): number {
  if (pattern.charAt(openIndex + 1) !== "?") return openIndex;
  if (pattern.charAt(openIndex + 2) !== "<") return openIndex + 1;
  const next = pattern.charAt(openIndex + 3);
  if (next === "=" || next === "!") return openIndex + 3;
  const nameEnd = pattern.indexOf(">", openIndex + 3);
  return nameEnd === -1 ? pattern.length : nameEnd;
}

type GroupFlags = [boolean, boolean, boolean]; // [unbounded, alternation, bounded]
type PendingRisk = 0 | 1 | 2 | 3; // 0=none, 1=bounded, 2=soft, 3=hard

function closeRegexGroup(groups: GroupFlags[]): PendingRisk | -1 {
  const closed = groups.pop();
  if (!closed) return -1;
  const risk: PendingRisk = closed[0] ? 3 : closed[1] ? 2 : closed[2] ? 1 : 0;
  if (risk !== 0 && groups.length > 0) {
    const parent = groups.at(-1);
    if (!parent) return -1;
    if (closed[0]) parent[0] = true;
    if (closed[1]) parent[1] = true;
    parent[2] = true;
  }
  return risk;
}

function readRegexQuantifier(pattern: string, index: number): number {
  // Returns encoded step: 0 = not a quantifier, >0 = bounded (endIdx + 1), <0 = unbounded (-(endIdx + 1)).
  const ch = pattern.charAt(index);
  if (ch === "*" || ch === "+") return -(index + 1);
  if (ch === "?") return index + 1;
  if (ch === "{") {
    const bounds = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(index));
    if (bounds) {
      const end = index + bounds[0].length;
      return bounds[2] === "" ? -end : end;
    }
  }
  return 0;
}

/**
 * Static guard for user-supplied regular expressions. Refuses quantified groups that
 * already contain a quantifier or an alternation, backreferences and more than one
 * unbounded quantifier — the shapes that turn a 40 character URL into quadratic or
 * exponential backtracking.
 */
export function isSafeRegexPattern(pattern: string): boolean {
  if (typeof pattern !== "string" || !pattern) return false;
  if (pattern.length > MAX_REGEX_PATTERN_CHARS) return false;
  if (CONTROL_OR_SPACE.test(pattern)) return false;
  // Backreferences cannot be bounded by this check.
  if (/\\[1-9]|\\k</.test(pattern)) return false;

  let unboundedQuantifiers = 0;
  const groups: GroupFlags[] = [];
  let pendingRisk: PendingRisk = 0;
  let escaped = false;
  let inClass = false;

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern.charAt(i);
    if (escaped) {
      escaped = false;
      pendingRisk = 0;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      pendingRisk = 0;
      continue;
    }
    if (ch === "(") {
      groups.push([false, false, false]);
      pendingRisk = 0;
      i = skipGroupPrefix(pattern, i);
      continue;
    }
    if (ch === ")") {
      const nextRisk = closeRegexGroup(groups);
      if (nextRisk === -1) return false;
      pendingRisk = nextRisk;
      continue;
    }
    if (ch === "|") {
      const parent = groups.at(-1);
      if (parent) parent[1] = true;
      pendingRisk = 0;
      continue;
    }

    const q = readRegexQuantifier(pattern, i);
    if (q === 0) {
      pendingRisk = 0;
      continue;
    }
    const unbounded = q < 0;
    i = (unbounded ? -q : q) - 1;
    // `(a+)+` / `(a{1,5}){1,5}` explode, `(a|aa)+` overlaps, `(www\.|m\.)?` is safe.
    if (pendingRisk === 3 || pendingRisk === 1 || (pendingRisk === 2 && unbounded)) return false;
    const parent = groups.at(-1);
    if (unbounded) {
      if (++unboundedQuantifiers > 1) return false;
      if (parent) parent[0] = true;
    } else if (parent) {
      parent[2] = true;
    }
    pendingRisk = 0;
  }

  return !escaped && !inClass && groups.length === 0;
}

/** Compiles a pattern only when {@link isSafeRegexPattern} accepts it (512 entry LRU). */
export function compileSafeRegex(pattern: string, flags = "i"): RegExp | null {
  if (!isSafeRegexPattern(pattern)) return null;
  const key = `${flags}\u0000${pattern}`;
  const cached = safeRegexCache.get(key);
  if (cached !== undefined) return cached;
  try {
    return rememberRegex(key, new RegExp(pattern, flags));
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return rememberRegex(key, null);
  }
}
