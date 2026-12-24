import type * as ExpoFileSystemTypes from "expo-file-system";
import {
  asObjectId,
  asSpaceId,
  asWorkspaceId,
  AUDIO_TRANSCRIBE_MODES,
  CORE_ENTITY_TYPES,
  createClientDeterministicId,
  ID_PREFIXES,
  IMPORT_FORMATS,
  isCaptureSource,
  isPlainRecord,
  isValidCaptureClient,
  MOBILE_CAPTURE_MORPH_MODES,
  type AttachmentId,
  type AUDIO_TRANSCRIBE_TARGETS,
  type AudioTranscribeMode,
  type AudioTranscribeResult,
  type CaptureSource,
  type EntityType,
  type ImportCommitResult,
  type ImportFormat,
  type ObjectBlobRecord,
  type SpaceId,
  type SyncMutationOp,
  type WorkspaceId,
  OBJECT_BLOB_ROLES,
  OBJECT_BLOB_SOURCES,
} from "@inkade/core";
import { MOBILE_CAPTURE_TARGETS, type MobileCaptureTarget } from "@inkade/core/pure";
import type { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, type InkadeClient, type UploadAttachmentResponse } from "@inkade/sdk";
import type { AtomicReplicaProjection, LocalReplicaStore } from "@inkade/sync-engine";
import type { CaptureMorphMode } from "../lib/capture-intent.ts";
import { resolveMobileCaptureClient } from "./capture-source-meta.ts";
import { useAppStore } from "../store/app-store.ts";
import {
  CaptureMediaTooLargeError,
  CaptureMicrophonePermissionDeniedError,
  MAX_CAPTURE_MEDIA_BYTES,
  type CaptureFileAdapter,
  type CapturePhotoAdapter,
  type CaptureVoiceAdapter,
  type NativeMediaAsset,
  type NativeVoiceRecording,
} from "./native-media-adapter.ts";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];
type ShowToastFn = ReturnType<typeof useAppStore.getState>["showToast"];

export interface CaptureUploadedAttachment {
  readonly attachmentId: AttachmentId;
  readonly filename: string;
  readonly mimeType: string;
  readonly downloadUrl: string;
}

export interface PhotoCaptureResult {
  readonly ok: boolean;
  readonly cancelled?: boolean | undefined;
  readonly attachment?: CaptureUploadedAttachment | undefined;
  readonly markdown?: string | undefined;
}

export interface FileImportCaptureResult {
  readonly ok: boolean;
  readonly cancelled?: boolean | undefined;
  readonly result?: ImportCommitResult | undefined;
}

export interface VoiceCaptureResult {
  readonly ok: boolean;
  readonly result?: AudioTranscribeResult | undefined;
  readonly persistedAsset?: NativeMediaAsset | undefined;
  readonly mode?: AudioTranscribeMode | undefined;
}

export interface ResolvedVoiceTranscribeOptions {
  readonly mode?: AudioTranscribeMode | undefined;
  readonly userNotesMarkdown?: string | undefined;
}

export interface CaptureAttachmentBindTarget {
  readonly entityType: Extract<EntityType, "document"> | Extract<EntityType, "task">;
  readonly entityId: string;
}

export interface BindCaptureAttachmentsResult {
  readonly boundCount: number;
  readonly failureCount: number;
}

export interface MultipartUriUploadRequest {
  readonly uri: string;
  readonly url: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly parameters: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal | undefined;
}

export type MultipartUriUploader = (
  request: MultipartUriUploadRequest,
) => Promise<{ readonly status: number; readonly body: string }>;

function mediaBytesToBlob(asset: NativeMediaAsset): Blob {
  if (!asset.data) {
    throw new Error("Expected in-memory media bytes when fallback upload is invoked");
  }
  if (asset.data instanceof Blob) return asset.data;
  if (
    asset.data.buffer instanceof ArrayBuffer &&
    asset.data.byteOffset === 0 &&
    asset.data.byteLength === asset.data.buffer.byteLength
  ) {
    return new Blob([asset.data.buffer], { type: asset.mimeType });
  }
  const copy = new Uint8Array(asset.data.byteLength);
  copy.set(asset.data);
  return new Blob([copy.buffer], { type: asset.mimeType });
}

function buildAuthAndWorkspaceHeaders(client: InkadeClient): Record<string, string> {
  const conn = client.getConnectionConfig();
  const headers: Record<string, string> = {};
  if (conn.token) {
    headers.authorization = `Bearer ${conn.token}`;
  }
  if (conn.workspaceId) {
    headers["X-Inkade-Workspace"] = conn.workspaceId;
  }
  return headers;
}

function compactStringParams(
  raw: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

function parseMultipartErrorResponse(status: number, bodyText: string): InkadeApiError {
  let code = "HTTP_ERROR";
  let message = `Request failed with status ${status}`;
  let details: Record<string, unknown> | undefined;
  if (bodyText.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(bodyText);
      if (isPlainRecord(parsed) && isPlainRecord(parsed.error)) {
        if (typeof parsed.error.code === "string") code = parsed.error.code;
        if (typeof parsed.error.message === "string") message = parsed.error.message;
        if (isPlainRecord(parsed.error.details)) details = parsed.error.details;
      } else if (isPlainRecord(parsed) && typeof parsed.message === "string") {
        message = parsed.message;
      }
    } catch {
      // intentional-fallback: non-JSON server error bodies still surface the HTTP status message.
    }
  }
  return new InkadeApiError(status, code, message, details);
}

async function performExpoFileUriUpload(
  request: MultipartUriUploadRequest,
): Promise<{ readonly status: number; readonly body: string }> {
  const fs: typeof ExpoFileSystemTypes = await import("expo-file-system");
  const file = new fs.File(request.uri);
  const task = new fs.UploadTask(file, request.url, {
    httpMethod: "POST",
    uploadType: fs.UploadType.MULTIPART,
    fieldName: "file",
    mimeType: request.mimeType,
    headers: { ...request.headers },
    parameters: { ...request.parameters },
    ...(request.signal ? { signal: request.signal } : {}),
  });
  try {
    const result = await task.uploadAsync();
    return { status: result.status, body: result.body };
  } finally {
    task.release();
  }
}

function raceWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    const err = new Error("Voice upload aborted");
    err.name = "AbortError";
    return Promise.reject(err);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      const err = new Error("Voice upload aborted");
      err.name = "AbortError";
      reject(err);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

async function uploadAssetViaUriOrSdk<T>(params: {
  readonly client: InkadeClient;
  readonly asset: NativeMediaAsset;
  readonly path: string;
  readonly parameters: Readonly<Record<string, string | undefined>>;
  readonly uploadFileUri?: MultipartUriUploader | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly sdkInMemoryFallback: () => Promise<T>;
}): Promise<T> {
  if (params.asset.byteSize > MAX_CAPTURE_MEDIA_BYTES) {
    throw new CaptureMediaTooLargeError(params.asset.byteSize);
  }
  if (params.asset.data !== undefined) {
    return raceWithAbortSignal(params.sdkInMemoryFallback(), params.signal);
  }
  const conn = params.client.getConnectionConfig();
  const uploader = params.uploadFileUri ?? performExpoFileUriUpload;
  const res = await raceWithAbortSignal(
    uploader({
      uri: params.asset.uri,
      url: `${conn.baseUrl}${params.path}`,
      filename: params.asset.filename,
      mimeType: params.asset.mimeType,
      headers: buildAuthAndWorkspaceHeaders(params.client),
      parameters: compactStringParams(params.parameters),
      ...(params.signal ? { signal: params.signal } : {}),
    }),
    params.signal,
  );
  if (res.status < 200 || res.status >= 300) {
    throw parseMultipartErrorResponse(res.status, res.body);
  }
  return JSON.parse(res.body) as T;
}

export function formatCaptureMediaMarkdown(
  filename: string,
  mimeType: string,
  downloadUrl: string,
  fallbackLabel = "",
): string {
  const label = filename.replace(/[[\]]/g, "").trim() || fallbackLabel.trim();
  const imagePrefix = mimeType.toLowerCase().startsWith("image/") ? "!" : "";
  return `${imagePrefix}[${label}](${downloadUrl})`;
}

export function resolveCaptureImportFormat(filename: string, mimeType: string): ImportFormat {
  const lowerName = filename.toLowerCase();
  const lowerMime = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  if (lowerName.endsWith(".docx") || lowerMime.includes("wordprocessingml")) return IMPORT_FORMATS.byKey.Docx;
  if (lowerName.endsWith(".html") || lowerName.endsWith(".htm") || lowerMime === "text/html") {
    return IMPORT_FORMATS.byKey.Html;
  }
  if (lowerName.endsWith(".zip") || lowerName.endsWith(".notion") || lowerMime === "application/zip") {
    return IMPORT_FORMATS.byKey.Notion;
  }
  if (
    lowerMime.startsWith("text/") ||
    lowerName.endsWith(".md") ||
    lowerName.endsWith(".markdown") ||
    lowerName.endsWith(".txt")
  ) {
    return IMPORT_FORMATS.byKey.Obsidian;
  }
  return IMPORT_FORMATS.byKey.Html;
}

export function resolveVoiceTranscribeTarget(
  target: MobileCaptureTarget,
  morphMode?: CaptureMorphMode,
  mergeWithNotes?: boolean,
):
  | typeof AUDIO_TRANSCRIBE_TARGETS.byKey.Daily
  | typeof AUDIO_TRANSCRIBE_TARGETS.byKey.Clip {
  if (
    morphMode === MOBILE_CAPTURE_MORPH_MODES.byKey.Article ||
    morphMode === MOBILE_CAPTURE_MORPH_MODES.byKey.Outline ||
    mergeWithNotes
  ) {
    return "clip";
  }
  return target === MOBILE_CAPTURE_TARGETS.byKey.Daily ? "daily" : "clip";
}

/**
 * Resolves G3 voice-merge request parameters. Only emits `mode: "merge_notes"` and
 * `userNotesMarkdown` when a non-empty note skeleton coexists (or `mode: "merge_notes"` is
 * explicitly requested), leaving voice-only captures on the existing default path.
 */
export function resolveVoiceTranscribePayloadOptions(options: {
  readonly mode?: AudioTranscribeMode | undefined;
  readonly userNotesMarkdown?: string | undefined;
}): ResolvedVoiceTranscribeOptions {
  if (options.mode === AUDIO_TRANSCRIBE_MODES.byKey.RawOnly) {
    return {};
  }
  const cleanNotes = options.userNotesMarkdown?.trim() ?? "";
  if (cleanNotes.length > 0) {
    return {
      mode: AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes,
      userNotesMarkdown: cleanNotes,
    };
  }
  if (options.mode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes) {
    return { mode: AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes };
  }
  return {};
}

function warnUnavailable(ctx: { readonly showToast: ShowToastFn; readonly t: TranslateFn }): void {
  ctx.showToast({ message: ctx.t("mobile.capture.mediaUnavailable"), tone: "warning" });
}

function warnOffline(ctx: { readonly showToast: ShowToastFn; readonly t: TranslateFn }): void {
  ctx.showToast({ message: ctx.t("mobile.offline.bannerOffline"), tone: "warning" });
}

export async function pickAndUploadPhoto(ctx: {
  readonly adapter: CapturePhotoAdapter;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly uploadFileUri?: MultipartUriUploader | undefined;
}): Promise<PhotoCaptureResult> {
  if (!ctx.isOnline || !ctx.client) {
    warnOffline(ctx);
    return { ok: false };
  }
  if (ctx.adapter.isAvailable === false) {
    warnUnavailable(ctx);
    return { ok: false };
  }

  let asset: NativeMediaAsset | null;
  try {
    asset = await ctx.adapter.pickPhoto();
  } catch (err) {
    console.warn("[capture-media] pickPhoto failed", err);
    ctx.showToast({ message: ctx.t("mobile.capture.mediaPhotoFailed"), tone: "error" });
    return { ok: false };
  }
  if (!asset) return { ok: false, cancelled: true };

  try {
    const upload = await uploadAssetViaUriOrSdk<UploadAttachmentResponse>({
      client: ctx.client,
      asset,
      path: "/api/v1/attachments",
      parameters: {
        filename: asset.filename,
        mimeType: asset.mimeType,
      },
      uploadFileUri: ctx.uploadFileUri,
      sdkInMemoryFallback: () =>
        ctx.client!.attachments.upload({
          filename: asset.filename,
          mimeType: asset.mimeType,
          data: asset.data!,
        }),
    });
    const attachment: CaptureUploadedAttachment = {
      attachmentId: upload.attachment.id,
      filename: asset.filename,
      mimeType: asset.mimeType,
      downloadUrl: upload.downloadUrl,
    };
    return {
      ok: true,
      attachment,
      markdown: formatCaptureMediaMarkdown(
        attachment.filename,
        attachment.mimeType,
        attachment.downloadUrl,
        ctx.t("mobile.capture.mediaPhoto"),
      ),
    };
  } catch (err) {
    console.warn("[capture-media] photo upload failed", err);
    ctx.showToast({ message: ctx.t("mobile.capture.mediaPhotoFailed"), tone: "error" });
    return { ok: false };
  } finally {
    await Promise.resolve(asset.cleanup?.()).catch((cleanupErr) => {
      console.warn("[capture-media] photo temp cleanup failed", cleanupErr);
    });
  }
}

export async function pickAndImportFile(ctx: {
  readonly adapter: CaptureFileAdapter;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly spaceId: SpaceId | undefined;
  readonly tags: readonly string[];
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly uploadFileUri?: MultipartUriUploader | undefined;
}): Promise<FileImportCaptureResult> {
  if (!ctx.isOnline || !ctx.client) {
    warnOffline(ctx);
    return { ok: false };
  }
  if (ctx.adapter.isAvailable === false) {
    warnUnavailable(ctx);
    return { ok: false };
  }

  let asset: NativeMediaAsset | null;
  try {
    asset = await ctx.adapter.pickFile();
  } catch (err) {
    console.warn("[capture-media] pickFile failed", err);
    ctx.showToast({ message: ctx.t("mobile.capture.mediaFileFailed"), tone: "error" });
    return { ok: false };
  }
  if (!asset) return { ok: false, cancelled: true };

  const format = resolveCaptureImportFormat(asset.filename, asset.mimeType);
  try {
    const result = await uploadAssetViaUriOrSdk<ImportCommitResult>({
      client: ctx.client,
      asset,
      path: "/api/v1/import/commit",
      parameters: {
        format,
        filename: asset.filename,
        targetSpaceId: ctx.spaceId,
        defaultTags: ctx.tags.length > 0 ? JSON.stringify([...ctx.tags]) : undefined,
      },
      uploadFileUri: ctx.uploadFileUri,
      sdkInMemoryFallback: () =>
        ctx.client!.importHub.commit({
          format,
          file: mediaBytesToBlob(asset),
          filename: asset.filename,
          ...(ctx.spaceId ? { targetSpaceId: ctx.spaceId } : {}),
          ...(ctx.tags.length > 0 ? { defaultTags: [...ctx.tags] } : {}),
        }),
    });
    return { ok: true, result };
  } catch (err) {
    console.warn("[capture-media] file import failed", err);
    ctx.showToast({ message: ctx.t("mobile.capture.mediaFileFailed"), tone: "error" });
    return { ok: false };
  } finally {
    await Promise.resolve(asset.cleanup?.()).catch((cleanupErr) => {
      console.warn("[capture-media] file temp cleanup failed", cleanupErr);
    });
  }
}

export async function startVoiceRecording(ctx: {
  readonly adapter: CaptureVoiceAdapter;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
}): Promise<NativeVoiceRecording | null> {
  if (ctx.adapter.isAvailable === false) {
    warnUnavailable(ctx);
    return null;
  }
  try {
    const session = await ctx.adapter.startRecording();
    if (!session) {
      warnUnavailable(ctx);
      return null;
    }
    return session;
  } catch (err) {
    console.warn("[capture-media] startRecording failed", err);
    if (err instanceof CaptureMicrophonePermissionDeniedError) {
      ctx.showToast({
        message: ctx.t("mobile.capture.microphonePermissionDenied"),
        tone: "warning",
      });
      return null;
    }
    ctx.showToast({ message: ctx.t("mobile.capture.mediaUnavailable"), tone: "warning" });
    return null;
  }
}

type VoiceAssetCleanupChecker = (asset: NativeMediaAsset) => boolean;

let registeredVoiceCleanupChecker: VoiceAssetCleanupChecker | null = null;

/**
 * Registers the offline-queue reference-count checker so direct `transcribeVoiceCapture` callers
 * never delete a local recording still shared by another queued slot (avoids circular imports).
 */
export function registerVoiceAssetCleanupChecker(
  checker: VoiceAssetCleanupChecker | null,
): void {
  registeredVoiceCleanupChecker = checker;
}

async function runVoiceAssetCleanupSafely(
  ctx: {
    readonly asset: NativeMediaAsset;
    readonly cleanupAsset?: ((asset: NativeMediaAsset) => Promise<boolean | void> | boolean | void) | undefined;
  },
  label: string,
): Promise<void> {
  if (ctx.cleanupAsset) {
    await Promise.resolve(ctx.cleanupAsset(ctx.asset)).catch((cleanupErr) => {
      console.warn(`[capture-media] ${label}`, cleanupErr);
    });
    return;
  }
  if (registeredVoiceCleanupChecker && !registeredVoiceCleanupChecker(ctx.asset)) {
    return;
  }
  await Promise.resolve(ctx.asset.cleanup?.()).catch((cleanupErr) => {
    console.warn(`[capture-media] ${label}`, cleanupErr);
  });
}

export async function transcribeVoiceCapture(ctx: {
  readonly asset: NativeMediaAsset;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly target: MobileCaptureTarget;
  readonly captureMorphMode?: CaptureMorphMode | undefined;
  readonly mode?: AudioTranscribeMode | undefined;
  readonly userNotesMarkdown?: string | undefined;
  readonly spaceId: SpaceId | undefined;
  readonly title: string | undefined;
  readonly tags: readonly string[];
  readonly captureSource?: CaptureSource | undefined;
  readonly captureClient?: string | undefined;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly uploadFileUri?: MultipartUriUploader | undefined;
  readonly cleanupAsset?: ((asset: NativeMediaAsset) => Promise<boolean | void> | boolean | void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly isStale?: (() => boolean) | undefined;
}): Promise<VoiceCaptureResult> {
  const mergeOpts = resolveVoiceTranscribePayloadOptions({
    mode: ctx.mode,
    userNotesMarkdown: ctx.userNotesMarkdown,
  });
  const isMergeNotes = mergeOpts.mode === AUDIO_TRANSCRIBE_MODES.byKey.MergeNotes;
  const captureSource: CaptureSource =
    ctx.captureSource && isCaptureSource(ctx.captureSource) ? ctx.captureSource : "mobile_voice";
  const captureClientRaw = ctx.captureClient?.trim();
  const captureClient =
    captureClientRaw && isValidCaptureClient(captureClientRaw)
      ? captureClientRaw
      : resolveMobileCaptureClient();

  const client = ctx.client;
  if (!ctx.isOnline || !client) {
    if (ctx.asset.persistedUri) {
      ctx.showToast({
        message: isMergeNotes
          ? ctx.t("mobile.capture.voiceOfflineQueuedMerge")
          : ctx.t("mobile.capture.voiceOfflineQueued"),
        tone: "warning",
      });
    } else {
      warnOffline(ctx);
    }
    return {
      ok: false,
      persistedAsset: ctx.asset,
      ...(mergeOpts.mode ? { mode: mergeOpts.mode } : {}),
    };
  }

  if (ctx.signal?.aborted || ctx.isStale?.()) {
    return {
      ok: false,
      ...(mergeOpts.mode ? { mode: mergeOpts.mode } : {}),
    };
  }
  const resolvedTarget = resolveVoiceTranscribeTarget(
    ctx.target,
    ctx.captureMorphMode,
    isMergeNotes,
  );
  try {
    const result = await uploadAssetViaUriOrSdk<AudioTranscribeResult>({
      client,
      asset: ctx.asset,
      path: "/api/v1/ingest/audio",
      parameters: {
        filename: ctx.asset.filename,
        target: resolvedTarget,
        mode: mergeOpts.mode,
        userNotesMarkdown: mergeOpts.userNotesMarkdown,
        spaceId: ctx.spaceId,
        title: ctx.title,
        tags: ctx.tags.length > 0 ? JSON.stringify([...ctx.tags]) : undefined,
        captureSource,
        captureClient,
      },
      uploadFileUri: ctx.uploadFileUri,
      signal: ctx.signal,
      sdkInMemoryFallback: () =>
        client.ingestAudio.transcribe(
          {
            file: mediaBytesToBlob(ctx.asset),
            filename: ctx.asset.filename,
            target: resolvedTarget,
            captureSource,
            captureClient,
            ...(mergeOpts.mode ? { mode: mergeOpts.mode } : {}),
            ...(mergeOpts.userNotesMarkdown !== undefined
              ? { userNotesMarkdown: mergeOpts.userNotesMarkdown }
              : {}),
            ...(ctx.spaceId ? { spaceId: ctx.spaceId } : {}),
            ...(ctx.title ? { title: ctx.title } : {}),
            ...(ctx.tags.length > 0 ? { tags: [...ctx.tags] } : {}),
          },
          ctx.signal ? { signal: ctx.signal } : undefined,
        ),
    });
    if (ctx.signal?.aborted || ctx.isStale?.()) {
      return {
        ok: false,
        ...(mergeOpts.mode ? { mode: mergeOpts.mode } : {}),
      };
    }
    await runVoiceAssetCleanupSafely(ctx, "voice cleanup failed after upload");
    return {
      ok: true,
      result,
      ...(mergeOpts.mode ? { mode: mergeOpts.mode } : {}),
    };
  } catch (error) {
    if (ctx.signal?.aborted || ctx.isStale?.()) {
      return {
        ok: false,
        ...(mergeOpts.mode ? { mode: mergeOpts.mode } : {}),
      };
    }
    if (error instanceof CaptureMediaTooLargeError) {
      await runVoiceAssetCleanupSafely(ctx, "oversized voice cleanup failed");
      ctx.showToast({ message: ctx.t("mobile.capture.voiceTooLarge"), tone: "error" });
      return { ok: false };
    }
    // Keep persisted offline voice recording intact on disk so the user can retry.
    ctx.showToast({
      message: ctx.t("mobile.capture.voiceFailed"),
      tone: "error",
      ...(ctx.onRetry
        ? {
            actionLabel: ctx.t("mobile.capture.voiceRetryTranscribe"),
            onAction: ctx.onRetry,
          }
        : {}),
    });
    return {
      ok: false,
      persistedAsset: ctx.asset,
      ...(mergeOpts.mode ? { mode: mergeOpts.mode } : {}),
    };
  }
}

export async function bindCaptureAttachments(ctx: {
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly target: CaptureAttachmentBindTarget;
  readonly attachments: readonly CaptureUploadedAttachment[];
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly syncEngine?: {
    enqueueMutationWithProjection(input: {
      readonly op: SyncMutationOp;
      readonly projection?: AtomicReplicaProjection | undefined;
    }): Promise<unknown>;
  } | null | undefined;
  readonly replicaStore?: LocalReplicaStore | null | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly workspaceId?: WorkspaceId | undefined;
}): Promise<BindCaptureAttachmentsResult> {
  if (ctx.attachments.length === 0) {
    return { boundCount: 0, failureCount: 0 };
  }
  if (ctx.syncEngine) {
    const nowIso = new Date().toISOString();
    const spaceId = ctx.spaceId ?? asSpaceId("spc_inbox");
    const workspaceId = ctx.workspaceId ?? asWorkspaceId("ws_default");
    const scopeRootType =
      ctx.target.entityType === CORE_ENTITY_TYPES.byKey.Document || ctx.target.entityType === CORE_ENTITY_TYPES.byKey.Task
        ? ctx.target.entityType
        : null;
    let boundCount = 0;
    let failureCount = 0;
    for (const attachment of ctx.attachments) {
      const bindingId = createClientDeterministicId(ID_PREFIXES.entityAttachment);
      const blobRecord: ObjectBlobRecord = {
        id: bindingId,
        workspaceId,
        spaceId,
        objectType: ctx.target.entityType,
        objectId: asObjectId(ctx.target.entityId),
        blobId: attachment.attachmentId,
        role: OBJECT_BLOB_ROLES.byKey.Inline,
        source: OBJECT_BLOB_SOURCES.byKey.Explicit,
        sourceRefId: "",
        createdAt: nowIso,
        deletedAt: null,
      };
      try {
        await ctx.syncEngine.enqueueMutationWithProjection({
          op: {
            op: "relation.mutate",
            relation: "object_blob",
            action: "bind",
            entityId: bindingId,
            blobId: attachment.attachmentId,
            targetType: ctx.target.entityType,
            targetId: ctx.target.entityId,
            role: OBJECT_BLOB_ROLES.byKey.Inline,
            source: OBJECT_BLOB_SOURCES.byKey.Explicit,
            sourceRefId: "",
          },
          ...(ctx.replicaStore
            ? {
                projection: {
                  puts: [
                    {
                      key: `object_blob:${bindingId}`,
                      entityType: "object_blob" as const,
                      entityId: bindingId,
                      spaceId,
                      scopeRootType,
                      scopeRootId: scopeRootType ? blobRecord.objectId : null,
                      syncSeq: 0,
                      version: null,
                      updatedAt: nowIso,
                      data: blobRecord,
                    },
                  ],
                },
              }
            : {}),
        });
        boundCount += 1;
      } catch (err) {
        failureCount += 1;
        console.warn("[mobile-capture] failed to enqueue attachment binding", err);
      }
    }
    if (failureCount > 0) {
      ctx.showToast({ message: ctx.t("mobile.capture.mediaFileFailed"), tone: "error" });
    }
    return { boundCount, failureCount };
  }
  if (!ctx.client || !ctx.isOnline) {
    return { boundCount: 0, failureCount: 0 };
  }
  const results = await Promise.allSettled(
    ctx.attachments.map((attachment) =>
      ctx.client!.attachments.bindEntity(attachment.attachmentId, {
        entityType: ctx.target.entityType,
        entityId: ctx.target.entityId,
        role: OBJECT_BLOB_ROLES.byKey.Inline,
      }),
    ),
  );
  let boundCount = 0;
  let failureCount = 0;
  for (const result of results) {
    if (result.status === "fulfilled") {
      boundCount += 1;
    } else {
      failureCount += 1;
      console.warn("[mobile-capture] failed to bind attachment", result.reason);
    }
  }
  if (failureCount > 0) {
    ctx.showToast({ message: ctx.t("mobile.capture.mediaFileFailed"), tone: "error" });
  }
  return { boundCount, failureCount };
}
