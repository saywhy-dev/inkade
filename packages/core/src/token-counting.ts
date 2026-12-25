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

interface BuiltinModuleHost {
  readonly getBuiltinModule?: (id: string) => {
    readonly createRequire?: (url: string) => (specifier: string) => BpeCodecApi;
  };
}

export const MAX_BPE_COUNT_INPUT_CHARS = 16_384;

const TOKENIZER_SPECIFIER = "gpt-tokenizer/encoding/cl100k_base";

let configuredMode: TokenCountingMode = "estimate";
let cachedBpeCodec: BpeCodecApi | null | undefined;
let lastBpeLoadError: unknown;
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
    const hostProcess = (globalThis as { readonly process?: BuiltinModuleHost }).process;
    const nodeModule = hostProcess?.getBuiltinModule?.("module");
    const createRequire = nodeModule?.createRequire;
    if (typeof createRequire !== "function") {
      lastBpeLoadError = new Error(
        "Node/Bun module loader (process.getBuiltinModule('module').createRequire) is unavailable.",
      );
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
 * Switching to `"bpe"` fails closed (throws and leaves the previous mode intact)
 * when `gpt-tokenizer/encoding/cl100k_base` cannot be loaded.
 */
export function configureTokenCountingMode(mode: TokenCountingMode): TokenCountingMode {
  if (mode === "estimate") {
    configuredMode = "estimate";
    return configuredMode;
  }
  requireBpeCodec();
  configuredMode = "bpe";
  return configuredMode;
}

/**
 * Test seam for injecting a custom `cl100k_base` codec loader (or failure path).
 * Clears any cached codec immediately so the next `"bpe"` request invokes the loader.
 */
export function setBpeCodecLoaderForTests(
  loader: (() => BpeCodecApi | null) | undefined,
): void {
  bpeCodecLoaderOverride = loader;
  cachedBpeCodec = undefined;
  lastBpeLoadError = undefined;
}

/**
 * Test seam resetting token counting back to default `"estimate"` mode with empty caches.
 */
export function resetTokenCountingForTests(): void {
  configuredMode = "estimate";
  cachedBpeCodec = undefined;
  lastBpeLoadError = undefined;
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
  if (code < 0x80) {
    if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
      return 0.25;
    }
    if (code >= 0x30 && code <= 0x39) {
      return 0.52;
    }
    if (code === 0x20 || code === 0x09) {
      return 0.14;
    }
    if (code === 0x0a || code === 0x0d) {
      return 0.5;
    }
    return 0.82;
  }
  if (code < 0x800) return 1.05;
  if (code >= 0x4e00 && code <= 0x9fff) return 1.38;
  if (code >= 0x3400 && code <= 0x4dbf) return 2.6;
  if ((code >= 0x3040 && code <= 0x30ff) || (code >= 0xac00 && code <= 0xd7af)) return 1.85;
  return 1.7;
}

/**
 * Pure TypeScript, zero-vocabulary token estimator calibrated against `cl100k_base`
 * (targeting ~1.05–1.60× on prose/CJK/mixed/JSON/TS/SQL so chunking avoids over-splitting).
 * Strictly subadditive, zero-allocation, and always bounded above by `computeUtf8ByteLength(text)`.
 */
export function estimateTokensPractical(text: string): number {
  if (!text) return 0;
  let score = 0;
  let utf8Bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        score += 3.8;
        utf8Bytes += 4;
        i += 1;
      } else {
        score += 2.2;
        utf8Bytes += 3;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      score += 2.2;
      utf8Bytes += 3;
    } else {
      score += classifyBmpTokenWeight(code);
      utf8Bytes += bmpUtf8Bytes(code);
    }
  }
  return Math.min(utf8Bytes, Math.max(1, Math.ceil(score)));
}

/**
 * Mathematical upper bound on `cl100k_base` token count for any UTF-16 string.
 * Because `cl100k_base` contains all 256 single-byte tokens, no string can exceed
 * its encoded UTF-8 byte length in tokens.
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

/**
 * Truncates `text` to at most `maxTokens` using the exact `computeUtf8ByteLength` hard
 * upper bound without ever splitting a UTF-16 surrogate pair. Guarantees 0% overrun against
 * `cl100k_base` for all inputs (including rare CJK Ext-B, Emoji ZWJ, and random ASCII).
 */
export function truncateToTokenBudgetEstimate(text: string, maxTokens: number): string {
  const limit = Math.max(0, Math.floor(maxTokens));
  if (!text || limit === 0) return "";
  if (computeUtf8ByteLength(text) <= limit) return text;
  const end = findMaxUtf8PrefixEnd(text, limit);
  return text.slice(0, end).trimEnd();
}

function advanceByEstimatedTokens(text: string, start: number, budgetTokens: number): number {
  let score = 0;
  let utf8Bytes = 0;
  let idx = start;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    let weight: number;
    let bytes: number;
    let step = 1;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(idx + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        weight = 3.8;
        bytes = 4;
        step = 2;
      } else {
        weight = 2.2;
        bytes = 3;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      weight = 2.2;
      bytes = 3;
    } else {
      weight = classifyBmpTokenWeight(code);
      bytes = bmpUtf8Bytes(code);
    }
    const nextScore = score + weight;
    const nextBytes = utf8Bytes + bytes;
    const nextEstimate = Math.min(nextBytes, Math.max(1, Math.ceil(nextScore)));
    if (nextEstimate > budgetTokens && idx > start) {
      break;
    }
    score = nextScore;
    utf8Bytes = nextBytes;
    idx += step;
    if (nextEstimate >= budgetTokens) {
      break;
    }
  }
  return idx;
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
 * - `"bpe"`: exact segmented `cl100k_base` counting (fail-closed if unavailable)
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

function truncateToTokenBudgetBpe(codec: BpeCodecApi, text: string, limit: number): string {
  if (text.length <= MAX_BPE_COUNT_INPUT_CHARS) {
    const ids = codec.encode(text);
    if (ids.length <= limit) return text;
    return codec.decode(ids.slice(0, limit)).replace(/\uFFFD+$/g, "").trimEnd();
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
  return codec.decode(collected.slice(0, limit)).replace(/\uFFFD+$/g, "").trimEnd();
}

/**
 * Truncates text cleanly to at most `maxTokens` without splitting UTF-16 surrogate pairs:
 * - `"estimate"` (default): `computeUtf8ByteLength` hard upper bound (0% overrun vs `cl100k_base`)
 * - `"bpe"`: exact `cl100k_base` token truncation (windowed above `MAX_BPE_COUNT_INPUT_CHARS`)
 */
export function truncateToTokenBudget(text: string, maxTokens: number): string {
  const limit = Math.max(0, Math.floor(maxTokens));
  if (!text || limit === 0) return "";
  if (configuredMode === "estimate") {
    return truncateToTokenBudgetEstimate(text, limit);
  }
  return truncateToTokenBudgetBpe(requireBpeCodec(), text, limit);
}
