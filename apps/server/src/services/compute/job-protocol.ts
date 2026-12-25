import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, writeSync } from "node:fs";
import { z } from "zod";
import {
  asApiTokenId, asDocumentId, asOutlineNodeId, asThreadBindingId, asUserId, ATTACHMENT_EXTRACTION_STATUSES,
  CONTENT_TRUST_TIERS, CORE_ENTITY_TYPES, DOCUMENT_KINDS, HUMAN_AGENT_ACTOR_TYPES, isCustomEntityType,
  type CustomEntityType, type EntityType,
} from "@inkade/core/pure";
import { BLOB_EXTRACTION_ERROR_CODES } from "@inkade/core/worker-safe";
import type { ParsedMarkdownDocument } from "@inkade/core/compute-lite";
import { PDF_DERIVATIVE_KIND_KEYS, type PdfExtractionWireResult } from "../blob/pdf-extract-pure.ts";
/** Compute IPC protocol, Zod request/artifact guards, and `fd:3` envelope transport (direct zod, no core root). */
export const COMPUTE_PROTOCOL_VERSION = 1 as const;
export const COMPUTE_ENVELOPE_FD_ENV = "INKADE_COMPUTE_ENVELOPE_FD" as const;
export const COMPUTE_ENVELOPE_PATH_ENV = "INKADE_COMPUTE_ENVELOPE_PATH" as const;
const COMPUTE_JOB_KINDS = ["pdf", "parse", "export"] as const;
export type ComputeJobKind = (typeof COMPUTE_JOB_KINDS)[number];
export type ParseJobOp = "parse" | "tokenize_fts" | "chunk_and_embed";
export type ExportJobOp = "noop" | "docx";
export const COMPUTE_ERROR_CODES = {
  Busy: "COMPUTE_BUSY", QueueTimeout: "COMPUTE_QUEUE_TIMEOUT", ExecTimeout: "COMPUTE_EXEC_TIMEOUT", Aborted: "COMPUTE_ABORTED",
  Oom: "COMPUTE_OOM", ProcessFailed: "COMPUTE_PROCESS_FAILED", InvalidEnvelope: "COMPUTE_INVALID_ENVELOPE",
  InvalidRequest: "COMPUTE_INVALID_REQUEST", StagingError: "COMPUTE_STAGING_ERROR", Unavailable: "COMPUTE_UNAVAILABLE",
  ResourceLimit: "COMPUTE_RESOURCE_LIMIT",
} as const;
export type ComputeErrorCode = (typeof COMPUTE_ERROR_CODES)[keyof typeof COMPUTE_ERROR_CODES];
export type ComputeScalar = string | number | boolean | null;
export type ComputeSummary = Readonly<Record<string, ComputeScalar>>;
export type OpenComputeEntityType = EntityType | CustomEntityType;
const nonEmpty = z.string().min(1);
const vSchema = z.literal(COMPUTE_PROTOCOL_VERSION);
const nullableString = z.string().nullable();
const finiteNumber = z.number().finite();
const nonNegativeInt = z.number().int().min(0);
const openEntityTypeSchema = z.union([z.enum(CORE_ENTITY_TYPES.values), z.custom<CustomEntityType>((value) => typeof value === "string" && isCustomEntityType(value))]);
const trustTierSchema = z.enum(CONTENT_TRUST_TIERS.values);
const documentKindSchema = z.enum(DOCUMENT_KINDS.values);
const actorTypeSchema = z.enum(HUMAN_AGENT_ACTOR_TYPES.values);
const pdfJobRequestSchema = z.object({ v: vSchema, kind: z.literal("pdf"), op: z.literal("extract"), jobId: nonEmpty, inputPath: nonEmpty, outputPath: nonEmpty, mimeType: z.string().optional() });
export type PdfJobRequest = z.infer<typeof pdfJobRequestSchema>;
const parseBase = { v: vSchema, kind: z.literal("parse"), jobId: nonEmpty, inputPath: nonEmpty, outputPath: nonEmpty };
const parseMarkdownJobRequestSchema = z.object({ ...parseBase, op: z.literal("parse") });
const parseTokenizeFtsJobRequestSchema = z.object({ ...parseBase, op: z.literal("tokenize_fts"), preserveOversizedTokens: z.boolean().optional(), includeShortCjkRuns: z.boolean().optional() });
const parseChunkAndEmbedJobRequestSchema = z.object({
  ...parseBase, op: z.literal("chunk_and_embed"), embedLocal: z.boolean(), dimensions: nonNegativeInt, minTokens: finiteNumber.optional(), maxTokens: finiteNumber.optional(), overlapRatio: finiteNumber.optional(),
});
const parseJobRequestSchema = z.discriminatedUnion("op", [parseMarkdownJobRequestSchema, parseTokenizeFtsJobRequestSchema, parseChunkAndEmbedJobRequestSchema]);
export type ParseMarkdownJobRequest = z.infer<typeof parseMarkdownJobRequestSchema>;
export type ParseTokenizeFtsJobRequest = z.infer<typeof parseTokenizeFtsJobRequestSchema>;
export type ParseChunkAndEmbedJobRequest = z.infer<typeof parseChunkAndEmbedJobRequestSchema>;
export type ParseJobRequest = z.infer<typeof parseJobRequestSchema>;
const exportNoopJobRequestSchema = z.object({ v: vSchema, kind: z.literal("export"), op: z.literal("noop"), jobId: nonEmpty });
const exportDocxJobRequestSchema = z.object({
  v: vSchema, kind: z.literal("export"), op: z.literal("docx"), jobId: nonEmpty, inputPath: nonEmpty, outputPath: nonEmpty,
});
const exportJobRequestSchema = z.discriminatedUnion("op", [exportNoopJobRequestSchema, exportDocxJobRequestSchema]);
export type ExportNoopJobRequest = z.infer<typeof exportNoopJobRequestSchema>;
export type ExportDocxJobRequest = z.infer<typeof exportDocxJobRequestSchema>;
export type ExportJobRequest = z.infer<typeof exportJobRequestSchema>;
export type ComputeJobRequest = PdfJobRequest | ParseJobRequest | ExportJobRequest;
const FORBIDDEN_RECORD_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const scalarSchema = z.union([z.string(), finiteNumber, z.boolean(), z.null()]);
const summarySchema = z.record(z.string(), scalarSchema).transform((record) => {
  const out: Record<string, ComputeScalar> = {};
  for (const key of Object.keys(record)) {
    const value = record[key];
    if (!FORBIDDEN_RECORD_KEYS.has(key) && value !== undefined) out[key] = value;
  }
  return out;
});
const envelopeBase = {
  v: vSchema, jobId: nonEmpty, kind: z.enum(COMPUTE_JOB_KINDS), op: nonEmpty,
  peakRssBytes: z.number().finite().min(0), durationMs: z.number().finite().min(0),
};
const computeJobEnvelopeOkSchema = z.object({ ...envelopeBase, ok: z.literal(true), resultPath: z.string().optional(), summary: summarySchema.optional() });
const computeJobEnvelopeErrSchema = z.object({ ...envelopeBase, ok: z.literal(false), errorCode: nonEmpty, errorMessage: z.string(), retryable: z.boolean() });
const computeJobEnvelopeSchema = z.discriminatedUnion("ok", [computeJobEnvelopeOkSchema, computeJobEnvelopeErrSchema]);
export type ComputeJobEnvelopeOk = z.infer<typeof computeJobEnvelopeOkSchema>;
export type ComputeJobEnvelopeErr = z.infer<typeof computeJobEnvelopeErrSchema>;
export type ComputeJobEnvelope = ComputeJobEnvelopeOk | ComputeJobEnvelopeErr;
const entityRefSchema = z.object({ entityType: openEntityTypeSchema, entityId: z.string() });
const outlineNodeSchema = z.object({
  id: nonEmpty, documentId: nonEmpty, parentNodeId: nullableString, orderKey: z.string(), contentMarkdown: z.string(),
  contentText: z.string(), noteMarkdown: z.string(), noteText: z.string(), checked: z.boolean().nullable(), collapsed: z.boolean(),
  authorType: actorTypeSchema, authorId: nullableString, sourceBindingId: nullableString, mirrorOfNodeId: nullableString,
  mirrorCount: finiteNumber.nullable(), rolledOverToDocId: nullableString, embeddedEntity: entityRefSchema.nullable(), createdAt: z.string(), updatedAt: z.string(), deletedAt: nullableString,
}).transform((node) => {
  let authorId: ReturnType<typeof asUserId> | ReturnType<typeof asApiTokenId> | null = null;
  if (node.authorId !== null) authorId = node.authorType === HUMAN_AGENT_ACTOR_TYPES.byKey.Human ? asUserId(node.authorId) : asApiTokenId(node.authorId);
  return {
    ...node, id: asOutlineNodeId(node.id), documentId: asDocumentId(node.documentId), authorId,
    parentNodeId: node.parentNodeId === null ? null : asOutlineNodeId(node.parentNodeId),
    sourceBindingId: node.sourceBindingId === null ? null : asThreadBindingId(node.sourceBindingId),
    mirrorOfNodeId: node.mirrorOfNodeId === null ? null : asOutlineNodeId(node.mirrorOfNodeId),
    rolledOverToDocId: node.rolledOverToDocId === null ? null : asDocumentId(node.rolledOverToDocId),
  };
});
export type ComputeOutlineNode = z.infer<typeof outlineNodeSchema>;
const chunkEntityInputSchema = z.object({
  entityType: openEntityTypeSchema, entityId: z.string(), scopeRootType: openEntityTypeSchema.optional(), scopeRootId: z.string().optional(), trustTier: trustTierSchema.optional(), title: z.string(),
  kind: documentKindSchema.optional(), contentMarkdown: z.string(), contentText: z.string().optional(), tags: z.array(z.string()).optional(), outlineNodes: z.array(outlineNodeSchema).optional(),
  pdfPages: z.array(z.object({ page: nonNegativeInt, text: z.string() })).optional(),
});
export type GuardedChunkEntityInput = z.infer<typeof chunkEntityInputSchema>;
const chunkJsonlDraftRecordSchema = z.object({
  entityType: openEntityTypeSchema, entityId: z.string(), scopeRootType: openEntityTypeSchema, scopeRootId: z.string(),
  trustTier: trustTierSchema, chunkIndex: nonNegativeInt, headingPath: nullableString, nodeId: nullableString,
  tokenCount: nonNegativeInt, snippet: z.string(), contentText: z.string(), contentHash: z.string(),
  localVectorF32Base64: z.string().optional(), localVectorDimensions: finiteNumber.optional(),
});
export type ChunkJsonlDraftRecord = z.infer<typeof chunkJsonlDraftRecordSchema>;
const docxMediaInputSchema = z.object({ url: z.string(), dataBase64: z.string(), mimeType: z.string(), filename: z.string().optional() });
const docxExportInputSchema = z.object({
  title: z.string().optional(), markdown: z.string(), creator: z.string().optional(), createdAt: z.string().optional(), updatedAt: z.string().optional(), media: z.array(docxMediaInputSchema).optional(),
});
export type DocxMediaInputPayload = z.infer<typeof docxMediaInputSchema>;
export type DocxExportInputPayload = z.infer<typeof docxExportInputSchema>;
const tocEntrySchema = z.object({ depth: finiteNumber, text: z.string(), slug: z.string(), path: z.array(z.string()), startOffset: finiteNumber, endOffset: finiteNumber });
const wikilinkSchema = z.object({ raw: z.string(), targetSlugOrTitle: z.string(), anchorText: nullableString, alias: nullableString, contextSnippet: z.string() });
const parsedMarkdownDocumentSchema = z.object({ plainText: z.string(), excerpt: z.string(), inlineTags: z.array(z.string()), wikilinks: z.array(wikilinkSchema), sections: z.array(tocEntrySchema) });
const pdfKinds = [PDF_DERIVATIVE_KIND_KEYS.PdfPages, PDF_DERIVATIVE_KIND_KEYS.Metadata, PDF_DERIVATIVE_KIND_KEYS.ExtractedText] as const;
const pdfDerivativeSchema = z.object({
  kind: z.enum(pdfKinds), payloadJson: z.string(), byteSize: nonNegativeInt, errorCode: z.enum(BLOB_EXTRACTION_ERROR_CODES.values).nullable().optional(),
}).refine((item) => item.byteSize === Buffer.byteLength(item.payloadJson, "utf8"));
const pdfExtractionWireResultSchema = z.object({
  status: z.literal(ATTACHMENT_EXTRACTION_STATUSES.byKey.Ready), derivatives: z.array(pdfDerivativeSchema), indexText: z.string().optional(),
});
export const guardPdfJobRequest = (value: unknown): PdfJobRequest | null => pdfJobRequestSchema.safeParse(value).data ?? null;
export const guardParseJobRequest = (value: unknown): ParseJobRequest | null => parseJobRequestSchema.safeParse(value).data ?? null;
export const guardExportJobRequest = (value: unknown): ExportJobRequest | null => exportJobRequestSchema.safeParse(value).data ?? null;
export const guardComputeJobEnvelope = (value: unknown): ComputeJobEnvelope | null => computeJobEnvelopeSchema.safeParse(value).data ?? null;
export const guardChunkEntityInput = (value: unknown): GuardedChunkEntityInput | null => chunkEntityInputSchema.safeParse(value).data ?? null;
export const guardChunkJsonlDraftRecord = (value: unknown): ChunkJsonlDraftRecord | null => chunkJsonlDraftRecordSchema.safeParse(value).data ?? null;
export const guardDocxExportInput = (value: unknown): DocxExportInputPayload | null => docxExportInputSchema.safeParse(value).data ?? null;
export const guardParsedMarkdownDocument = (value: unknown): ParsedMarkdownDocument | null => parsedMarkdownDocumentSchema.safeParse(value).data ?? null;
export const guardPdfExtractionWireResult = (value: unknown): PdfExtractionWireResult | null => pdfExtractionWireResultSchema.safeParse(value).data ?? null;
export interface ComputeEnvelopeWirePayload {
  readonly v: typeof COMPUTE_PROTOCOL_VERSION; readonly ok: boolean; readonly jobId: string; readonly kind: ComputeJobKind; readonly op: string;
  readonly resultPath?: string | undefined; readonly summary?: ComputeSummary | undefined; readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined; readonly retryable?: boolean | undefined; readonly peakRssBytes: number; readonly durationMs: number;
}
const COMPUTE_ENVELOPE_FD = 3 as const;
const MAX_ENVELOPE_BYTES = 64 * 1024;
const FD_UNAVAILABLE_ERRNOS: ReadonlySet<string> = new Set(["EBADF", "EINVAL", "EPIPE", "ENXIO"]);
const PROC_UNAVAILABLE_ERRNOS: ReadonlySet<string> = new Set(["ENOENT", "EACCES", "ENOTDIR"]);
const ENOENT_ERRNOS: ReadonlySet<string> = new Set(["ENOENT"]);
const VM_HWM_RE = /^VmHWM:\s*(\d+)\s*kB$/m;
const O_NOFOLLOW_FLAG = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
export const parseJsonUnknown = (raw: string): unknown => JSON.parse(raw);
export const hasErrnoCode = (err: unknown, codes: ReadonlySet<string>): boolean =>
  typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" && codes.has(err.code);
export function parseLinuxVmHwmBytes(statusText: string): number | null {
  const match = VM_HWM_RE.exec(statusText);
  const kb = match?.[1] === undefined ? Number.NaN : Number(match[1]);
  return Number.isFinite(kb) && kb >= 0 ? kb * 1024 : null;
}
function readLinuxVmHwmBytes(): number | null {
  if (process.platform !== "linux") return null;
  try { return parseLinuxVmHwmBytes(readFileSync("/proc/self/status", "utf8")); }
  catch (err) { if (hasErrnoCode(err, PROC_UNAVAILABLE_ERRNOS)) return null; throw err; }
}
export function readPeakRssBytes(): number {
  const currentRss = process.memoryUsage.rss();
  const linuxVmHwm = readLinuxVmHwmBytes();
  if (linuxVmHwm !== null) return Math.max(currentRss, linuxVmHwm);
  const ruMax = process.resourceUsage().maxRSS;
  return Math.max(currentRss, process.platform === "darwin" ? ruMax : ruMax * 1024);
}
function writeAllSync(fd: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const written = writeSync(fd, bytes, offset, bytes.byteLength - offset);
    if (written <= 0) throw new Error(`Short write to compute descriptor ${fd}`);
    offset += written;
  }
}
export function readFileNoFollowBytes(filePath: string): Uint8Array {
  const fd = openSync(filePath, constants.O_RDONLY | O_NOFOLLOW_FLAG);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`Compute input path is not a regular file: ${filePath}`);
    return new Uint8Array(readFileSync(fd));
  } finally { closeSync(fd); }
}
function readFileNoFollowBytesBounded(filePath: string, maxBytes: number): Uint8Array | null {
  let fd: number;
  try { fd = openSync(filePath, constants.O_RDONLY | O_NOFOLLOW_FLAG); }
  catch (err) { if (hasErrnoCode(err, ENOENT_ERRNOS)) return null; throw err; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) return null;
    const buf = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const readBytes = readSync(fd, buf, offset, stat.size - offset, offset);
      if (readBytes <= 0) break;
      offset += readBytes;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, offset);
  } finally { closeSync(fd); }
}
export function readFileNoFollowUtf8(filePath: string): string {
  const bytes = readFileNoFollowBytes(filePath);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
}
export function openWriteMode0600(filePath: string): number {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | O_NOFOLLOW_FLAG;
  return openSync(filePath, flags, 0o600);
}
export function writeFileMode0600(filePath: string, data: Uint8Array | string): void {
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const fd = openWriteMode0600(filePath);
  try { writeAllSync(fd, bytes); } finally { closeSync(fd); }
}
export function writeEnvelopeFdOrFallback(
  envelope: ComputeEnvelopeWirePayload,
  options?: { readonly fd?: number | undefined; readonly fallbackPath?: string | undefined },
): void {
  const bytes = Buffer.from(`${JSON.stringify(envelope)}\n`, "utf8");
  const envFdRaw = options?.fd !== undefined ? String(options.fd) : process.env[COMPUTE_ENVELOPE_FD_ENV];
  const envFd = envFdRaw !== undefined && /^\d+$/.test(envFdRaw) ? Number(envFdRaw) : null;
  const fallbackPath = options?.fallbackPath ?? process.env[COMPUTE_ENVELOPE_PATH_ENV];
  if (envFd !== null && envFd >= COMPUTE_ENVELOPE_FD) {
    try { writeAllSync(envFd, bytes); return; }
    catch (err) {
      if (fallbackPath === undefined || fallbackPath.length === 0 || !hasErrnoCode(err, FD_UNAVAILABLE_ERRNOS)) throw err;
    }
  }
  if (fallbackPath === undefined || fallbackPath.length === 0) throw new Error("No compute envelope channel configured (neither fd:3 nor envelope path)");
  writeFileMode0600(fallbackPath, bytes);
}
export function encodeFloat32Base64(values: readonly number[]): string {
  const f32 = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 1) f32[i] = values[i] ?? 0;
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength).toString("base64");
}
export function decodeFloat32Base64(encoded: string, expectedDimensions?: number): Float32Array {
  const buf = Buffer.from(encoded, "base64");
  if (buf.byteLength % 4 !== 0) throw new Error(`Invalid Float32 Base64 byte length: ${buf.byteLength}`);
  const owned = new ArrayBuffer(buf.byteLength);
  new Uint8Array(owned).set(buf);
  const f32 = new Float32Array(owned);
  if (expectedDimensions !== undefined && f32.length !== expectedDimensions) throw new Error(`Float32 vector dimension mismatch: expected ${expectedDimensions}, got ${f32.length}`);
  return f32;
}
export function writeComputeErrorEnvelope(input: {
  readonly jobId: string; readonly kind: ComputeJobKind; readonly op: string; readonly errorCode: string; readonly errorMessage: string; readonly retryable: boolean; readonly startedAtMs: number;
}): void {
  writeEnvelopeFdOrFallback({
    v: COMPUTE_PROTOCOL_VERSION, ok: false, jobId: input.jobId, kind: input.kind, op: input.op,
    errorCode: input.errorCode, errorMessage: input.errorMessage, retryable: input.retryable,
    peakRssBytes: readPeakRssBytes(), durationMs: Math.max(0, performance.now() - input.startedAtMs),
  });
}
export function readEnvelopeFromFile(filePath: string): ComputeJobEnvelope | null {
  const rawBytes = readFileNoFollowBytesBounded(filePath, MAX_ENVELOPE_BYTES);
  if (rawBytes === null) return null;
  const rawText = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength).toString("utf8").trim();
  if (rawText.length === 0) return null;
  let parsedUnknown: unknown;
  try { parsedUnknown = parseJsonUnknown(rawText); }
  catch (err) { if (err instanceof SyntaxError) return null; throw err; }
  return guardComputeJobEnvelope(parsedUnknown);
}
