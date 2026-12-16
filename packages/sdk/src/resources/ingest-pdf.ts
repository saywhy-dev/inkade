import type {
  AudioLanguageHint,
  AudioTranscribeJsonInput,
  AudioTranscribeMode,
  AudioTranscribeResult,
  AudioTranscribeTarget,
  CreateIngestWebhookInput,
  CreateIngestWebhookResponse,
  CreatePdfAnnotationInput,
  CreateRssFeedInput,
  DocumentAsset,
  DocumentAssetId,
  DocumentId,
  ImportCommitInput,
  ImportCommitResult,
  ImportConflictPolicy,
  ImportFormat,
  ImportPreviewInput,
  ImportPreviewResult,
  IngestWebhookId,
  IngestWebhookRecord,
  PdfAnnotationMutationResult,
  PdfDistillPageInput,
  PdfDistillPageResult,
  RssFeedId,
  RssFeedRecord,
  RssSyncResult,
  SpaceId,
  UpdatePdfAnnotationInput,
  UploadPdfWorkspaceResult,
} from "@inkade/core";
import { buildMultipartBody, type InkadeHttpTransport } from "../http-transport.ts";

export interface ImportMultipartInput {
  readonly format: ImportFormat;
  readonly file: Blob;
  readonly filename?: string | undefined;
  readonly targetSpaceId?: SpaceId | undefined;
  readonly conflictPolicy?: ImportConflictPolicy | undefined;
  readonly defaultTags?: readonly string[] | undefined;
}

export interface UploadPdfMultipartInput {
  readonly file: Blob;
  readonly filename?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly title?: string | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly tags?: readonly string[] | undefined;
}

export interface AudioTranscribeMultipartInput {
  readonly file: Blob;
  readonly filename?: string | undefined;
  readonly language?: string | undefined;
  readonly languageHint?: AudioLanguageHint | undefined;
  readonly mode?: AudioTranscribeMode | undefined;
  readonly userNotesMarkdown?: string | undefined;
  readonly title?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly target?: AudioTranscribeTarget | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly targetDocumentId?: DocumentId | undefined;
  readonly dailyDate?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly transcriptionModel?: string | undefined;
}

function buildImportFormData(input: ImportMultipartInput): FormData {
  return buildMultipartBody(
    {
      file: {
        data: input.file,
        filename: input.filename ?? "import.bin",
      },
    },
    {
      format: input.format,
      filename: input.filename,
      targetSpaceId: input.targetSpaceId,
      conflictPolicy: input.conflictPolicy,
      defaultTags: input.defaultTags,
    },
  );
}

export interface ImportResource {
  preview(input: ImportPreviewInput | ImportMultipartInput): Promise<ImportPreviewResult>;
  commit(input: ImportCommitInput | ImportMultipartInput): Promise<ImportCommitResult>;
}

export function createImportResource(transport: InkadeHttpTransport): ImportResource {
  return {
    preview(input) {
      if ("file" in input) {
        return transport.requestJson<ImportPreviewResult>("/api/v1/import/preview", {
          method: "POST",
          body: buildImportFormData(input),
        });
      }
      return transport.requestJson<ImportPreviewResult>("/api/v1/import/preview", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },

    commit(input) {
      if ("file" in input) {
        return transport.requestJson<ImportCommitResult>("/api/v1/import/commit", {
          method: "POST",
          body: buildImportFormData(input),
        });
      }
      return transport.requestJson<ImportCommitResult>("/api/v1/import/commit", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
  };
}

export interface PdfResource {
  upload(input: UploadPdfMultipartInput): Promise<UploadPdfWorkspaceResult>;
  getByDocument(documentId: DocumentId): Promise<{ readonly asset: DocumentAsset | null }>;
  fetchBytes(assetId: DocumentAssetId, headers?: Record<string, string>): Promise<Uint8Array>;
  createAnnotation(
    assetId: DocumentAssetId,
    input: CreatePdfAnnotationInput,
  ): Promise<PdfAnnotationMutationResult>;
  updateAnnotation(
    assetId: DocumentAssetId,
    annotationId: string,
    input: UpdatePdfAnnotationInput,
  ): Promise<DocumentAsset>;
  deleteAnnotation(assetId: DocumentAssetId, annotationId: string): Promise<DocumentAsset>;
  distillPage(assetId: DocumentAssetId, input: PdfDistillPageInput): Promise<PdfDistillPageResult>;
}

export function createPdfResource(transport: InkadeHttpTransport): PdfResource {
  return {
    upload(input) {
      const fd = buildMultipartBody(
        {
          file: {
            data: input.file,
            filename: input.filename ?? "document.pdf",
          },
        },
        {
          filename: input.filename,
          spaceId: input.spaceId,
          title: input.title,
          documentId: input.documentId,
          tags: input.tags,
        },
      );
      return transport.requestJson<UploadPdfWorkspaceResult>("/api/v1/pdf/upload", {
        method: "POST",
        body: fd,
      });
    },

    getByDocument(documentId) {
      return transport.requestJson<{ readonly asset: DocumentAsset | null }>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/pdf-asset`,
      );
    },

    async fetchBytes(assetId, headers) {
      const res = await transport.requestRaw(
        `/api/v1/pdf-assets/${encodeURIComponent(assetId)}/file`,
        headers ? { headers } : {},
      );
      return new Uint8Array(await res.arrayBuffer());
    },

    createAnnotation(assetId, input) {
      return transport.requestJson<PdfAnnotationMutationResult>(
        `/api/v1/pdf-assets/${encodeURIComponent(assetId)}/annotations`,
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
    },

    async updateAnnotation(assetId, annotationId, input) {
      const res = await transport.requestJson<{ readonly asset: DocumentAsset }>(
        `/api/v1/pdf-assets/${encodeURIComponent(assetId)}/annotations/${encodeURIComponent(annotationId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(input),
        },
      );
      return res.asset;
    },

    async deleteAnnotation(assetId, annotationId) {
      const res = await transport.requestJson<{ readonly asset: DocumentAsset }>(
        `/api/v1/pdf-assets/${encodeURIComponent(assetId)}/annotations/${encodeURIComponent(annotationId)}`,
        { method: "DELETE" },
      );
      return res.asset;
    },

    distillPage(assetId, input) {
      return transport.requestJson<PdfDistillPageResult>(
        `/api/v1/pdf-assets/${encodeURIComponent(assetId)}/distill-page`,
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
    },
  };
}

export interface RssFeedsResource {
  list(): Promise<readonly RssFeedRecord[]>;
  create(input: CreateRssFeedInput): Promise<RssFeedRecord>;
  delete(id: RssFeedId): Promise<void>;
  sync(id: RssFeedId): Promise<RssSyncResult>;
  syncAll(): Promise<readonly RssSyncResult[]>;
}

export function createRssFeedsResource(transport: InkadeHttpTransport): RssFeedsResource {
  return {
    async list() {
      const res = await transport.requestJson<{ readonly feeds: readonly RssFeedRecord[] }>(
        "/api/v1/rss-feeds",
      );
      return res.feeds;
    },

    async create(input) {
      const res = await transport.requestJson<{ readonly feed: RssFeedRecord }>(
        "/api/v1/rss-feeds",
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
      return res.feed;
    },

    async delete(id) {
      await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/rss-feeds/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
    },

    sync(id) {
      return transport.requestJson<RssSyncResult>(
        `/api/v1/rss-feeds/${encodeURIComponent(id)}/sync`,
        { method: "POST" },
      );
    },

    async syncAll() {
      const res = await transport.requestJson<{ readonly results: readonly RssSyncResult[] }>(
        "/api/v1/rss-feeds/sync",
        { method: "POST" },
      );
      return res.results;
    },
  };
}

export interface WebhooksResource {
  list(): Promise<readonly IngestWebhookRecord[]>;
  create(input: CreateIngestWebhookInput): Promise<CreateIngestWebhookResponse>;
  delete(id: IngestWebhookId): Promise<void>;
}

export function createWebhooksResource(transport: InkadeHttpTransport): WebhooksResource {
  return {
    async list() {
      const res = await transport.requestJson<{
        readonly webhooks: readonly IngestWebhookRecord[];
      }>("/api/v1/ingest-webhooks");
      return res.webhooks;
    },

    create(input) {
      return transport.requestJson<CreateIngestWebhookResponse>("/api/v1/ingest-webhooks", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },

    async delete(id) {
      await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/ingest-webhooks/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
    },
  };
}

export interface IngestAudioResource {
  transcribe(
    input: AudioTranscribeMultipartInput | AudioTranscribeJsonInput,
  ): Promise<AudioTranscribeResult>;
}

export function createIngestAudioResource(transport: InkadeHttpTransport): IngestAudioResource {
  return {
    transcribe(input) {
      if ("file" in input) {
        const fd = buildMultipartBody(
          {
            file: {
              data: input.file,
              filename: input.filename ?? "voice-memo.webm",
            },
          },
          {
            filename: input.filename,
            language: input.language,
            languageHint: input.languageHint,
            mode: input.mode,
            userNotesMarkdown: input.userNotesMarkdown,
            title: input.title,
            spaceId: input.spaceId,
            target: input.target,
            documentId: input.documentId,
            targetDocumentId: input.targetDocumentId,
            dailyDate: input.dailyDate,
            tags: input.tags,
            transcriptionModel: input.transcriptionModel,
          },
        );
        return transport.requestJson<AudioTranscribeResult>("/api/v1/ingest/audio", {
          method: "POST",
          body: fd,
        });
      }
      return transport.requestJson<AudioTranscribeResult>("/api/v1/ingest/audio", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
  };
}
