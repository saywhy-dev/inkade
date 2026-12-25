/**
 * Zero-Zod compute subpath of `@inkade/core` for server/Bun/Node compute workers.
 *
 * Intentionally allows `remark`/`unified`/`yaml` (and `decode-named-character-reference/index.js`
 * under Bun/Node targets) while strictly excluding `zod`, `unpdf`, `gpt-tokenizer`, `chrono-node`,
 * `rrule-temporal`, `temporal-polyfill`, and DOM-only entrypoints.
 *
 * Exports `parse-once`, FTS, chunking types, and estimate-only runtime `chunkEntityContent`.
 * `chunkEntityContent` here rejects `tokenCounter: "bpe"` so `gpt-tokenizer` never enters this subpath.
 *
 * Browser Web Workers must continue to use `@inkade/core/worker-safe`, because under the `browser`
 * export condition `decode-named-character-reference` resolves to `index.dom.js`.
 */
import {
  chunkEntityContentEstimate,
  type ChunkEntityInput,
  type ChunkingOptions,
  type EntityChunkDraft,
} from "./chunking.ts";

export { computeUtf8ByteLength } from "./utf8-pure.ts";
export {
  FTS_TOKENIZER_VERSION,
  buildFtsQueryPlan,
  tokenizeForFtsIndex,
  type FtsQueryPlan,
  type TokenizeForFtsIndexOptions,
} from "./cjk.ts";
export {
  assertBoundedMarkdownParseLimit,
  extractExcerpt,
  isPlainProseWithoutMarkdownSyntax,
  MarkdownBoundedParseLimitError,
  markdownToPlainText,
  parseDocumentOnce,
  splitLargeMarkdownAtTopLevelHeadings,
  splitOversizedMarkdownForParse,
  trimReadableExcerpt,
  type MarkdownChunkRange,
  type ParsedMarkdownDocument,
} from "./markdown/parse-once.ts";
export type {
  ChunkEntityInput,
  ChunkTokenCounterMode,
  ChunkingOptions,
  DocumentChunkDraft,
  EntityChunkDraft,
} from "./chunking.ts";

/**
 * Estimate-only runtime `chunkEntityContent` for zero-tokenizer compute workers.
 * Rejects explicit `{ tokenCounter: "bpe" }` to keep `gpt-tokenizer` completely out of this subpath.
 */
export function chunkEntityContent(
  input: ChunkEntityInput,
  options?: ChunkingOptions,
): readonly EntityChunkDraft[] {
  if (options?.tokenCounter === "bpe") {
    throw new Error(
      '@inkade/core/compute-lite chunkEntityContent only supports tokenCounter "estimate".',
    );
  }
  return chunkEntityContentEstimate(input, options);
}
