import { closeSync, writeSync } from "node:fs";
import {
  assertBoundedMarkdownParseLimit, chunkEntityContent, computeUtf8ByteLength, MarkdownBoundedParseLimitError,
  parseDocumentOnce, tokenizeForFtsIndex, type ChunkingOptions,
} from "@inkade/core/compute-lite";
import { DOCUMENT_KINDS, tokenizeForSearch } from "@inkade/core/pure";
import {
  COMPUTE_ERROR_CODES, COMPUTE_PROTOCOL_VERSION, encodeFloat32Base64, guardChunkEntityInput, guardParseJobRequest,
  openWriteMode0600, parseJsonUnknown, readFileNoFollowUtf8, readPeakRssBytes, writeComputeErrorEnvelope,
  writeEnvelopeFdOrFallback, writeFileMode0600, type ChunkJsonlDraftRecord, type GuardedChunkEntityInput,
  type ParseChunkAndEmbedJobRequest, type ParseJobRequest,
} from "./job-protocol.ts";
/** Isolated parse/chunk/FTS/local-embedding job entrypoint; zero unpdf/docx/shiki/@inkade/db. */
const DEFAULT_LOCAL_EMBEDDING_DIMENSIONS_LITE = 128;
const MAX_LOCAL_EMBEDDING_TEXT_CHARS = 20_000;
const DEFAULT_MAX_UNBOUNDED_MARKDOWN_BYTES = 512 * 1024;
const MAX_UNBOUNDED_MARKDOWN_BYTES_ENV = "INKADE_MAX_UNBOUNDED_MARKDOWN_BYTES";
function resolveMaxUnboundedMarkdownBytes(): number {
  const raw = process.env[MAX_UNBOUNDED_MARKDOWN_BYTES_ENV];
  if (raw === undefined || raw.trim().length === 0) return DEFAULT_MAX_UNBOUNDED_MARKDOWN_BYTES;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_MAX_UNBOUNDED_MARKDOWN_BYTES;
}
function assertTextFieldWithinLimit(text: string | undefined, maxUnboundedBytes: number, reason: string): void {
  if (text === undefined || text.length === 0) return;
  const utf8Bytes = computeUtf8ByteLength(text);
  if (utf8Bytes > maxUnboundedBytes) {
    throw new MarkdownBoundedParseLimitError({ utf8Bytes, maxUnboundedBytes, reason });
  }
}
function assertChunkInputMarkdownWithinLimit(input: GuardedChunkEntityInput, maxUnboundedBytes: number): void {
  let hasActiveOutlineContent = false;
  if (input.kind === DOCUMENT_KINDS.byKey.Outline && input.outlineNodes !== undefined && input.outlineNodes.length > 0) {
    for (const node of input.outlineNodes) {
      if (node.deletedAt !== null) continue;
      if ((node.contentText || node.contentMarkdown).trim().length > 0 || (node.noteText || node.noteMarkdown).trim().length > 0) {
        hasActiveOutlineContent = true;
      }
      assertTextFieldWithinLimit(node.contentMarkdown, maxUnboundedBytes, "outline-node-exceeds-unbounded-limit");
      assertTextFieldWithinLimit(node.contentText, maxUnboundedBytes, "outline-node-exceeds-unbounded-limit");
      assertTextFieldWithinLimit(node.noteMarkdown, maxUnboundedBytes, "outline-node-exceeds-unbounded-limit");
      assertTextFieldWithinLimit(node.noteText, maxUnboundedBytes, "outline-node-exceeds-unbounded-limit");
    }
  }
  const trimmedMarkdown = input.contentMarkdown.trim();
  const trimmedText = (input.contentText ?? "").trim();
  if (!hasActiveOutlineContent) {
    const mdSource = trimmedMarkdown || trimmedText;
    if (mdSource.length > 0) assertBoundedMarkdownParseLimit(mdSource, maxUnboundedBytes);
  }
  if (trimmedMarkdown.length > 0 && trimmedText.length > 0 && trimmedText !== trimmedMarkdown) {
    assertTextFieldWithinLimit(trimmedText, maxUnboundedBytes, "content-text-exceeds-unbounded-limit");
  }
}
const ASCII_WORD_TOKEN_RE = /^[a-z0-9_]+$/;
function isWhitespaceCode(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d) || code === 0x00a0 || code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029 || code === 0x202f ||
    code === 0x205f || code === 0x3000 || code === 0xfeff;
}
function fnv1a32Lite(input: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
function isSingleCodePoint(token: string): boolean {
  if (token.length <= 1) return true;
  if (token.length !== 2) return false;
  const high = token.charCodeAt(0);
  const low = token.charCodeAt(1);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}
function extractWeightedFeatures(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const tokenized = tokenizeForSearch(text);
  if (!tokenized) return counts;
  const len = tokenized.length;
  let pos = 0;
  while (pos < len) {
    while (pos < len && isWhitespaceCode(tokenized.charCodeAt(pos))) pos += 1;
    if (pos >= len) break;
    let end = pos + 1;
    while (end < len && !isWhitespaceCode(tokenized.charCodeAt(end))) end += 1;
    const token = tokenized.slice(pos, end);
    pos = end;
    const key = `t:${token}`;
    counts.set(key, (counts.get(key) ?? 0) + (isSingleCodePoint(token) ? 0.65 : 1.35));
    if (token.length >= 4 && ASCII_WORD_TOKEN_RE.test(token)) {
      for (let i = 0; i <= token.length - 3; i += 1) {
        const trigram = `g3:${token.slice(i, i + 3)}`;
        counts.set(trigram, (counts.get(trigram) ?? 0) + 0.5);
      }
    }
  }
  return counts;
}
function computeLocalTextEmbeddingLite(text: string, dimensions = DEFAULT_LOCAL_EMBEDDING_DIMENSIONS_LITE): number[] {
  const dim = Math.max(1, Math.floor(dimensions));
  const vec = new Array<number>(dim).fill(0);
  const features = extractWeightedFeatures(text.slice(0, MAX_LOCAL_EMBEDDING_TEXT_CHARS));
  if (features.size === 0) return vec;
  for (const [feature, rawWeight] of features) {
    const tfWeight = 1 + Math.log(Math.max(1, rawWeight));
    const bucket = fnv1a32Lite(feature, 0x811c9dc5) % dim;
    const sign = (fnv1a32Lite(feature, 0x9e3779b9) & 1) === 0 ? 1 : -1;
    vec[bucket] = (vec[bucket] ?? 0) + sign * tfWeight;
  }
  let normSq = 0;
  for (let i = 0; i < dim; i += 1) {
    const value = vec[i] ?? 0;
    normSq += value * value;
  }
  if (normSq === 0) return vec;
  const norm = Math.sqrt(normSq);
  for (let i = 0; i < dim; i += 1) vec[i] = Number(((vec[i] ?? 0) / norm).toFixed(8));
  return vec;
}
function writeAllLineSync(fd: number, line: string): void {
  const bytes = Buffer.from(line, "utf8");
  let offset = 0;
  while (offset < bytes.byteLength) {
    const written = writeSync(fd, bytes, offset, bytes.byteLength - offset);
    if (written <= 0) throw new Error(`Short write to chunk JSONL output descriptor ${fd}`);
    offset += written;
  }
}
function executeChunkAndEmbed(req: ParseChunkAndEmbedJobRequest): {
  readonly chunkCount: number; readonly embeddedCount: number; readonly dimensions: number;
} {
  const input = guardChunkEntityInput(parseJsonUnknown(readFileNoFollowUtf8(req.inputPath)));
  if (input === null) throw new Error("Invalid chunk_and_embed input payload");
  assertChunkInputMarkdownWithinLimit(input, resolveMaxUnboundedMarkdownBytes());
  // Vector chunking in short-lived compute jobs always uses estimate (never BPE cl100k_base).
  const chunkOptions: ChunkingOptions = {
    tokenCounter: "estimate",
    ...(req.minTokens !== undefined ? { minTokens: req.minTokens } : {}),
    ...(req.maxTokens !== undefined ? { maxTokens: req.maxTokens } : {}),
    ...(req.overlapRatio !== undefined ? { overlapRatio: req.overlapRatio } : {}),
  };
  const drafts = chunkEntityContent(input, chunkOptions);
  const shouldEmbed = req.embedLocal && req.dimensions > 0;
  let embeddedCount = 0;
  const fd = openWriteMode0600(req.outputPath);
  try {
    for (const draft of drafts) {
      const record: ChunkJsonlDraftRecord = {
        entityType: draft.entityType, entityId: draft.entityId, scopeRootType: draft.scopeRootType,
        scopeRootId: draft.scopeRootId, trustTier: draft.trustTier, chunkIndex: draft.chunkIndex,
        headingPath: draft.headingPath, nodeId: draft.nodeId, tokenCount: draft.tokenCount,
        snippet: draft.snippet, contentText: draft.contentText, contentHash: draft.contentHash,
        ...(shouldEmbed ? {
          localVectorF32Base64: encodeFloat32Base64(computeLocalTextEmbeddingLite(draft.contentText, req.dimensions)),
          localVectorDimensions: req.dimensions,
        } : {}),
      };
      if (shouldEmbed) embeddedCount += 1;
      writeAllLineSync(fd, `${JSON.stringify(record)}\n`);
    }
  } finally {
    closeSync(fd);
  }
  return { chunkCount: drafts.length, embeddedCount, dimensions: req.dimensions };
}
function executeParseRequest(req: ParseJobRequest): { readonly summary: Readonly<Record<string, string | number | boolean | null>> } {
  if (req.op === "parse") {
    const parsed = parseDocumentOnce(readFileNoFollowUtf8(req.inputPath), {
      maxUnboundedBytes: resolveMaxUnboundedMarkdownBytes(),
    });
    writeFileMode0600(req.outputPath, JSON.stringify(parsed));
    return { summary: { sectionCount: parsed.sections.length, tagCount: parsed.inlineTags.length, wikilinkCount: parsed.wikilinks.length } };
  }
  if (req.op === "tokenize_fts") {
    const tokenized = tokenizeForFtsIndex(readFileNoFollowUtf8(req.inputPath), {
      ...(req.preserveOversizedTokens !== undefined ? { preserveOversizedTokens: req.preserveOversizedTokens } : {}),
      ...(req.includeShortCjkRuns !== undefined ? { includeShortCjkRuns: req.includeShortCjkRuns } : {}),
    });
    writeFileMode0600(req.outputPath, tokenized);
    return { summary: { outputBytes: Buffer.byteLength(tokenized, "utf8") } };
  }
  const stats = executeChunkAndEmbed(req);
  return { summary: { chunkCount: stats.chunkCount, embeddedCount: stats.embeddedCount, dimensions: stats.dimensions, format: "jsonl" } };
}
export async function runParseJob(args: readonly string[]): Promise<number> {
  const startedAtMs = performance.now();
  const reqPath = args[0];
  if (reqPath === undefined || reqPath.length === 0) {
    writeComputeErrorEnvelope({
      jobId: "unknown", kind: "parse", op: "unknown", errorCode: COMPUTE_ERROR_CODES.InvalidRequest,
      errorMessage: "Missing parse job request file path", retryable: false, startedAtMs,
    });
    return 2;
  }
  let jobId = "unknown";
  let op = "unknown";
  try {
    const req = guardParseJobRequest(parseJsonUnknown(readFileNoFollowUtf8(reqPath)));
    if (req === null) {
      writeComputeErrorEnvelope({
        jobId, kind: "parse", op, errorCode: COMPUTE_ERROR_CODES.InvalidRequest,
        errorMessage: "Invalid parse job request payload", retryable: false, startedAtMs,
      });
      return 2;
    }
    jobId = req.jobId;
    op = req.op;
    const outcome = await Promise.resolve(executeParseRequest(req));
    writeEnvelopeFdOrFallback({
      v: COMPUTE_PROTOCOL_VERSION, ok: true, jobId: req.jobId, kind: "parse", op: req.op, resultPath: req.outputPath,
      summary: outcome.summary, peakRssBytes: readPeakRssBytes(), durationMs: Math.max(0, performance.now() - startedAtMs),
    });
    return 0;
  } catch (err) {
    if (err instanceof MarkdownBoundedParseLimitError) {
      writeComputeErrorEnvelope({
        jobId, kind: "parse", op, errorCode: COMPUTE_ERROR_CODES.ResourceLimit,
        errorMessage: err.message, retryable: true, startedAtMs,
      });
      return 1;
    }
    writeComputeErrorEnvelope({
      jobId, kind: "parse", op, errorCode: COMPUTE_ERROR_CODES.ProcessFailed,
      errorMessage: err instanceof Error ? err.message : String(err), retryable: false, startedAtMs,
    });
    return 1;
  }
}
if (import.meta.main) process.exit(await runParseJob(process.argv.slice(2)));
