/**
 * Zero-Zod compute subpath of `@inkade/core` for server/Bun/Node compute workers.
 *
 * Intentionally allows `remark`/`unified`/`yaml` (and `decode-named-character-reference/index.js`
 * under Bun/Node targets) while strictly excluding `zod`, `unpdf`, `gpt-tokenizer`, `chrono-node`,
 * `rrule-temporal`, `temporal-polyfill`, and DOM-only entrypoints.
 *
 * P1a exports `parse-once`, FTS, and chunking types only; runtime `chunkEntityContent` joins in
 * P2 once `token-counting.ts` splits the lazy `gpt-tokenizer` loader out of `chunking.ts`.
 *
 * Browser Web Workers must continue to use `@inkade/core/worker-safe`, because under the `browser`
 * export condition `decode-named-character-reference` resolves to `index.dom.js`.
 */
export { computeUtf8ByteLength } from "./utf8-pure.ts";
export {
  FTS_TOKENIZER_VERSION,
  buildFtsQueryPlan,
  tokenizeForFtsIndex,
  type FtsQueryPlan,
  type TokenizeForFtsIndexOptions,
} from "./cjk.ts";
export {
  extractExcerpt,
  isPlainProseWithoutMarkdownSyntax,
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
