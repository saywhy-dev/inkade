/**
 * Linear-time glob matching.
 *
 * `picomatch` compiles globs to backtracking regular expressions, so a pattern such as
 * `*a` repeated N times matched against a non-matching path costs exponential time
 * (measured 208 ms at 8 segments / 40 chars, minutes at embed-sized URLs). This module
 * keeps the same glob semantics but matches with an O(pattern x target) dynamic program,
 * behind hard input guards and a compiled-pattern LRU cache.
 */

const MAX_GLOB_PATTERN_CHARS = 256;
const MAX_GLOB_TARGET_CHARS = 2048;
const MAX_GLOB_WILDCARD_TOKENS = 8;
const MAX_GLOB_BRACE_ALTERNATIVES = 16;
const GLOB_CACHE_LIMIT = 512;

type GlobToken =
  | { readonly kind: "literal"; readonly ch: string }
  | { readonly kind: "any" }
  | { readonly kind: "segment" }
  | { readonly kind: "deep" }
  | {
      readonly kind: "class";
      readonly negated: boolean;
      readonly chars: ReadonlySet<string>;
      readonly ranges: ReadonlyArray<readonly [string, string]>;
    };

type GlobProgram = ReadonlyArray<GlobToken>;

const globCache = new Map<string, ReadonlyArray<GlobProgram> | null>();

/** Counts wildcard tokens (`*`, `**`, `?`, `[...]`) after brace expansion is ignored. */
function countWildcardTokens(pattern: string): number {
  let count = 0;
  let escaped = false;
  let inClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern.charAt(i);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "*") {
      count += 1;
      while (pattern[i + 1] === "*") i += 1;
      continue;
    }
    if (ch === "?" || ch === "[") {
      count += 1;
      if (ch === "[") inClass = true;
    }
  }
  return count;
}

/** Cheap, allocation-free guard evaluated before any matcher is compiled. */
export function isSafeGlobPattern(pattern: string): boolean {
  if (typeof pattern !== "string") return false;
  const trimmed = pattern.trim();
  if (!trimmed || trimmed.length > MAX_GLOB_PATTERN_CHARS) return false;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  return countWildcardTokens(trimmed) <= MAX_GLOB_WILDCARD_TOKENS;
}

/** Expands `{a,b}` alternatives with a hard cap so brace nesting cannot explode. */
function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf("{");
  if (open === -1) return [pattern];
  const close = pattern.indexOf("}", open + 1);
  if (close === -1) return [pattern];
  const body = pattern.slice(open + 1, close);
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  const options = body.split(",");
  if (options.length < 2 || options.some((option) => option.includes("{") || option.includes("}"))) {
    return [pattern];
  }
  const results: string[] = [];
  for (const option of options) {
    for (const expanded of expandBraces(`${head}${option}${tail}`)) {
      results.push(expanded);
      if (results.length > MAX_GLOB_BRACE_ALTERNATIVES) return [pattern];
    }
  }
  return results;
}

function parseClass(
  pattern: string,
  start: number,
): { readonly token: GlobToken; readonly end: number } | null {
  // `start` points at `[`; returns the parsed token plus the index of its `]`.
  let i = start + 1;
  let negated = false;
  // picomatch parity: only `[^...]` negates, `[!ab]` lists `!`, `a` and `b`.
  if (pattern[i] === "^") {
    negated = true;
    i += 1;
  }
  const chars = new Set<string>();
  const ranges: Array<readonly [string, string]> = [];
  let closed = false;
  while (i < pattern.length) {
    const ch = pattern.charAt(i);
    if (ch === "]") {
      closed = true;
      break;
    }
    if (ch === "\\" && i + 1 < pattern.length) {
      chars.add(pattern.charAt(i + 1));
      i += 2;
      continue;
    }
    if (pattern[i + 1] === "-" && pattern[i + 2] !== undefined && pattern[i + 2] !== "]") {
      ranges.push([ch, pattern.charAt(i + 2)]);
      i += 3;
      continue;
    }
    chars.add(ch);
    i += 1;
  }
  if (!closed) return null;
  return { token: { kind: "class", negated, chars, ranges }, end: i };
}

function tokenize(expanded: string): GlobProgram {
  const tokens: GlobToken[] = [];
  for (let i = 0; i < expanded.length; i += 1) {
    const ch = expanded.charAt(i);
    if (ch === "\\" && i + 1 < expanded.length) {
      tokens.push({ kind: "literal", ch: expanded.charAt(i + 1) });
      i += 1;
      continue;
    }
    if (ch === "*") {
      const isDeep = expanded[i + 1] === "*";
      tokens.push({ kind: isDeep ? "deep" : "segment" });
      if (isDeep) i += 1;
      continue;
    }
    if (ch === "?") {
      tokens.push({ kind: "any" });
      continue;
    }
    if (ch === "[") {
      const parsed = parseClass(expanded, i);
      if (!parsed) {
        tokens.push({ kind: "literal", ch });
        continue;
      }
      tokens.push(parsed.token);
      i = parsed.end;
      continue;
    }
    tokens.push({ kind: "literal", ch });
  }
  return tokens;
}

function classMatches(
  token: Extract<GlobToken, { kind: "class" }>,
  ch: string,
): boolean {
  let matched = token.chars.has(ch);
  if (!matched) {
    for (const [from, to] of token.ranges) {
      if (ch >= from && ch <= to) {
        matched = true;
        break;
      }
    }
  }
  return token.negated ? !matched : matched;
}

function matchesProgram(tokens: GlobProgram, target: string): boolean {
  const n = target.length;
  const m = tokens.length;
  // reach[i] of the column currently being built: tokens j..m-1 match target[i..].
  // Column m (no tokens left) matches only the end of the target.
  let next: Uint8Array = new Uint8Array(n + 1);
  next[n] = 1;
  let farther: Uint8Array | null = null;

  for (let j = m - 1; j >= 0; j -= 1) {
    const token = tokens[j];
    if (!token) continue;
    const cur = new Uint8Array(n + 1);
    // `**/` may match zero path segments and a trailing `/**` may match nothing, so
    // both `**` + `/` and `/` + `**` get an epsilon transition past both tokens.
    const following = tokens[j + 1];
    const epsilonSkip =
      (token.kind === "deep" && following?.kind === "literal" && following.ch === "/") ||
      (token.kind === "literal" && token.ch === "/" && following?.kind === "deep")
        ? farther
        : null;

    for (let i = n; i >= 0; i -= 1) {
      const ch = target.charAt(i);
      let ok = false;
      switch (token.kind) {
        case "literal":
          ok = i < n && ch === token.ch && next[i + 1] === 1;
          break;
        case "any":
          ok = i < n && ch !== "/" && next[i + 1] === 1;
          break;
        case "class":
          ok = i < n && classMatches(token, ch) && next[i + 1] === 1;
          break;
        case "segment":
          ok = next[i] === 1 || (i < n && ch !== "/" && cur[i + 1] === 1);
          break;
        case "deep":
          ok = next[i] === 1 || (i < n && cur[i + 1] === 1);
          break;
      }
      if (!ok && epsilonSkip && epsilonSkip[i] === 1) ok = true;
      cur[i] = ok ? 1 : 0;
    }

    farther = next;
    next = cur;
  }

  return next[0] === 1;
}

function compileGlob(pattern: string): ReadonlyArray<GlobProgram> | null {
  const cached = globCache.get(pattern);
  if (cached !== undefined) return cached;

  const alternatives = expandBraces(pattern);
  let compiled: ReadonlyArray<GlobProgram> | null = null;
  if (alternatives.length <= MAX_GLOB_BRACE_ALTERNATIVES) {
    compiled = alternatives.map(tokenize);
    if (compiled.some((program) => program.length > MAX_GLOB_PATTERN_CHARS)) {
      compiled = null;
    }
  }

  if (globCache.size >= GLOB_CACHE_LIMIT) {
    const oldest = globCache.keys().next();
    if (!oldest.done) globCache.delete(oldest.value);
  }
  globCache.set(pattern, compiled);
  return compiled;
}

/**
 * Evaluates a glob pattern against a file/repository path. Returns `false` for oversize
 * or pathological patterns instead of spending unbounded time in a backtracking matcher.
 */
export function matchGlob(pattern: string, target: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed || typeof target !== "string" || !target) return false;
  if (target.length > MAX_GLOB_TARGET_CHARS) return false;
  if (!isSafeGlobPattern(trimmed)) return false;

  const programs = compileGlob(trimmed);
  if (!programs) return false;

  const normalizedTarget = target.replace(/\\/g, "/");
  return programs.some((program) => matchesProgram(program, normalizedTarget));
}
