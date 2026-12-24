/**
 * Worker-safe subset of @inkade/core for Web Workers.
 *
 * The root barrel pulls in DOM-only markdown dependencies (for example
 * decode-named-character-reference's `index.dom.js`) that throw `document is not defined`
 * when Vite pre-bundles them into a Worker during development. Keep this entry limited to
 * pure, zero-IO primitives needed by worker bundles.
 */
export * from "./ids-pure.ts";
export { assertNever } from "./domain-literals.ts";
export { ignoreExpectedError } from "./errors.ts";
export { CJK_CHAR_REGEX } from "./text.ts";
export { computeUtf8ByteLength } from "./utf8-pure.ts";
export {
  FTS_TOKENIZER_VERSION,
  buildFtsQueryPlan,
  tokenizeForFtsIndex,
  type FtsQueryPlan,
} from "./cjk.ts";
export * from "./local-codecs-pure.ts";
export { computeSyncNamespaceId } from "./sync/deterministic-ids.ts";
export {
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
} from "./protocol-lite.ts";
export {
  BLOB_EXTRACTION_ERROR_CODES,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  type BlobExtractionErrorCode,
} from "./domain-constants-pure.ts";
