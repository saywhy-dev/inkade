import type {
  AttachmentId,
  AudioTranscribeResult,
  ImportCommitResult,
  ImportFormat,
  SpaceId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import type { InkadeClient } from "@inkade/sdk";
import { useAppStore } from "../store/app-store.ts";
import type {
  CaptureFileAdapter,
  CapturePhotoAdapter,
  CaptureVoiceAdapter,
  NativeMediaAsset,
  NativeVoiceRecording,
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
}

export interface CaptureAttachmentBindTarget {
  readonly entityType: "document" | "task";
  readonly entityId: string;
}

export interface BindCaptureAttachmentsResult {
  readonly boundCount: number;
  readonly failureCount: number;
}

function mediaBytesToBlob(asset: NativeMediaAsset): Blob {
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
  if (lowerName.endsWith(".docx") || lowerMime.includes("wordprocessingml")) return "docx";
  if (lowerName.endsWith(".html") || lowerName.endsWith(".htm") || lowerMime === "text/html") {
    return "html";
  }
  if (lowerName.endsWith(".zip") || lowerName.endsWith(".notion") || lowerMime === "application/zip") {
    return "notion";
  }
  if (
    lowerMime.startsWith("text/") ||
    lowerName.endsWith(".md") ||
    lowerName.endsWith(".markdown") ||
    lowerName.endsWith(".txt")
  ) {
    return "obsidian";
  }
  return "html";
}

export function resolveVoiceTranscribeTarget(target: "daily" | "inbox" | "clip"): "daily" | "clip" {
  return target === "daily" ? "daily" : "clip";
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
  } catch {
    ctx.showToast({ message: ctx.t("mobile.capture.mediaPhotoFailed"), tone: "error" });
    return { ok: false };
  }
  if (!asset) return { ok: false, cancelled: true };

  try {
    const upload = await ctx.client.attachments.upload({
      filename: asset.filename,
      mimeType: asset.mimeType,
      data: asset.data,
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
  } catch {
    ctx.showToast({ message: ctx.t("mobile.capture.mediaPhotoFailed"), tone: "error" });
    return { ok: false };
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
  } catch {
    ctx.showToast({ message: ctx.t("mobile.capture.mediaFileFailed"), tone: "error" });
    return { ok: false };
  }
  if (!asset) return { ok: false, cancelled: true };

  try {
    const result = await ctx.client.importHub.commit({
      format: resolveCaptureImportFormat(asset.filename, asset.mimeType),
      file: mediaBytesToBlob(asset),
      filename: asset.filename,
      ...(ctx.spaceId ? { targetSpaceId: ctx.spaceId } : {}),
      ...(ctx.tags.length > 0 ? { defaultTags: [...ctx.tags] } : {}),
    });
    return { ok: true, result };
  } catch {
    ctx.showToast({ message: ctx.t("mobile.capture.mediaFileFailed"), tone: "error" });
    return { ok: false };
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
  } catch {
    ctx.showToast({ message: ctx.t("mobile.capture.mediaUnavailable"), tone: "warning" });
    return null;
  }
}

export async function transcribeVoiceCapture(ctx: {
  readonly asset: NativeMediaAsset;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly target: "daily" | "inbox" | "clip";
  readonly spaceId: SpaceId | undefined;
  readonly title: string | undefined;
  readonly tags: readonly string[];
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
}): Promise<VoiceCaptureResult> {
  if (!ctx.isOnline || !ctx.client) {
    warnOffline(ctx);
    return { ok: false };
  }
  try {
    const result = await ctx.client.ingestAudio.transcribe({
      file: mediaBytesToBlob(ctx.asset),
      filename: ctx.asset.filename,
      target: resolveVoiceTranscribeTarget(ctx.target),
      ...(ctx.spaceId ? { spaceId: ctx.spaceId } : {}),
      ...(ctx.title ? { title: ctx.title } : {}),
      ...(ctx.tags.length > 0 ? { tags: [...ctx.tags] } : {}),
    });
    return { ok: true, result };
  } catch {
    ctx.showToast({ message: ctx.t("mobile.capture.voiceFailed"), tone: "error" });
    return { ok: false };
  }
}

export async function bindCaptureAttachments(ctx: {
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly target: CaptureAttachmentBindTarget;
  readonly attachments: readonly CaptureUploadedAttachment[];
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
}): Promise<BindCaptureAttachmentsResult> {
  if (!ctx.client || !ctx.isOnline || ctx.attachments.length === 0) {
    return { boundCount: 0, failureCount: 0 };
  }
  const results = await Promise.allSettled(
    ctx.attachments.map((attachment) =>
      ctx.client!.attachments.bindEntity(attachment.attachmentId, {
        entityType: ctx.target.entityType,
        entityId: ctx.target.entityId,
        role: "inline",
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
