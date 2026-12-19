import type {
  AudioLanguageHint,
  AudioTranscribeJsonInput,
  AudioTranscribeMode,
  AudioTranscribeResult,
  AudioTranscribeTarget,
  CaptureSource,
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
import {
  DELETE_PDF_ASSET_ANNOTATION_ENDPOINT,
  DELETE_INGEST_WEBHOOK_ENDPOINT,
  DELETE_RSS_FEED_ENDPOINT,
  GET_DOCUMENT_PDF_ASSET_ENDPOINT,
  GET_INGEST_WEBHOOKS_ENDPOINT,
  GET_PDF_ASSET_FILE_ENDPOINT,
  GET_RSS_FEEDS_ENDPOINT,
  PATCH_PDF_ASSET_ANNOTATION_ENDPOINT,
  POST_IMPORT_COMMIT_ENDPOINT,
  POST_IMPORT_PREVIEW_ENDPOINT,
  POST_INGEST_AUDIO_ENDPOINT,
  POST_INGEST_WEBHOOKS_ENDPOINT,
  POST_PDF_ASSET_ANNOTATION_ENDPOINT,
  POST_PDF_ASSET_DISTILL_PAGE_ENDPOINT,
  POST_PDF_UPLOAD_ENDPOINT,
  POST_RSS_FEEDS_ENDPOINT,
  POST_RSS_FEEDS_SYNC_ALL_ENDPOINT,
  POST_RSS_FEED_SYNC_ENDPOINT,
  interpolateEndpointPath,
} from "@inkade/core/contracts";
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
  readonly captureSource?: CaptureSource | undefined;
  readonly captureOriginUrl?: string | undefined;
  readonly captureClient?: string | undefined;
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
        return transport.requestJson<ImportPreviewResult>(POST_IMPORT_PREVIEW_ENDPOINT.path, {
          method: "POST",
          body: buildImportFormData(input),
        });
      }
      return transport.requestContract(POST_IMPORT_PREVIEW_ENDPOINT, { body: input });
    },

    commit(input) {
      if ("file" in input) {
        return transport.requestJson<ImportCommitResult>(POST_IMPORT_COMMIT_ENDPOINT.path, {
          method: "POST",
          body: buildImportFormData(input),
        });
      }
      return transport.requestContract(POST_IMPORT_COMMIT_ENDPOINT, { body: input });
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
      return transport.requestJson<UploadPdfWorkspaceResult>(POST_PDF_UPLOAD_ENDPOINT.path, {
        method: "POST",
        body: fd,
      });
    },

    getByDocument(documentId) {
      return transport.requestContract(GET_DOCUMENT_PDF_ASSET_ENDPOINT, {
        params: { id: documentId },
      });
    },

    async fetchBytes(assetId, headers) {
      const res = await transport.requestRaw(
        interpolateEndpointPath(GET_PDF_ASSET_FILE_ENDPOINT.path, { assetId }),
        headers ? { headers } : {},
      );
      return new Uint8Array(await res.arrayBuffer());
    },

    createAnnotation(assetId, input) {
      return transport.requestContract(POST_PDF_ASSET_ANNOTATION_ENDPOINT, {
        params: { assetId },
        body: input,
      });
    },

    async updateAnnotation(assetId, annotationId, input) {
      const res = await transport.requestContract(PATCH_PDF_ASSET_ANNOTATION_ENDPOINT, {
        params: { assetId, annotationId },
        body: input,
      });
      return res.asset;
    },

    async deleteAnnotation(assetId, annotationId) {
      const res = await transport.requestContract(DELETE_PDF_ASSET_ANNOTATION_ENDPOINT, {
        params: { assetId, annotationId },
      });
      return res.asset;
    },

    distillPage(assetId, input) {
      return transport.requestContract(POST_PDF_ASSET_DISTILL_PAGE_ENDPOINT, {
        params: { assetId },
        body: input,
      });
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
      const res = await transport.requestContract(GET_RSS_FEEDS_ENDPOINT, {});
      return res.feeds;
    },

    async create(input) {
      const res = await transport.requestContract(POST_RSS_FEEDS_ENDPOINT, {
        body: input,
      });
      return res.feed;
    },

    async delete(id) {
      await transport.requestContract(DELETE_RSS_FEED_ENDPOINT, {
        params: { id },
      });
    },

    sync(id) {
      return transport.requestContract(POST_RSS_FEED_SYNC_ENDPOINT, {
        params: { id },
      });
    },

    async syncAll() {
      const res = await transport.requestContract(POST_RSS_FEEDS_SYNC_ALL_ENDPOINT, {});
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
      const res = await transport.requestContract(GET_INGEST_WEBHOOKS_ENDPOINT, {});
      return res.webhooks;
    },

    create(input) {
      return transport.requestContract(POST_INGEST_WEBHOOKS_ENDPOINT, { body: input });
    },

    async delete(id) {
      await transport.requestContract(DELETE_INGEST_WEBHOOK_ENDPOINT, {
        params: { id },
      });
    },
  };
}

export interface AudioTranscribeRequestOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface IngestAudioResource {
  transcribe(
    input: AudioTranscribeMultipartInput | AudioTranscribeJsonInput,
    options?: AudioTranscribeRequestOptions,
  ): Promise<AudioTranscribeResult>;
}

export function createIngestAudioResource(transport: InkadeHttpTransport): IngestAudioResource {
  return {
    transcribe(input, options) {
      const signalInit = options?.signal ? { signal: options.signal } : undefined;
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
            captureSource: input.captureSource,
            captureOriginUrl: input.captureOriginUrl,
            captureClient: input.captureClient,
          },
        );
        return transport.requestJson<AudioTranscribeResult>(POST_INGEST_AUDIO_ENDPOINT.path, {
          method: "POST",
          body: fd,
          ...signalInit,
        });
      }
      return transport.requestContract(POST_INGEST_AUDIO_ENDPOINT, { body: input }, signalInit);
    },
  };
}
