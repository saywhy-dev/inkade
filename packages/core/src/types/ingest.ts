import { z } from "zod";
import {
  CAPTURE_CLIENT_MAX_LENGTH,
  CAPTURE_SOURCES,
  isSafeCaptureOriginUrl,
  isValidCaptureClient,
} from "../contracts/capture-source-pure.ts";
import {
  documentIdSchema,
  outlineNodeIdSchema,
  spaceIdSchema,
  type AttachmentId,
  type AuditBatchId,
  type DocumentAssetId,
  type DocumentId,
  type IngestWebhookId,
  type RssFeedId,
  type SpaceId,
  type WorkspaceId,
} from "../ids.ts";
import { dailyDateSchema, documentKindSchema, type DocumentKind } from "./common.ts";
import type { DocumentRecord } from "./document.ts";
import type { OutlineNode } from "./outline.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export interface RssFeedRecord {
  readonly id: RssFeedId;
  readonly workspaceId: WorkspaceId;
  readonly url: string;
  readonly title: string;
  readonly targetSpaceId: SpaceId;
  readonly enabled: boolean;
  readonly etag: string | null;
  readonly lastModified: string | null;
  readonly lastFetchedAt: string | null;
  readonly lastError: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const createRssFeedInputSchema = z.object({
  url: z.url().max(2000),
  title: z.string().trim().min(1).max(200).optional(),
  targetSpaceId: spaceIdSchema.optional(),
  enabled: z.boolean().default(true),
});
export type CreateRssFeedInput = z.input<typeof createRssFeedInputSchema>;
export type ParsedCreateRssFeedInput = z.infer<typeof createRssFeedInputSchema>;

export const updateRssFeedInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  targetSpaceId: spaceIdSchema.optional(),
  enabled: z.boolean().optional(),
});
export type UpdateRssFeedInput = z.infer<typeof updateRssFeedInputSchema>;

export interface RssSyncResult {
  readonly feed: RssFeedRecord;
  readonly fetchedCount: number;
  readonly createdCount: number;
  readonly skippedCount: number;
  readonly notModified: boolean;
  readonly createdDocumentIds: readonly DocumentId[];
}

export interface IngestWebhookRecord {
  readonly id: IngestWebhookId;
  readonly workspaceId: WorkspaceId;
  readonly name: string;
  readonly tokenPrefix: string;
  readonly targetSpaceId: SpaceId;
  readonly defaultKind: DocumentKind;
  readonly tags: readonly string[];
  readonly enabled: boolean;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
}

export const createIngestWebhookInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  targetSpaceId: spaceIdSchema.optional(),
  defaultKind: documentKindSchema.default("clip"),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
  enabled: z.boolean().default(true),
});
export type CreateIngestWebhookInput = z.input<typeof createIngestWebhookInputSchema>;
export type ParsedCreateIngestWebhookInput = z.infer<typeof createIngestWebhookInputSchema>;

export const updateIngestWebhookInputSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  targetSpaceId: spaceIdSchema.optional(),
  defaultKind: documentKindSchema.optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateIngestWebhookInput = z.infer<typeof updateIngestWebhookInputSchema>;

export interface CreateIngestWebhookResponse {
  readonly webhook: IngestWebhookRecord;
  readonly rawToken: string;
  readonly ingestPath: string;
}

export const webhookIngestPayloadSchema = z
  .object({
    title: z.string().trim().max(500).optional(),
    contentMarkdown: z.string().max(1_000_000).optional(),
    text: z.string().max(1_000_000).optional(),
    url: z.url().max(2000).optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    kind: documentKindSchema.optional(),
    properties: z.record(z.string(), z.unknown()).optional(),
    sourceMeta: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(
    (v) => Boolean(v.contentMarkdown?.trim() || v.text?.trim() || v.url?.trim() || v.title?.trim()),
    { message: "Webhook payload must provide contentMarkdown, text, title, or url" },
  );
export type WebhookIngestPayload = z.input<typeof webhookIngestPayloadSchema>;
export type ParsedWebhookIngestPayload = z.infer<typeof webhookIngestPayloadSchema>;

export interface WebhookIngestResult {
  readonly webhookId: IngestWebhookId;
  readonly document: DocumentRecord;
  readonly batchId: AuditBatchId;
}

export const AUDIO_TRANSCRIBE_TARGETS = /*#__PURE__*/ defineLiteralSet(["clip", "daily", "document", "transcript"]);
export type AudioTranscribeTarget = (typeof AUDIO_TRANSCRIBE_TARGETS.values)[number];
export const audioTranscribeTargetSchema = z.enum(AUDIO_TRANSCRIBE_TARGETS.values);

export const AUDIO_TRANSCRIBE_MODES = /*#__PURE__*/ defineLiteralSet(["raw_only", "merge_notes"]);
export type AudioTranscribeMode = (typeof AUDIO_TRANSCRIBE_MODES.values)[number];
export const audioTranscribeModeSchema = z.enum(AUDIO_TRANSCRIBE_MODES.values);

export const AUDIO_LANGUAGE_HINTS = /*#__PURE__*/ defineLiteralSet(["auto", "zh-en", "zh", "en"]);
export type AudioLanguageHint = (typeof AUDIO_LANGUAGE_HINTS.values)[number];
export const audioLanguageHintSchema = z.enum(AUDIO_LANGUAGE_HINTS.values);

export const audioTranscribeJsonInputSchema = z.object({
  filename: z.string().trim().min(1).max(255).default("voice-memo.webm"),
  mimeType: z.string().trim().min(1).max(120).default("audio/webm"),
  contentBase64: z.string().min(1).max(40_000_000),
  language: z.string().trim().max(24).optional(),
  languageHint: audioLanguageHintSchema.optional(),
  mode: audioTranscribeModeSchema.default("raw_only"),
  userNotesMarkdown: z.string().max(100_000).optional(),
  title: z.string().trim().max(300).optional(),
  spaceId: spaceIdSchema.optional(),
  target: audioTranscribeTargetSchema.default("clip"),
  documentId: documentIdSchema.optional(),
  targetDocumentId: documentIdSchema.optional(),
  dailyDate: dailyDateSchema.optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  transcriptionModel: z.string().trim().max(120).optional(),
  captureSource: z.enum(CAPTURE_SOURCES.values).optional(),
  captureOriginUrl: z
    .string()
    .trim()
    .min(1)
    .refine(isSafeCaptureOriginUrl, {
      message: "captureOriginUrl must use http:// or https://",
    })
    .optional(),
  captureClient: z
    .string()
    .trim()
    .min(1)
    .max(CAPTURE_CLIENT_MAX_LENGTH)
    .refine(isValidCaptureClient, {
      message: "captureClient must not contain control characters",
    })
    .optional(),
});
export type AudioTranscribeJsonInput = z.input<typeof audioTranscribeJsonInputSchema>;

export interface AudioTranscribeResult {
  readonly text: string;
  readonly language: string | null;
  readonly durationSec: number | null;
  readonly attachmentId: AttachmentId;
  readonly assetId: DocumentAssetId | null;
  readonly mode?: AudioTranscribeMode | undefined;
  readonly suggestedActionItems?: readonly string[] | undefined;
  readonly batchId?: AuditBatchId | undefined;
  readonly formattedMarkdown?: string | undefined;
  readonly downloadUrl?: string | undefined;
  readonly document?: DocumentRecord | null | undefined;
  readonly node?: OutlineNode | null | undefined;
}

export const createMirrorNodeInputSchema = z.object({
  targetDocumentId: documentIdSchema,
  parentNodeId: outlineNodeIdSchema.nullable().default(null),
  afterNodeId: outlineNodeIdSchema.nullable().optional(),
  beforeNodeId: outlineNodeIdSchema.nullable().optional(),
});
export type CreateMirrorNodeInput = z.input<typeof createMirrorNodeInputSchema>;
