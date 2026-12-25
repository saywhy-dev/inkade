import type {
  countTokens as Cl100kCountTokens,
  decode as Cl100kDecode,
  encode as Cl100kEncode,
} from "gpt-tokenizer/encoding/cl100k_base";
import { computeUtf8ByteLength } from "./utf8-pure.ts";

export { computeUtf8ByteLength };

export type TokenCountingMode = "bpe" | "estimate";
export type ChunkTokenCounterMode = TokenCountingMode;

export interface BpeCodecApi {
  readonly countTokens: typeof Cl100kCountTokens;
  readonly encode: typeof Cl100kEncode;
  readonly decode: typeof Cl100kDecode;
}

interface BpeRequire {
  (specifier: string): unknown;
  readonly resolve?: (specifier: string) => string;
}

interface BuiltinModuleHost {
  readonly getBuiltinModule?: (id: string) => {
    readonly createRequire?: (url: string) => BpeRequire;
  };
}

export const MAX_BPE_COUNT_INPUT_CHARS = 16_384;

const TOKENIZER_SPECIFIER = "gpt-tokenizer/encoding/cl100k_base";

/**
 * ASCII token-run weights calibrated against `cl100k_base` so normal prose, CJK, and code keep
 * >=75% of real BPE capacity when truncated through `estimateTokensPractical`.
 */
const LOWER_WEIGHT = 0.135;
const UPPER_WEIGHT = 0.34;
const DIGIT_WEIGHT = 0.43;
const SPACE_WEIGHT = 0.13;
const NEWLINE_WEIGHT = 0.5;
const PUNCT_HIGH_WEIGHT = 1.25;
const PUNCT_LOW_WEIGHT = 0.75;
const PERIOD_WEIGHT = 0.5;
const BRACKET_WEIGHT = 0.5;
const CJK_WEIGHT = 1.2;
const EXT_A_WEIGHT = 2.9;
const KANA_HANGUL_WEIGHT = 1.5;
const FULLWIDTH_WEIGHT = 1.2;
const LATIN2_WEIGHT = 1.3;
const OTHER_BMP_WEIGHT = 1.7;
const ASTRAL_WEIGHT = 3.8;
const LONE_SURROGATE_WEIGHT = 2.4;

/**
 * Dense character-class transitions (random base64/hex/alternating runs) are charged a
 * per-transition surcharge that fades out for word-like runs such as camelCase identifiers.
 */
const TRANSITION_HIGH_SURCHARGE = 0.75;
const TRANSITION_FADE_START = 1.8;
const TRANSITION_FADE_END = 2.4;
const ISOLATED_WORD_FLOOR = 1.0;
const ISOLATED_CJK_FLOOR = 2.0;

let configuredMode: TokenCountingMode = "estimate";
let cachedBpeCodec: BpeCodecApi | null | undefined;
let lastBpeLoadError: unknown;
let lastBpeResolveError: unknown;
let bpeCodecLoaderOverride: (() => BpeCodecApi | null) | undefined;

function isValidBpeCodec(candidate: unknown): candidate is BpeCodecApi {
  if (typeof candidate !== "object" || candidate === null) return false;
  const rec = candidate as Record<string, unknown>;
  return (
    typeof rec.countTokens === "function" &&
    typeof rec.encode === "function" &&
    typeof rec.decode === "function"
  );
}

function isSplitWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x0a || code === 0x09 || code === 0x0d;
}

function collectBpeAnchorUrls(baseUrl: string): readonly string[] {
  const anchors = [baseUrl];
  const seen = new Set<string>(anchors);
  for (const rel of [
    "../../../packages/core/package.json",
    "../../packages/core/package.json",
  ]) {
    const url = new URL(rel, baseUrl).href;
    if (!seen.has(url)) {
      seen.add(url);
      anchors.push(url);
    }
  }
  return anchors;
}

function resolveCreateRequire(): ((url: string) => BpeRequire) | null {
  const hostProcess = (globalThis as { readonly process?: BuiltinModuleHost }).process;
  const nodeModule = hostProcess?.getBuiltinModule?.("module");
  const createRequire = nodeModule?.createRequire;
  if (typeof createRequire !== "function") {
    lastBpeResolveError = new Error(
      "Node/Bun module loader (process.getBuiltinModule('module').createRequire) is unavailable.",
    );
    return null;
  }
  return createRequire;
}

/**
 * Verifies that `gpt-tokenizer/encoding/cl100k_base` is resolvable from the current runtime
 * (including isolated dist layouts via `packages/core/package.json` anchors) **without loading
 * the vocabulary**. Startup calls this and pays 0 MB of tokenizer memory.
 */
export function verifyBpeCodecResolvable(): boolean {
  if (bpeCodecLoaderOverride) {
    lastBpeResolveError = undefined;
    return true;
  }
  if (typeof TextEncoder !== "function" || typeof TextDecoder !== "function") {
    lastBpeResolveError = new Error(
      "TextEncoder/TextDecoder are unavailable in this runtime.",
    );
    return false;
  }
  try {
    const createRequire = resolveCreateRequire();
    if (!createRequire) return false;
    let firstError: unknown;
    for (const anchorUrl of collectBpeAnchorUrls(import.meta.url)) {
      try {
        const req = createRequire(anchorUrl);
        if (typeof req.resolve !== "function") {
          firstError ??= new Error(
            `Module loader for anchor "${anchorUrl}" does not expose resolve().`,
          );
          continue;
        }
        req.resolve(TOKENIZER_SPECIFIER);
        lastBpeResolveError = undefined;
        return true;
      } catch (err) {
        firstError ??= err;
      }
    }
    lastBpeResolveError =
      firstError ??
      new Error(`Unable to resolve "${TOKENIZER_SPECIFIER}" from any anchor URL.`);
    return false;
  } catch (err) {
    lastBpeResolveError = err;
    return false;
  }
}

function loadDefaultBpeCodec(): BpeCodecApi | null {
  // `gpt-tokenizer` constructs `new TextDecoder` / `new TextEncoder` at import time;
  // guard on their existence so stripped runtimes (e.g. Hermes) fail cleanly instead of crashing.
  if (typeof TextEncoder !== "function" || typeof TextDecoder !== "function") {
    lastBpeLoadError = new Error(
      "TextEncoder/TextDecoder are unavailable in this runtime.",
    );
    return null;
  }
  try {
    const createRequire = resolveCreateRequire();
    if (!createRequire) {
      lastBpeLoadError = lastBpeResolveError;
      return null;
    }
    let firstError: unknown;
    for (const anchorUrl of collectBpeAnchorUrls(import.meta.url)) {
      try {
        const req = createRequire(anchorUrl);
        const loaded: unknown = req(TOKENIZER_SPECIFIER);
        if (!isValidBpeCodec(loaded)) {
          firstError ??= new Error(
            `Loaded "${TOKENIZER_SPECIFIER}" module does not expose countTokens/encode/decode functions.`,
          );
          continue;
        }
        lastBpeLoadError = undefined;
        return loaded;
      } catch (err) {
        firstError ??= err;
      }
    }
    lastBpeLoadError =
      firstError ?? new Error(`Unable to resolve "${TOKENIZER_SPECIFIER}" from any anchor URL.`);
    return null;
  } catch (err) {
    lastBpeLoadError = err;
    return null;
  }
}

function resolveBpeCodec(): BpeCodecApi | null {
  if (cachedBpeCodec !== undefined) {
    return cachedBpeCodec;
  }
  if (bpeCodecLoaderOverride) {
    try {
      const loaded = bpeCodecLoaderOverride();
      if (!isValidBpeCodec(loaded)) {
        lastBpeLoadError = new Error(
          loaded === null
            ? `Custom BPE codec loader returned null for "${TOKENIZER_SPECIFIER}".`
            : `Custom BPE codec loader returned an invalid codec for "${TOKENIZER_SPECIFIER}".`,
        );
        cachedBpeCodec = null;
        return null;
      }
      lastBpeLoadError = undefined;
      cachedBpeCodec = loaded;
      return loaded;
    } catch (err) {
      lastBpeLoadError = err;
      cachedBpeCodec = null;
      return null;
    }
  }
  cachedBpeCodec = loadDefaultBpeCodec();
  return cachedBpeCodec;
}

/**
 * Loads and validates the `cl100k_base` BPE codec, throwing an explicit fail-closed
 * error when the runtime cannot provide `gpt-tokenizer/encoding/cl100k_base`.
 */
export function requireBpeCodec(): BpeCodecApi {
  const codec = resolveBpeCodec();
  if (codec) return codec;
  const message =
    `Token counting mode "bpe" requires "${TOKENIZER_SPECIFIER}", which could not be loaded in this runtime.`;
  if (lastBpeLoadError !== undefined) {
    throw new Error(message, { cause: lastBpeLoadError });
  }
  throw new Error(message);
}

/**
 * Pure read-only query returning the currently active token counting mode.
 * Defaults to `"estimate"` and never triggers loading `gpt-tokenizer`.
 */
export function getTokenCountingMode(): TokenCountingMode {
  return configuredMode;
}

/**
 * Explicitly configures the process-wide token counting mode.
 * Switching to `"bpe"` only verifies module resolvability (zero vocabulary load); the codec
 * is lazily loaded on the first real `countBpeTokens` / `truncateToTokenBudget` call.
 * Fails closed (throws and leaves the previous mode intact) when unresolvable.
 */
export function configureTokenCountingMode(mode: TokenCountingMode): TokenCountingMode {
  if (mode === "estimate") {
    configuredMode = "estimate";
    return configuredMode;
  }
  if (!verifyBpeCodecResolvable()) {
    const message =
      `Token counting mode "bpe" requires "${TOKENIZER_SPECIFIER}", which could not be resolved in this runtime.`;
    if (lastBpeResolveError !== undefined) {
      throw new Error(message, { cause: lastBpeResolveError });
    }
    throw new Error(message);
  }
  configuredMode = "bpe";
  return configuredMode;
}

/**
 * Test seam for injecting a custom `cl100k_base` codec loader (or failure path).
 * Clears any cached codec immediately so the next real `"bpe"` count invokes the loader.
 * While set, `verifyBpeCodecResolvable()` treats the module as resolvable without invoking it.
 */
export function setBpeCodecLoaderForTests(
  loader: (() => BpeCodecApi | null) | undefined,
): void {
  bpeCodecLoaderOverride = loader;
  cachedBpeCodec = undefined;
  lastBpeLoadError = undefined;
  lastBpeResolveError = undefined;
}

/**
 * Test seam resetting token counting back to default `"estimate"` mode with empty caches.
 */
export function resetTokenCountingForTests(): void {
  configuredMode = "estimate";
  cachedBpeCodec = undefined;
  lastBpeLoadError = undefined;
  lastBpeResolveError = undefined;
  bpeCodecLoaderOverride = undefined;
}

/**
 * Slices up to `maxChars` UTF-16 code units without splitting a trailing surrogate pair.
 */
export function sliceUtf16Clean(text: string, maxChars: number): string {
  if (maxChars <= 0 || !text) return "";
  if (text.length <= maxChars) return text;
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

/**
 * Finds a surrogate-pair-safe slice boundary up to `maxSliceChars` ahead of `start`,
 * preferring to split before the start of a whitespace run within the trailing 15%
 * so `cl100k_base` preserves leading-space and multi-newline tokens across windows.
 */
export function findBoundedUtf16SliceEnd(
  text: string,
  start: number,
  maxSliceChars: number,
): number {
  const rawEnd = Math.min(text.length, start + maxSliceChars);
  if (rawEnd >= text.length) return text.length;
  let end = rawEnd;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  const searchFloor = Math.max(start + Math.floor(maxSliceChars * 0.85), start + 1);
  for (let idx = end - 1; idx >= searchFloor; idx -= 1) {
    if (isSplitWhitespace(text.charCodeAt(idx))) {
      while (idx > start && isSplitWhitespace(text.charCodeAt(idx - 1))) {
        idx -= 1;
      }
      if (idx > start) {
        return idx;
      }
      break;
    }
  }
  return end;
}

function bmpUtf8Bytes(code: number): number {
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  return 3;
}

function classifyBmpTokenWeight(code: number): number {
  if (code >= 0x41 && code <= 0x5a) return UPPER_WEIGHT;
  if (code >= 0x61 && code <= 0x7a) return LOWER_WEIGHT;
  if (code >= 0x30 && code <= 0x39) return DIGIT_WEIGHT;
  if (code < 0x80) return PUNCT_LOW_WEIGHT;
  if (code < 0x800) return LATIN2_WEIGHT;
  if (code >= 0x4e00 && code <= 0x9fff) return CJK_WEIGHT;
  if (code >= 0x3400 && code <= 0x4dbf) return EXT_A_WEIGHT;
  if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af)) {
    return KANA_HANGUL_WEIGHT;
  }
  if (code >= 0xff00 && code <= 0xffef) return FULLWIDTH_WEIGHT;
  if (code >= 0x3000 && code <= 0x303f) return FULLWIDTH_WEIGHT;
  return OTHER_BMP_WEIGHT;
}

/**
 * Isolated CJK characters surrounded by ASCII/punctuation are commonly split into 2 BPE
 * tokens (instead of merging with neighboring CJK), so apply a small isolated-character floor.
 */
function bmpTokenWeightAt(text: string, index: number, code: number, minIndex = 0): number {
  let weight = classifyBmpTokenWeight(code);
  if (code >= 0x4e00 && code <= 0x9fff) {
    const prev = index > minIndex ? text.charCodeAt(index - 1) : -1;
    const next = index + 1 < text.length ? text.charCodeAt(index + 1) : -1;
    const prevCjk = prev >= 0x4e00 && prev <= 0x9fff;
    const nextCjk = next >= 0x4e00 && next <= 0x9fff;
    if (!prevCjk && !nextCjk) weight = Math.max(weight, ISOLATED_CJK_FLOOR);
  }
  return weight;
}

function asciiRunClass(code: number): number {
  if (code >= 0x61 && code <= 0x7a) return 0;
  if (code >= 0x41 && code <= 0x5a) return 1;
  if (code >= 0x30 && code <= 0x39) return 2;
  return -1;
}

function isAsciiAlnum(code: number): boolean {
  return asciiRunClass(code) >= 0;
}

function nextAlnumRunLen(text: string, start: number): number {
  let len = 0;
  while (len < 4 && start + len < text.length && isAsciiAlnum(text.charCodeAt(start + len))) {
    len += 1;
  }
  return len;
}

function asciiPunctWeight(text: string, index: number, prevRunLen: number): number {
  const code = text.charCodeAt(index);
  if (code === 0x2e) return PERIOD_WEIGHT;
  const prevAdj = index > 0 && isAsciiAlnum(text.charCodeAt(index - 1));
  const nextAdj = index + 1 < text.length && isAsciiAlnum(text.charCodeAt(index + 1));
  if (prevAdj && nextAdj && prevRunLen <= 3 && nextAlnumRunLen(text, index + 1) <= 3) {
    return PUNCT_HIGH_WEIGHT;
  }
  if (code === 0x28 || code === 0x29 || code === 0x7b || code === 0x7d) {
    return BRACKET_WEIGHT;
  }
  return PUNCT_LOW_WEIGHT;
}

function runFlushScore(
  text: string,
  runStart: number,
  runLen: number,
  runBase: number,
  runTrans: number,
  afterCode: number,
  boundaryStart = 0,
): number {
  const avgSegLen = runLen / (runTrans + 1);
  const surcharge =
    avgSegLen >= TRANSITION_FADE_END
      ? 0
      : TRANSITION_HIGH_SURCHARGE *
        Math.min(
          1,
          Math.max(
            0,
            (TRANSITION_FADE_END - avgSegLen) /
              (TRANSITION_FADE_END - TRANSITION_FADE_START),
          ),
        );
  let score = runBase + runTrans * surcharge;
  if (runLen === 1) {
    const before = runStart === boundaryStart ? 0x20 : text.charCodeAt(runStart - 1);
    if (asciiRunClass(before) < 0 && asciiRunClass(afterCode) < 0) {
      score = Math.max(score, ISOLATED_WORD_FLOOR);
    }
  }
  return score;
}

/**
 * Pure TypeScript, zero-vocabulary token estimator calibrated against `cl100k_base`.
 * Keeps normal prose/CJK/code capacity >=75% of real BPE while charging O(N) transition and
 * isolated-word floors so pathological strings (`a1a1`, hex/SHA-256, base64/URL, single-char
 * word runs) stay within `1.15x` of real `cl100k_base` tokens. Zero-allocation and bounded
 * above by `computeUtf8ByteLength(text)`.
 */
export function estimateTokensPractical(text: string): number {
  if (!text) return 0;
  let score = 0;
  let utf8Bytes = 0;
  let runStart = 0;
  let runLen = 0;
  let runBase = 0;
  let runTrans = 0;
  let runPrevClass = -1;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    let weight: number;
    let bytes: number;
    let step = 1;
    let inRun = false;
    let cls = -1;
    if (code < 0x80) {
      const rawCls = asciiRunClass(code);
      if (rawCls >= 0) {
        inRun = true;
        cls = rawCls;
        weight = classifyBmpTokenWeight(code);
      } else if (code === 0x20 || code === 0x09) {
        weight = SPACE_WEIGHT;
      } else if (code === 0x0a || code === 0x0d) {
        weight = NEWLINE_WEIGHT;
      } else {
        weight = asciiPunctWeight(text, i, runLen);
      }
      bytes = 1;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        weight = ASTRAL_WEIGHT;
        bytes = 4;
        step = 2;
      } else {
        weight = LONE_SURROGATE_WEIGHT;
        bytes = 3;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      weight = LONE_SURROGATE_WEIGHT;
      bytes = 3;
    } else {
      weight = bmpTokenWeightAt(text, i, code);
      bytes = bmpUtf8Bytes(code);
    }

    if (!inRun && runLen > 0) {
      score += runFlushScore(text, runStart, runLen, runBase, runTrans, code);
      runLen = 0;
      runBase = 0;
      runTrans = 0;
      runPrevClass = -1;
    }
    if (inRun) {
      if (runLen === 0) runStart = i;
      runLen += 1;
      runBase += weight;
      if (runPrevClass !== -1 && cls !== runPrevClass) runTrans += 1;
      runPrevClass = cls;
    } else {
      score += weight;
    }
    utf8Bytes += bytes;
    i += step;
  }
  if (runLen > 0) {
    score += runFlushScore(text, runStart, runLen, runBase, runTrans, 0x20);
  }
  return Math.min(utf8Bytes, Math.max(1, Math.ceil(score)));
}

/**
 * Explicit byte hard-upper-bound helper: because `cl100k_base` contains all 256 single-byte
 * tokens, no string can exceed its UTF-8 byte length in tokens. This is **not** the default
 * truncation ruler (it would throw away ~3/4 of Chinese/English capacity); use it only for
 * explicit extreme-memory byte caps.
 */
export function estimateTokenUpperBound(text: string): number {
  if (!text) return 0;
  return computeUtf8ByteLength(text);
}

function findMaxUtf8PrefixEnd(text: string, maxBytes: number): number {
  let bytes = 0;
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    let charBytes = 3;
    let step = 1;
    if (code < 0x80) {
      charBytes = 1;
    } else if (code < 0x800) {
      charBytes = 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(idx + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        charBytes = 4;
        step = 2;
      } else {
        charBytes = 3;
      }
    }
    if (bytes + charBytes > maxBytes) {
      break;
    }
    bytes += charBytes;
    idx += step;
  }
  return idx;
}

function stepBackUtf16(text: string, end: number): number {
  if (end <= 0) return 0;
  let prev = end - 1;
  const code = text.charCodeAt(prev);
  if (code >= 0xdc00 && code <= 0xdfff && prev > 0) {
    const high = text.charCodeAt(prev - 1);
    if (high >= 0xd800 && high <= 0xdbff) prev -= 1;
  }
  return prev;
}

function findMaxEstimatePrefixEnd(
  text: string,
  limit: number,
  startIndex = 0,
): number {
  let score = 0;
  let utf8Bytes = 0;
  let bestEnd = startIndex;
  let runStart = 0;
  let runLen = 0;
  let runBase = 0;
  let runTrans = 0;
  let runPrevClass = -1;
  let lastCode = -1;
  let lastIndex = -1;
  let lastStep = 1;
  let i = startIndex;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    let weight: number;
    let bytes: number;
    let step = 1;
    let inRun = false;
    let cls = -1;
    if (code < 0x80) {
      const rawCls = asciiRunClass(code);
      if (rawCls >= 0) {
        inRun = true;
        cls = rawCls;
        weight = classifyBmpTokenWeight(code);
      } else if (code === 0x20 || code === 0x09) {
        weight = SPACE_WEIGHT;
      } else if (code === 0x0a || code === 0x0d) {
        weight = NEWLINE_WEIGHT;
      } else {
        weight = asciiPunctWeight(text, i, runLen);
      }
      bytes = 1;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        weight = ASTRAL_WEIGHT;
        bytes = 4;
        step = 2;
      } else {
        weight = LONE_SURROGATE_WEIGHT;
        bytes = 3;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      weight = LONE_SURROGATE_WEIGHT;
      bytes = 3;
    } else {
      weight = bmpTokenWeightAt(text, i, code, startIndex);
      bytes = bmpUtf8Bytes(code);
    }

    if (!inRun && runLen > 0) {
      score += runFlushScore(text, runStart, runLen, runBase, runTrans, code, startIndex);
      runLen = 0;
      runBase = 0;
      runTrans = 0;
      runPrevClass = -1;
    }
    if (inRun) {
      if (runLen === 0) runStart = i;
      runLen += 1;
      runBase += weight;
      if (runPrevClass !== -1 && cls !== runPrevClass) runTrans += 1;
      runPrevClass = cls;
    } else {
      score += weight;
    }
    utf8Bytes += bytes;
    lastCode = code;
    lastIndex = i;
    lastStep = step;
    i += step;

    let prefixScore = score;
    if (lastCode >= 0x4e00 && lastCode <= 0x9fff) {
      const nextIdx = lastIndex + lastStep;
      if (nextIdx < text.length) {
        const nextCode = text.charCodeAt(nextIdx);
        if (nextCode >= 0x4e00 && nextCode <= 0x9fff) {
          const prev = lastIndex > startIndex ? text.charCodeAt(lastIndex - 1) : -1;
          if (!(prev >= 0x4e00 && prev <= 0x9fff)) {
            prefixScore += ISOLATED_CJK_FLOOR - CJK_WEIGHT;
          }
        }
      }
    }
    if (runLen > 0) {
      prefixScore += runFlushScore(
        text,
        runStart,
        runLen,
        runBase,
        runTrans,
        0x20,
        startIndex,
      );
    }
    const prefixEstimate = Math.min(utf8Bytes, Math.max(1, Math.ceil(prefixScore)));
    if (prefixEstimate > limit) {
      const isolatedPending =
        runLen === 1 &&
        (runStart === startIndex || asciiRunClass(text.charCodeAt(runStart - 1)) < 0);
      if (!isolatedPending) break;
    }
    if (prefixEstimate <= limit) bestEnd = i;
  }
  return bestEnd;
}

function applyMaxUtf8Bytes(
  text: string,
  maxUtf8Bytes: number | undefined,
  limit: number,
  countTokens: (value: string) => number,
): string {
  if (maxUtf8Bytes === undefined || !text) return text;
  const byteLimit = Math.max(0, Math.floor(maxUtf8Bytes));
  if (computeUtf8ByteLength(text) <= byteLimit) return text;
  let out = sliceUtf16Clean(text, findMaxUtf8PrefixEnd(text, byteLimit)).trimEnd();
  while (out && countTokens(out) > limit) {
    out = sliceUtf16Clean(out, stepBackUtf16(out, out.length)).trimEnd();
  }
  return out;
}

/**
 * Truncates `text` to at most `maxTokens` under the same calibrated `estimateTokensPractical`
 * ruler used by `countBpeTokens` in estimate mode. Zero-allocation scan, surrogate-pair safe,
 * snaps back to a nearby whitespace word boundary when it preserves capacity, and guarantees
 * `estimateTokensPractical(truncated) <= maxTokens`. An optional explicit `maxUtf8Bytes` cap
 * can be supplied for extreme-memory guards; it is never used as the default token ruler.
 */
export function truncateToTokenBudgetEstimate(
  text: string,
  maxTokens: number,
  maxUtf8Bytes?: number,
): string {
  const limit = Math.max(0, Math.floor(maxTokens));
  if (!text || limit === 0) return "";
  if (maxUtf8Bytes !== undefined && maxUtf8Bytes <= 0) return "";

  let out: string;
  if (estimateTokensPractical(text) <= limit) {
    out = text;
  } else {
    const bestEnd = findMaxEstimatePrefixEnd(text, limit);
    if (bestEnd === 0) return "";
    let end = bestEnd;
    if (end < text.length) {
      const nextCode = text.charCodeAt(end);
      const lastCode = text.charCodeAt(end - 1);
      if (!isSplitWhitespace(nextCode) && !isSplitWhitespace(lastCode)) {
        const searchFloor = Math.max(1, end - 24);
        for (let idx = end - 1; idx >= searchFloor; idx -= 1) {
          if (isSplitWhitespace(text.charCodeAt(idx))) {
            const snapped = sliceUtf16Clean(text, idx).trimEnd();
            if (snapped && estimateTokensPractical(snapped) >= Math.ceil(limit * 0.91)) {
              end = idx;
            }
            break;
          }
        }
      }
    }
    let candidate = sliceUtf16Clean(text, end).trimEnd();
    while (candidate && estimateTokensPractical(candidate) > limit) {
      end = stepBackUtf16(text, end);
      candidate = sliceUtf16Clean(text, end).trimEnd();
    }
    out = candidate;
  }
  return applyMaxUtf8Bytes(out, maxUtf8Bytes, limit, estimateTokensPractical);
}

function advanceByEstimatedTokens(text: string, start: number, budgetTokens: number): number {
  const end = findMaxEstimatePrefixEnd(text, budgetTokens, start);
  if (end > start) return end;
  const code = text.charCodeAt(start);
  const step = code >= 0xd800 && code <= 0xdbff ? 2 : 1;
  return Math.min(text.length, start + step);
}

/**
 * Splits a long text into surrogate-pair-safe segments bounded by `estimateTokensPractical`,
 * snapping trailing cuts before whitespace within the final 15% when available.
 */
export function splitTextByEstimatedTokens(
  text: string,
  maxTokens: number,
  overlapTokens: number,
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const safeMax = Math.max(32, Math.floor(maxTokens));
  if (estimateTokensPractical(clean) <= safeMax) return [clean];

  const safeOverlap = Math.min(Math.max(0, Math.floor(overlapTokens)), Math.floor(safeMax * 0.4));
  const segments: string[] = [];
  let start = 0;

  while (start < clean.length) {
    const rawEnd = advanceByEstimatedTokens(clean, start, safeMax);
    let end = rawEnd;
    if (end < clean.length) {
      const searchFloor = Math.max(start + Math.floor((rawEnd - start) * 0.85), start + 1);
      for (let idx = rawEnd - 1; idx >= searchFloor; idx -= 1) {
        if (isSplitWhitespace(clean.charCodeAt(idx))) {
          end = idx;
          break;
        }
      }
    }
    const seg = clean.slice(start, end).trim();
    if (seg) segments.push(seg);
    if (end >= clean.length) break;

    let nextStart: number;
    if (safeOverlap === 0) {
      // Advance from the whitespace-snapped end so zero-overlap splits never drop tail tokens.
      nextStart = end;
    } else {
      const snappedSpanTokens = estimateTokensPractical(clean.slice(start, end));
      const targetStep = Math.max(16, snappedSpanTokens - safeOverlap);
      nextStart = Math.min(end, advanceByEstimatedTokens(clean, start, targetStep));
      if (nextStart <= start) nextStart = end > start ? end : rawEnd;
    }
    while (nextStart < clean.length && isSplitWhitespace(clean.charCodeAt(nextStart))) {
      nextStart += 1;
    }
    if (nextStart <= start) {
      nextStart = Math.max(end, start + 1);
      const prevCode = clean.charCodeAt(nextStart - 1);
      if (prevCode >= 0xd800 && prevCode <= 0xdbff && nextStart < clean.length) {
        nextStart += 1;
      }
    }
    start = nextStart;
  }

  return segments;
}

/**
 * Counts tokens using `cl100k_base` with segmented whitespace-aligned windowing above
 * `MAX_BPE_COUNT_INPUT_CHARS` so long inputs never silently fall back to rough heuristics.
 */
export function countBpeTokensSegmented(codec: BpeCodecApi, text: string): number {
  if (!text) return 0;
  if (text.length <= MAX_BPE_COUNT_INPUT_CHARS) {
    return codec.countTokens(text);
  }
  let total = 0;
  let offset = 0;
  while (offset < text.length) {
    const end = findBoundedUtf16SliceEnd(text, offset, MAX_BPE_COUNT_INPUT_CHARS);
    total += codec.countTokens(text.slice(offset, end));
    offset = end;
  }
  return total;
}

/**
 * Counts tokens using the active strategy:
 * - `"estimate"` (default): `estimateTokensPractical(text)` (zero `gpt-tokenizer` loading)
 * - `"bpe"`: exact segmented `cl100k_base` counting (lazy-loads codec on first call, fail-closed)
 */
export function countBpeTokens(text: string): number {
  if (!text) return 0;
  if (configuredMode === "estimate") {
    return estimateTokensPractical(text);
  }
  return countBpeTokensSegmented(requireBpeCodec(), text);
}

/**
 * Counts tokens under an explicit mode without mutating process-wide `getTokenCountingMode()`.
 */
export function countTokensForMode(text: string, mode: TokenCountingMode): number {
  if (!text) return 0;
  if (mode === "estimate") {
    return estimateTokensPractical(text);
  }
  return countBpeTokensSegmented(requireBpeCodec(), text);
}

function decodeBpePrefixWithinLimit(
  codec: BpeCodecApi,
  ids: readonly number[],
  limit: number,
): string {
  let take = Math.min(limit, ids.length);
  while (take > 0) {
    const result = codec
      .decode(ids.slice(0, take))
      .replace(/\uFFFD+$/g, "")
      .trimEnd();
    const count = countBpeTokensSegmented(codec, result);
    if (count <= limit) return result;
    take -= Math.max(1, count - limit);
  }
  return "";
}

function truncateToTokenBudgetBpe(codec: BpeCodecApi, text: string, limit: number): string {
  if (text.length <= MAX_BPE_COUNT_INPUT_CHARS) {
    const ids = codec.encode(text);
    if (ids.length <= limit) return text;
    return decodeBpePrefixWithinLimit(codec, ids, limit);
  }
  const collected: number[] = [];
  let offset = 0;
  while (offset < text.length && collected.length <= limit) {
    const end = findBoundedUtf16SliceEnd(text, offset, MAX_BPE_COUNT_INPUT_CHARS);
    const windowIds = codec.encode(text.slice(offset, end));
    for (let i = 0; i < windowIds.length; i += 1) {
      const id = windowIds[i];
      if (id !== undefined) collected.push(id);
      if (collected.length > limit) break;
    }
    offset = end;
  }
  if (collected.length <= limit && offset >= text.length) {
    return text;
  }
  return decodeBpePrefixWithinLimit(codec, collected, limit);
}

/**
 * Truncates text cleanly to at most `maxTokens` without splitting UTF-16 surrogate pairs:
 * - `"estimate"` (default): calibrated `estimateTokensPractical` ruler (surrogate-safe, word
 *   boundary aware, guarantees `estimateTokensPractical(result) <= maxTokens`)
 * - `"bpe"`: exact `cl100k_base` token truncation (windowed above `MAX_BPE_COUNT_INPUT_CHARS`)
 * Optional `maxUtf8Bytes` is an explicit extreme-memory cap, never the default token ruler.
 */
export function truncateToTokenBudget(
  text: string,
  maxTokens: number,
  maxUtf8Bytes?: number,
): string {
  const limit = Math.max(0, Math.floor(maxTokens));
  if (!text || limit === 0) return "";
  if (maxUtf8Bytes !== undefined && maxUtf8Bytes <= 0) return "";
  if (configuredMode === "estimate") {
    return truncateToTokenBudgetEstimate(text, limit, maxUtf8Bytes);
  }
  const codec = requireBpeCodec();
  const truncated = truncateToTokenBudgetBpe(codec, text, limit);
  return applyMaxUtf8Bytes(truncated, maxUtf8Bytes, limit, (value) =>
    countBpeTokensSegmented(codec, value),
  );
}
