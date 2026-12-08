export type {
  SyncSearchDocInput,
  SyncSearchHit,
  SyncSearchIndex,
  SyncSearchQueryOptions,
} from "./types/index.ts";

export {
  parseSearchQueryChunks,
  splitLatinCodeIdentifier,
  tokenizeSyncText,
  type ParsedQueryChunk,
  type SplitIdentifierResult,
  type SyncTokenizerOptions,
} from "./worker/tokenizer.ts";

export {
  createInProcessSearchIndex,
  MiniSearchSyncIndex,
  splitUtf8SafeStringChunks,
  type MiniSearchSyncIndexOptions,
} from "./worker/minisearch-index.ts";

export {
  attachSearchWorkerHost,
  SearchWorkerClient,
  type SearchWorkerMessageEvent,
  type SearchWorkerPortLike,
  type SearchWorkerRequest,
  type SearchWorkerResponse,
} from "./worker/rpc.ts";
