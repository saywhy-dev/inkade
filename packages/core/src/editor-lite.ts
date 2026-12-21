/**
 * Zod-free `@inkade/core` subpath for `@inkade/editor` and `@inkade/editor-host` markdown/diff
 * helpers that depend on `unified`/`remark`/`yaml`/`diff` (which those hosts already bundle).
 *
 * Strictly forbids `zod`, `chrono-node`, `rrule-temporal`, `temporal-polyfill`, `gpt-tokenizer`,
 * and `node-diff3`. Lightweight non-editor hosts must keep importing `@inkade/core/pure`.
 */
export { computeRevisionDiff } from "./diff.ts";
export {
  extractArtifactBlocks,
  formatInkadeArtifactFence,
  INKADE_ARTIFACT_FENCE_LANG,
  parseInkadeArtifactPayload,
  replaceInkadeArtifactFencesWithFallback,
  serializeInkadeArtifactPayload,
  type InkadeArtifactBlock,
  type InkadeArtifactFencePayload,
} from "./markdown/artifact.ts";
export {
  classifyInkadeFenceLang,
  extractTypedFenceBlocks,
  INKADE_FENCE_LANGS,
  INKADE_TASK_FENCE_LANG,
  INKADE_VIEW_FENCE_LANG,
  parseFenceYamlOrKv,
  type ExtractedFenceContext,
  type InkadeFenceKind,
} from "./markdown/fence.ts";
export { formatDocumentWikilinkTarget, type DocumentWikilinkTargetInput } from "./markdown/links.ts";
export {
  INKADE_PENDING_FENCE_LANG,
  INKADE_PENDING_STATUSES,
  parseInkadePendingPayload,
  serializeInkadePendingPayload,
  type InkadePendingBlock,
  type InkadePendingPayload,
  type InkadePendingStatus,
} from "./markdown/pending.ts";
export { extractToc } from "./markdown/sections.ts";
export { stripMarkdownSpeakerNotes } from "./markdown/speaker-notes.ts";
export {
  extractTaskEmbedBlocks,
  formatInkadeTaskFence,
  normalizeTaskEmbedDisplay,
  parseInkadeTaskPayload,
  replaceInkadeTaskFencesWithFallback,
  serializeInkadeTaskPayload,
  TASK_EMBED_DISPLAY_MODES,
  type InkadeTaskBlock,
  type InkadeTaskFencePayload,
  type TaskEmbedDisplayMode,
} from "./markdown/task-fence.ts";
export {
  parseInkadeViewBlock,
  parseInkadeViewSpecObject,
  type ParseInkadeViewBlockResult,
} from "./markdown/view-block.ts";
export { rehypeSafeUrlAttributes, sanitizeHastUrlAttributes } from "./url-rehype-pure.ts";
