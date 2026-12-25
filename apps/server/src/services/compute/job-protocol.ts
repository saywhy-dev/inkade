import {
  asApiTokenId,
  asDocumentId,
  asOutlineNodeId,
  asThreadBindingId,
  asUserId,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  HUMAN_AGENT_ACTOR_TYPES,
  isCustomEntityType,
  type ContentTrustTier,
  type CustomEntityType,
  type DocumentKind,
  type EntityType,
  type HumanAgentActorType,
} from "@inkade/core/pure";
import type { ChunkEntityInput } from "@inkade/core/compute-lite";
import {
  COMPUTE_ENVELOPE_FD,
  COMPUTE_ENVELOPE_FD_ENV,
  COMPUTE_ENVELOPE_PATH_ENV,
  COMPUTE_PROTOCOL_VERSION,
  decodeFloat32Base64,
  encodeFloat32Base64,
  hasErrnoCode,
  openWriteMode0600,
  parseJsonUnknown,
  parseLinuxVmHwmBytes,
  readFileNoFollowBytes,
  readFileNoFollowBytesBounded,
  readFileNoFollowUtf8,
  readPeakRssBytes,
  writeComputeErrorEnvelope,
  writeEnvelopeFdOrFallback,
  writeFileMode0600,
} from "./job-protocol-io.ts";

export {
  COMPUTE_ENVELOPE_FD,
  COMPUTE_ENVELOPE_FD_ENV,
  COMPUTE_ENVELOPE_PATH_ENV,
  COMPUTE_PROTOCOL_VERSION,
  decodeFloat32Base64,
  encodeFloat32Base64,
  hasErrnoCode,
  openWriteMode0600,
  parseJsonUnknown,
  parseLinuxVmHwmBytes,
  readFileNoFollowBytes,
  readFileNoFollowBytesBounded,
  readFileNoFollowUtf8,
  readPeakRssBytes,
  writeComputeErrorEnvelope,
  writeEnvelopeFdOrFallback,
  writeFileMode0600,
};

type ComputeOpenEntityType = EntityType | CustomEntityType;
type ComputeOutlineNode = NonNullable<ChunkEntityInput["outlineNodes"]>[number];
type ComputeEntityRef = NonNullable<ComputeOutlineNode["embeddedEntity"]>;

/**
 * Pure TypeScript IPC protocol, field-by-field runtime guards, and `fd:3` envelope transport
 * for isolated short-lived compute subprocesses (`job-pdf`, `job-parse`, `job-export`).
 *
 * Strictly zero `zod`, zero `@inkade/db`, zero `hono`, and zero unsafe `as T` casts.
 */

export const COMPUTE_JOB_KINDS = ["pdf", "parse", "export"] as const;
export type ComputeJobKind = (typeof COMPUTE_JOB_KINDS)[number];

export const PARSE_JOB_OPS = ["parse", "tokenize_fts", "chunk_and_embed"] as const;
export type ParseJobOp = (typeof PARSE_JOB_OPS)[number];

export const EXPORT_JOB_OPS = ["noop", "docx", "garden_highlight"] as const;
export type ExportJobOp = (typeof EXPORT_JOB_OPS)[number];

export const COMPUTE_ERROR_CODES = {
  Busy: "COMPUTE_BUSY",
  QueueTimeout: "COMPUTE_QUEUE_TIMEOUT",
  ExecTimeout: "COMPUTE_EXEC_TIMEOUT",
  Aborted: "COMPUTE_ABORTED",
  Oom: "COMPUTE_OOM",
  ProcessFailed: "COMPUTE_PROCESS_FAILED",
  InvalidEnvelope: "COMPUTE_INVALID_ENVELOPE",
  InvalidRequest: "COMPUTE_INVALID_REQUEST",
  StagingError: "COMPUTE_STAGING_ERROR",
  Unavailable: "COMPUTE_UNAVAILABLE",
} as const;

export type ComputeErrorCode =
  (typeof COMPUTE_ERROR_CODES)[keyof typeof COMPUTE_ERROR_CODES];

export type ComputeScalar = string | number | boolean | null;
export type ComputeSummary = Readonly<Record<string, ComputeScalar>>;

export interface PdfJobRequest {
  readonly v: typeof COMPUTE_PROTOCOL_VERSION;
  readonly kind: "pdf";
  readonly op: "extract";
  readonly jobId: string;
  readonly inputPath: string;
  readonly outputPath: string;
  readonly mimeType?: string | undefined;
}

export interface ParseMarkdownJobRequest {
  readonly v: typeof COMPUTE_PROTOCOL_VERSION;
  readonly kind: "parse";
  readonly op: "parse";
  readonly jobId: string;
  readonly inputPath: string;
  readonly outputPath: string;
}

export interface ParseTokenizeFtsJobRequest {
  readonly v: typeof COMPUTE_PROTOCOL_VERSION;
  readonly kind: "parse";
  readonly op: "tokenize_fts";
  readonly jobId: string;
  readonly inputPath: string;
  readonly outputPath: string;
  readonly preserveOversizedTokens?: boolean | undefined;
  readonly includeShortCjkRuns?: boolean | undefined;
}

export interface ParseChunkAndEmbedJobRequest {
  readonly v: typeof COMPUTE_PROTOCOL_VERSION;
  readonly kind: "parse";
  readonly op: "chunk_and_embed";
  readonly jobId: string;
  readonly inputPath: string;
  readonly outputPath: string;
  readonly embedLocal: boolean;
  readonly dimensions: number;
  readonly minTokens?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly overlapRatio?: number | undefined;
}

export type ParseJobRequest =
  | ParseMarkdownJobRequest
  | ParseTokenizeFtsJobRequest
  | ParseChunkAndEmbedJobRequest;

export interface ExportNoopJobRequest {
  readonly v: typeof COMPUTE_PROTOCOL_VERSION;
  readonly kind: "export";
  readonly op: "noop";
  readonly jobId: string;
}

export interface ExportGardenHighlightJobRequest {
  readonly v: typeof COMPUTE_PROTOCOL_VERSION;
  readonly kind: "export";
  readonly op: "garden_highlight";
  readonly jobId: string;
  readonly inputPath: string;
  readonly outputPath: string;
}

export interface ExportDocxJobRequest {
  readonly v: typeof COMPUTE_PROTOCOL_VERSION;
  readonly kind: "export";
  readonly op: "docx";
  readonly jobId: string;
  readonly inputPath: string;
  readonly outputPath: string;
}

export type ExportJobRequest =
  | ExportNoopJobRequest
  | ExportGardenHighlightJobRequest
  | ExportDocxJobRequest;

export type ComputeJobRequest = PdfJobRequest | ParseJobRequest | ExportJobRequest;

export interface ComputeJobEnvelopeOk {
  readonly v: typeof COMPUTE_PROTOCOL_VERSION;
  readonly ok: true;
  readonly jobId: string;
  readonly kind: ComputeJobKind;
  readonly op: string;
  readonly resultPath?: string | undefined;
  readonly summary?: ComputeSummary | undefined;
  readonly peakRssBytes: number;
  readonly durationMs: number;
}

export interface ComputeJobEnvelopeErr {
  readonly v: typeof COMPUTE_PROTOCOL_VERSION;
  readonly ok: false;
  readonly jobId: string;
  readonly kind: ComputeJobKind;
  readonly op: string;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly retryable: boolean;
  readonly peakRssBytes: number;
  readonly durationMs: number;
}

export type ComputeJobEnvelope = ComputeJobEnvelopeOk | ComputeJobEnvelopeErr;

export interface GuardedChunkEntityInput {
  readonly entityType: ComputeOpenEntityType;
  readonly entityId: string;
  readonly scopeRootType?: ComputeOpenEntityType | undefined;
  readonly scopeRootId?: string | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly title: string;
  readonly kind?: DocumentKind | undefined;
  readonly contentMarkdown: string;
  readonly contentText?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly outlineNodes?: readonly ComputeOutlineNode[] | undefined;
  readonly pdfPages?: readonly { readonly page: number; readonly text: string }[] | undefined;
}

export interface ChunkJsonlDraftRecord {
  readonly entityType: ComputeOpenEntityType;
  readonly entityId: string;
  readonly scopeRootType: ComputeOpenEntityType;
  readonly scopeRootId: string;
  readonly trustTier: ContentTrustTier;
  readonly chunkIndex: number;
  readonly headingPath: string | null;
  readonly nodeId: string | null;
  readonly tokenCount: number;
  readonly snippet: string;
  readonly contentText: string;
  readonly contentHash: string;
  readonly localVectorF32Base64?: string | undefined;
  readonly localVectorDimensions?: number | undefined;
}

export interface GardenHighlightInputPayload {
  readonly code: string;
  readonly lang?: string | null | undefined;
}

export interface DocxMediaInputPayload {
  readonly url: string;
  readonly dataBase64: string;
  readonly mimeType: string;
  readonly filename?: string | undefined;
}

export interface DocxExportInputPayload {
  readonly title?: string | undefined;
  readonly markdown: string;
  readonly creator?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly media?: readonly DocxMediaInputPayload[] | undefined;
}

const VALID_OPEN_ENTITY_TYPE_VALUES: ReadonlySet<string> = new Set(CORE_ENTITY_TYPES.values);
const VALID_CONTENT_TRUST_TIER_VALUES: ReadonlySet<string> = new Set(CONTENT_TRUST_TIERS.values);
const VALID_DOCUMENT_KIND_VALUES: ReadonlySet<string> = new Set(DOCUMENT_KINDS.values);
const VALID_HUMAN_AGENT_VALUES: ReadonlySet<string> = new Set(HUMAN_AGENT_ACTOR_TYPES.values);

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  if (typeof value === "string") return value;
  return null;
}

function readBooleanOrUndefined(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  return undefined;
}

function readNullableBooleanOrUndefined(value: unknown): boolean | null | undefined {
  if (value === null || typeof value === "boolean") return value;
  return undefined;
}

function readNullableFiniteNumberOrUndefined(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

function readNonEmptyStringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readOptionalStringField(
  record: Record<string, unknown>,
  key: string,
): { readonly ok: true; readonly value: string | undefined } | { readonly ok: false } {
  if (!(key in record) || record[key] === undefined) return { ok: true, value: undefined };
  const value = record[key];
  if (typeof value !== "string") return { ok: false };
  return { ok: true, value };
}

function readOptionalNullableStringField(
  record: Record<string, unknown>,
  key: string,
): { readonly ok: true; readonly value: string | null | undefined } | { readonly ok: false } {
  if (!(key in record) || record[key] === undefined) return { ok: true, value: undefined };
  const value = record[key];
  if (value === null || typeof value === "string") return { ok: true, value };
  return { ok: false };
}

function readNullableStringField(
  record: Record<string, unknown>,
  key: string,
): { readonly ok: true; readonly value: string | null } | { readonly ok: false } {
  const value = record[key];
  if (value === null || typeof value === "string") return { ok: true, value };
  return { ok: false };
}

function readOptionalBooleanField(
  record: Record<string, unknown>,
  key: string,
): { readonly ok: true; readonly value: boolean | undefined } | { readonly ok: false } {
  if (!(key in record) || record[key] === undefined) return { ok: true, value: undefined };
  const value = record[key];
  if (typeof value !== "boolean") return { ok: false };
  return { ok: true, value };
}

function readFiniteNumberField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readNonNegativeIntField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

function readOptionalFiniteNumberField(
  record: Record<string, unknown>,
  key: string,
): { readonly ok: true; readonly value: number | undefined } | { readonly ok: false } {
  if (!(key in record) || record[key] === undefined) return { ok: true, value: undefined };
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false };
  return { ok: true, value };
}

function readOptionalStringArrayField(
  record: Record<string, unknown>,
  key: string,
): { readonly ok: true; readonly value: string[] | undefined } | { readonly ok: false } {
  if (!(key in record) || record[key] === undefined) return { ok: true, value: undefined };
  const value = record[key];
  if (!Array.isArray(value)) return { ok: false };
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return { ok: false };
    out.push(item);
  }
  return { ok: true, value: out };
}

function narrowComputeJobKind(value: unknown): ComputeJobKind | null {
  if (typeof value !== "string") return null;
  return COMPUTE_JOB_KINDS.find((entry) => entry === value) ?? null;
}

function narrowOpenEntityType(value: unknown): ComputeOpenEntityType | null {
  if (typeof value !== "string") return null;
  const known = CORE_ENTITY_TYPES.values.find((entry) => entry === value);
  if (known !== undefined) return known;
  if (VALID_OPEN_ENTITY_TYPE_VALUES.has(value) || isCustomEntityType(value)) {
    return isCustomEntityType(value) ? value : null;
  }
  return null;
}

function narrowContentTrustTier(value: unknown): ContentTrustTier | null {
  if (typeof value !== "string" || !VALID_CONTENT_TRUST_TIER_VALUES.has(value)) return null;
  return CONTENT_TRUST_TIERS.values.find((entry) => entry === value) ?? null;
}

function narrowDocumentKind(value: unknown): DocumentKind | null {
  if (typeof value !== "string" || !VALID_DOCUMENT_KIND_VALUES.has(value)) return null;
  return DOCUMENT_KINDS.values.find((entry) => entry === value) ?? null;
}

function narrowHumanAgentActorType(value: unknown): HumanAgentActorType | null {
  if (typeof value !== "string" || !VALID_HUMAN_AGENT_VALUES.has(value)) return null;
  return HUMAN_AGENT_ACTOR_TYPES.values.find((entry) => entry === value) ?? null;
}

function parseEntityRef(value: unknown): ComputeEntityRef | null {
  if (!isPlainRecord(value)) return null;
  const entityType = narrowOpenEntityType(value.entityType);
  const entityId = readStringField(value, "entityId");
  if (entityType === null || entityId === null) return null;
  return { entityType, entityId };
}

function parseOutlineNodeTextFields(value: Record<string, unknown>): {
  readonly id: string;
  readonly documentId: string;
  readonly parentNodeId: string | null;
  readonly orderKey: string;
  readonly contentMarkdown: string;
  readonly contentText: string;
  readonly noteMarkdown: string;
  readonly noteText: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
} | null {
  const id = readNonEmptyStringField(value, "id");
  const documentId = readNonEmptyStringField(value, "documentId");
  const parentNodeId = readNullableStringField(value, "parentNodeId");
  const orderKey = readStringField(value, "orderKey");
  const contentMarkdown = readStringField(value, "contentMarkdown");
  const contentText = readStringField(value, "contentText");
  const noteMarkdown = readStringField(value, "noteMarkdown");
  const noteText = readStringField(value, "noteText");
  const createdAt = readStringField(value, "createdAt");
  const updatedAt = readStringField(value, "updatedAt");
  const deletedAt = readNullableStringField(value, "deletedAt");
  if (
    id === null ||
    documentId === null ||
    !parentNodeId.ok ||
    orderKey === null ||
    contentMarkdown === null ||
    contentText === null ||
    noteMarkdown === null ||
    noteText === null ||
    createdAt === null ||
    updatedAt === null ||
    !deletedAt.ok
  ) {
    return null;
  }
  return {
    id,
    documentId,
    parentNodeId: parentNodeId.value,
    orderKey,
    contentMarkdown,
    contentText,
    noteMarkdown,
    noteText,
    createdAt,
    updatedAt,
    deletedAt: deletedAt.value,
  };
}

function parseOutlineNode(value: unknown): ComputeOutlineNode | null {
  if (!isPlainRecord(value)) return null;
  const textFields = parseOutlineNodeTextFields(value);
  const checked = readNullableBooleanOrUndefined(value.checked);
  const collapsed = readBooleanOrUndefined(value.collapsed);
  const authorType = narrowHumanAgentActorType(value.authorType);
  const authorId = readNullableStringField(value, "authorId");
  const sourceBindingId = readNullableStringField(value, "sourceBindingId");
  const mirrorOfNodeId = readNullableStringField(value, "mirrorOfNodeId");
  const mirrorCount = readNullableFiniteNumberOrUndefined(value.mirrorCount);
  const rolledOverToDocId = readNullableStringField(value, "rolledOverToDocId");
  const embeddedEntity =
    value.embeddedEntity === null ? null : parseEntityRef(value.embeddedEntity);
  if (
    textFields === null ||
    checked === undefined ||
    collapsed === undefined ||
    authorType === null ||
    !authorId.ok ||
    !sourceBindingId.ok ||
    !mirrorOfNodeId.ok ||
    mirrorCount === undefined ||
    !rolledOverToDocId.ok ||
    (value.embeddedEntity !== null && embeddedEntity === null)
  ) {
    return null;
  }
  let typedAuthorId: ComputeOutlineNode["authorId"] = null;
  if (authorId.value !== null) {
    if (authorType === HUMAN_AGENT_ACTOR_TYPES.byKey.Human) {
      typedAuthorId = asUserId(authorId.value);
    } else {
      typedAuthorId = asApiTokenId(authorId.value);
    }
  }
  return {
    id: asOutlineNodeId(textFields.id),
    documentId: asDocumentId(textFields.documentId),
    parentNodeId:
      textFields.parentNodeId === null ? null : asOutlineNodeId(textFields.parentNodeId),
    orderKey: textFields.orderKey,
    contentMarkdown: textFields.contentMarkdown,
    contentText: textFields.contentText,
    noteMarkdown: textFields.noteMarkdown,
    noteText: textFields.noteText,
    checked,
    collapsed,
    authorType,
    authorId: typedAuthorId,
    sourceBindingId:
      sourceBindingId.value === null ? null : asThreadBindingId(sourceBindingId.value),
    mirrorOfNodeId:
      mirrorOfNodeId.value === null ? null : asOutlineNodeId(mirrorOfNodeId.value),
    mirrorCount,
    rolledOverToDocId:
      rolledOverToDocId.value === null ? null : asDocumentId(rolledOverToDocId.value),
    embeddedEntity,
    createdAt: textFields.createdAt,
    updatedAt: textFields.updatedAt,
    deletedAt: textFields.deletedAt,
  };
}

const FORBIDDEN_RECORD_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);
const MAX_ENVELOPE_BYTES = 64 * 1024;

function parseSummary(value: unknown): ComputeSummary | null {
  if (!isPlainRecord(value)) return null;
  const out: Record<string, ComputeScalar> = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_RECORD_KEYS.has(key) || !Object.hasOwn(value, key)) continue;
    const entry = value[key];
    if (
      entry === null ||
      typeof entry === "string" ||
      typeof entry === "boolean" ||
      (typeof entry === "number" && Number.isFinite(entry))
    ) {
      out[key] = entry;
      continue;
    }
    return null;
  }
  return out;
}

export function guardPdfJobRequest(value: unknown): PdfJobRequest | null {
  if (!isPlainRecord(value)) return null;
  const targetKind = narrowComputeJobKind(value.kind);
  if (value.v !== COMPUTE_PROTOCOL_VERSION || targetKind !== "pdf" || value.op !== "extract") {
    return null;
  }
  const jobId = readNonEmptyStringField(value, "jobId");
  const inputPath = readNonEmptyStringField(value, "inputPath");
  const outputPath = readNonEmptyStringField(value, "outputPath");
  const mimeType = readOptionalStringField(value, "mimeType");
  if (jobId === null || inputPath === null || outputPath === null || !mimeType.ok) return null;
  return {
    v: COMPUTE_PROTOCOL_VERSION,
    kind: "pdf",
    op: "extract",
    jobId,
    inputPath,
    outputPath,
    ...(mimeType.value !== undefined ? { mimeType: mimeType.value } : {}),
  };
}

export function guardParseJobRequest(value: unknown): ParseJobRequest | null {
  if (!isPlainRecord(value) || value.v !== COMPUTE_PROTOCOL_VERSION || value.kind !== "parse") {
    return null;
  }
  const jobId = readNonEmptyStringField(value, "jobId");
  const inputPath = readNonEmptyStringField(value, "inputPath");
  const outputPath = readNonEmptyStringField(value, "outputPath");
  if (jobId === null || inputPath === null || outputPath === null) return null;

  if (value.op === "parse") {
    return { v: COMPUTE_PROTOCOL_VERSION, kind: "parse", op: "parse", jobId, inputPath, outputPath };
  }
  if (value.op === "tokenize_fts") {
    const preserve = readOptionalBooleanField(value, "preserveOversizedTokens");
    const includeShort = readOptionalBooleanField(value, "includeShortCjkRuns");
    if (!preserve.ok || !includeShort.ok) return null;
    return {
      v: COMPUTE_PROTOCOL_VERSION,
      kind: "parse",
      op: "tokenize_fts",
      jobId,
      inputPath,
      outputPath,
      ...(preserve.value !== undefined ? { preserveOversizedTokens: preserve.value } : {}),
      ...(includeShort.value !== undefined ? { includeShortCjkRuns: includeShort.value } : {}),
    };
  }
  if (value.op === "chunk_and_embed") {
    const embedLocal = value.embedLocal;
    const dimensions = readNonNegativeIntField(value, "dimensions");
    const minTokens = readOptionalFiniteNumberField(value, "minTokens");
    const maxTokens = readOptionalFiniteNumberField(value, "maxTokens");
    const overlapRatio = readOptionalFiniteNumberField(value, "overlapRatio");
    if (
      typeof embedLocal !== "boolean" ||
      dimensions === null ||
      !minTokens.ok ||
      !maxTokens.ok ||
      !overlapRatio.ok
    ) {
      return null;
    }
    return {
      v: COMPUTE_PROTOCOL_VERSION,
      kind: "parse",
      op: "chunk_and_embed",
      jobId,
      inputPath,
      outputPath,
      embedLocal,
      dimensions,
      ...(minTokens.value !== undefined ? { minTokens: minTokens.value } : {}),
      ...(maxTokens.value !== undefined ? { maxTokens: maxTokens.value } : {}),
      ...(overlapRatio.value !== undefined ? { overlapRatio: overlapRatio.value } : {}),
    };
  }
  return null;
}

export function guardExportJobRequest(value: unknown): ExportJobRequest | null {
  if (!isPlainRecord(value) || value.v !== COMPUTE_PROTOCOL_VERSION || value.kind !== "export") {
    return null;
  }
  const jobId = readNonEmptyStringField(value, "jobId");
  if (jobId === null) return null;
  const exportOp = EXPORT_JOB_OPS.find((entry) => entry === value.op) ?? null;
  if (exportOp === "noop") {
    return { v: COMPUTE_PROTOCOL_VERSION, kind: "export", op: "noop", jobId };
  }
  const inputPath = readNonEmptyStringField(value, "inputPath");
  const outputPath = readNonEmptyStringField(value, "outputPath");
  if (inputPath === null || outputPath === null) return null;
  if (exportOp === "garden_highlight") {
    return {
      v: COMPUTE_PROTOCOL_VERSION,
      kind: "export",
      op: "garden_highlight",
      jobId,
      inputPath,
      outputPath,
    };
  }
  if (exportOp === "docx") {
    return {
      v: COMPUTE_PROTOCOL_VERSION,
      kind: "export",
      op: "docx",
      jobId,
      inputPath,
      outputPath,
    };
  }
  return null;
}

export function guardComputeJobEnvelope(value: unknown): ComputeJobEnvelope | null {
  if (!isPlainRecord(value) || value.v !== COMPUTE_PROTOCOL_VERSION) return null;
  const ok = value.ok;
  const jobId = readNonEmptyStringField(value, "jobId");
  const kind = narrowComputeJobKind(value.kind);
  const op = readNonEmptyStringField(value, "op");
  const peakRssBytes = readFiniteNumberField(value, "peakRssBytes");
  const durationMs = readFiniteNumberField(value, "durationMs");
  if (
    typeof ok !== "boolean" ||
    jobId === null ||
    kind === null ||
    op === null ||
    peakRssBytes === null ||
    peakRssBytes < 0 ||
    durationMs === null ||
    durationMs < 0
  ) {
    return null;
  }
  if (ok) {
    const resultPath = readOptionalStringField(value, "resultPath");
    if (!resultPath.ok) return null;
    const rawSummary = value.summary;
    const summary = rawSummary === undefined ? undefined : parseSummary(rawSummary);
    if (summary === null) return null;
    return {
      v: COMPUTE_PROTOCOL_VERSION,
      ok: true,
      jobId,
      kind,
      op,
      ...(resultPath.value !== undefined ? { resultPath: resultPath.value } : {}),
      ...(summary !== undefined ? { summary } : {}),
      peakRssBytes,
      durationMs,
    };
  }
  const errorCode = readNonEmptyStringField(value, "errorCode");
  const errorMessage = readStringField(value, "errorMessage");
  const retryable = value.retryable;
  if (errorCode === null || errorMessage === null || typeof retryable !== "boolean") {
    return null;
  }
  return {
    v: COMPUTE_PROTOCOL_VERSION,
    ok: false,
    jobId,
    kind,
    op,
    errorCode,
    errorMessage,
    retryable,
    peakRssBytes,
    durationMs,
  };
}

function parseOptionalPdfPages(
  value: unknown,
): { readonly ok: true; readonly value: { page: number; text: string }[] | undefined } | { readonly ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(value)) return { ok: false };
  const out: { page: number; text: string }[] = [];
  for (const item of value) {
    if (!isPlainRecord(item)) return { ok: false };
    const page = readNonNegativeIntField(item, "page");
    const text = readStringField(item, "text");
    if (page === null || text === null) return { ok: false };
    out.push({ page, text });
  }
  return { ok: true, value: out };
}

function parseOptionalOutlineNodes(
  value: unknown,
): { readonly ok: true; readonly value: ComputeOutlineNode[] | undefined } | { readonly ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(value)) return { ok: false };
  const out: ComputeOutlineNode[] = [];
  for (const item of value) {
    const node = parseOutlineNode(item);
    if (node === null) return { ok: false };
    out.push(node);
  }
  return { ok: true, value: out };
}

export function guardChunkEntityInput(value: unknown): GuardedChunkEntityInput | null {
  if (!isPlainRecord(value)) return null;
  const entityType = narrowOpenEntityType(value.entityType);
  const entityId = readStringField(value, "entityId");
  const title = readStringField(value, "title");
  const contentMarkdown = readStringField(value, "contentMarkdown");
  if (entityType === null || entityId === null || title === null || contentMarkdown === null) {
    return null;
  }
  const scopeRootType =
    value.scopeRootType === undefined ? undefined : narrowOpenEntityType(value.scopeRootType);
  if (value.scopeRootType !== undefined && scopeRootType === null) return null;
  const scopeRootId = readOptionalStringField(value, "scopeRootId");
  const trustTier =
    value.trustTier === undefined ? undefined : narrowContentTrustTier(value.trustTier);
  if (value.trustTier !== undefined && trustTier === null) return null;
  const kind = value.kind === undefined ? undefined : narrowDocumentKind(value.kind);
  if (value.kind !== undefined && kind === null) return null;
  const contentText = readOptionalStringField(value, "contentText");
  const tags = readOptionalStringArrayField(value, "tags");
  const outlineNodes = parseOptionalOutlineNodes(value.outlineNodes);
  const pdfPages = parseOptionalPdfPages(value.pdfPages);
  if (!scopeRootId.ok || !contentText.ok || !tags.ok || !outlineNodes.ok || !pdfPages.ok) {
    return null;
  }
  return {
    entityType,
    entityId,
    ...(scopeRootType !== undefined && scopeRootType !== null ? { scopeRootType } : {}),
    ...(scopeRootId.value !== undefined ? { scopeRootId: scopeRootId.value } : {}),
    ...(trustTier !== undefined && trustTier !== null ? { trustTier } : {}),
    title,
    ...(kind !== undefined && kind !== null ? { kind } : {}),
    contentMarkdown,
    ...(contentText.value !== undefined ? { contentText: contentText.value } : {}),
    ...(tags.value !== undefined ? { tags: tags.value } : {}),
    ...(outlineNodes.value !== undefined ? { outlineNodes: outlineNodes.value } : {}),
    ...(pdfPages.value !== undefined ? { pdfPages: pdfPages.value } : {}),
  };
}

export function guardChunkJsonlDraftRecord(value: unknown): ChunkJsonlDraftRecord | null {
  if (!isPlainRecord(value)) return null;
  const entityType = narrowOpenEntityType(value.entityType);
  const entityId = readStringField(value, "entityId");
  const scopeRootType = narrowOpenEntityType(value.scopeRootType);
  const scopeRootId = readStringField(value, "scopeRootId");
  const trustTier = narrowContentTrustTier(value.trustTier);
  const chunkIndex = readNonNegativeIntField(value, "chunkIndex");
  const headingPath = readNullableStringField(value, "headingPath");
  const nodeId = readNullableStringField(value, "nodeId");
  const tokenCount = readNonNegativeIntField(value, "tokenCount");
  const snippet = readStringField(value, "snippet");
  const contentText = readStringField(value, "contentText");
  const contentHash = readStringField(value, "contentHash");
  const vecBase64 = readOptionalStringField(value, "localVectorF32Base64");
  const vecDim = readOptionalFiniteNumberField(value, "localVectorDimensions");
  if (
    entityType === null ||
    entityId === null ||
    scopeRootType === null ||
    scopeRootId === null ||
    trustTier === null ||
    chunkIndex === null ||
    !headingPath.ok ||
    !nodeId.ok ||
    tokenCount === null ||
    snippet === null ||
    contentText === null ||
    contentHash === null ||
    !vecBase64.ok ||
    !vecDim.ok
  ) {
    return null;
  }
  return {
    entityType,
    entityId,
    scopeRootType,
    scopeRootId,
    trustTier,
    chunkIndex,
    headingPath: headingPath.value,
    nodeId: nodeId.value,
    tokenCount,
    snippet,
    contentText,
    contentHash,
    ...(vecBase64.value !== undefined ? { localVectorF32Base64: vecBase64.value } : {}),
    ...(vecDim.value !== undefined ? { localVectorDimensions: vecDim.value } : {}),
  };
}

export function guardGardenHighlightInput(value: unknown): GardenHighlightInputPayload | null {
  if (!isPlainRecord(value)) return null;
  const code = readStringField(value, "code");
  const lang = readOptionalNullableStringField(value, "lang");
  if (code === null || !lang.ok) return null;
  return {
    code,
    ...(lang.value !== undefined ? { lang: lang.value } : {}),
  };
}

export function guardDocxExportInput(value: unknown): DocxExportInputPayload | null {
  if (!isPlainRecord(value)) return null;
  const title = readOptionalStringField(value, "title");
  const markdown = readStringField(value, "markdown");
  const creator = readOptionalStringField(value, "creator");
  const createdAt = readOptionalStringField(value, "createdAt");
  const updatedAt = readOptionalStringField(value, "updatedAt");
  if (!title.ok || markdown === null || !creator.ok || !createdAt.ok || !updatedAt.ok) {
    return null;
  }
  let media: DocxMediaInputPayload[] | undefined;
  if (value.media !== undefined) {
    if (!Array.isArray(value.media)) return null;
    media = [];
    for (const item of value.media) {
      if (!isPlainRecord(item)) return null;
      const url = readStringField(item, "url");
      const dataBase64 = readStringField(item, "dataBase64");
      const mimeType = readStringField(item, "mimeType");
      const filename = readOptionalStringField(item, "filename");
      if (url === null || dataBase64 === null || mimeType === null || !filename.ok) return null;
      media.push({
        url,
        dataBase64,
        mimeType,
        ...(filename.value !== undefined ? { filename: filename.value } : {}),
      });
    }
  }
  return {
    ...(title.value !== undefined ? { title: title.value } : {}),
    markdown,
    ...(creator.value !== undefined ? { creator: creator.value } : {}),
    ...(createdAt.value !== undefined ? { createdAt: createdAt.value } : {}),
    ...(updatedAt.value !== undefined ? { updatedAt: updatedAt.value } : {}),
    ...(media !== undefined ? { media } : {}),
  };
}

export function readEnvelopeFromFile(filePath: string): ComputeJobEnvelope | null {
  const rawBytes = readFileNoFollowBytesBounded(filePath, MAX_ENVELOPE_BYTES);
  if (rawBytes === null) return null;
  const rawText = Buffer.from(
    rawBytes.buffer,
    rawBytes.byteOffset,
    rawBytes.byteLength,
  )
    .toString("utf8")
    .trim();
  if (rawText.length === 0) return null;
  let parsedUnknown: unknown;
  try {
    parsedUnknown = parseJsonUnknown(rawText);
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  return guardComputeJobEnvelope(parsedUnknown);
}
