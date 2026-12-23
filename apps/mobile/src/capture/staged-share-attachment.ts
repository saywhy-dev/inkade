import type { WorkspaceDataAdapter } from "@inkade/client-runtime";
import {
  asAttachmentId,
  createClientDeterministicId,
  ID_PREFIXES,
  ignoreExpectedError,
  isPlainRecord,
  type AttachmentId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, type InkadeClient } from "@inkade/sdk";
import {
  decodeBase64ToUint8Array,
  readStagedShareAttachmentBase64Native,
  type InkadeOfflineShellNativeModule,
} from "../../modules/inkade-offline-shell/index.ts";
import type { LocalVaultSession } from "../api/local-vault-session.ts";
import type { StagedShareAttachment } from "../lib/staged-share-intent.ts";
import type { useAppStore } from "../store/app-store.ts";
import {
  formatCaptureMediaMarkdown,
  type CaptureUploadedAttachment,
  type MultipartUriUploader,
} from "./capture-media-executors.ts";
import { putLocalVaultCaptureAttachment } from "./local-vault-capture.ts";
import { MAX_CAPTURE_MEDIA_BYTES } from "./native-media-adapter.ts";

type TranslateFn = ReturnType<typeof useInkadeTranslation>["t"];
type ShowToastFn = ReturnType<typeof useAppStore.getState>["showToast"];

export interface StageShareAttachmentOutcome {
  readonly ok: boolean;
  readonly attachment?: CaptureUploadedAttachment | undefined;
  readonly markdown?: string | undefined;
}

function buildFallbackFilename(attachment: StagedShareAttachment): string {
  const fromName = attachment.name?.trim();
  if (fromName) return fromName;
  if (!attachment.uri.startsWith("content://") && attachment.uri.trim().length > 0) {
    return attachment.uri.trim();
  }
  const mimeLower = attachment.mimeType.toLowerCase();
  if (mimeLower === "application/pdf") return "shared-file.pdf";
  if (mimeLower.startsWith("image/")) {
    const subtypePart = mimeLower.slice("image/".length).split(";")[0];
    const rawExt = subtypePart ? subtypePart.replace(/[^a-z0-9]/g, "") : "";
    const ext = rawExt.length > 0 ? rawExt : "jpg";
    return `shared-image.${ext}`;
  }
  return "shared-attachment";
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function readStagedAttachmentBytes(
  shareHandle: string,
  attachment: StagedShareAttachment,
  nativeModuleOverride?: InkadeOfflineShellNativeModule | null,
): Promise<Uint8Array> {
  if (!attachment.uri.startsWith("content://")) {
    const encoded = await readStagedShareAttachmentBase64Native(
      shareHandle,
      attachment.uri,
      nativeModuleOverride,
    );
    if (!encoded) {
      throw new Error("Staged share attachment could not be read from app group");
    }
    const bytes = decodeBase64ToUint8Array(encoded);
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_CAPTURE_MEDIA_BYTES) {
      throw new Error("Staged share attachment byte size is invalid");
    }
    return bytes;
  }
  const fs = await import("expo-file-system");
  const file = new fs.File(attachment.uri);
  const bytes = await file.bytes();
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_CAPTURE_MEDIA_BYTES) {
    throw new Error("Shared content URI byte size is invalid");
  }
  return bytes;
}

function parseUploadError(status: number, body: string): InkadeApiError {
  if (body.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(body);
      if (isPlainRecord(parsed) && isPlainRecord(parsed.error)) {
        const code = typeof parsed.error.code === "string" ? parsed.error.code : "HTTP_ERROR";
        const message =
          typeof parsed.error.message === "string"
            ? parsed.error.message
            : `Upload failed with status ${status}`;
        return new InkadeApiError(status, code, message);
      }
    } catch (err) {
      ignoreExpectedError(err, "parse_invalid");
    }
  }
  return new InkadeApiError(status, "HTTP_ERROR", `Upload failed with status ${status}`);
}

async function uploadContentUriAttachment(params: {
  readonly client: InkadeClient;
  readonly uri: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly uploadFileUri?: MultipartUriUploader | undefined;
}): Promise<{ readonly attachmentId: AttachmentId; readonly downloadUrl: string }> {
  const conn = params.client.getConnectionConfig();
  const headers: Record<string, string> = {};
  if (conn.token) headers.authorization = `Bearer ${conn.token}`;
  if (conn.workspaceId) headers["X-Inkade-Workspace"] = conn.workspaceId;
  const uploadUrl = `${conn.baseUrl}/api/v1/attachments`;
  const request = {
    uri: params.uri,
    url: uploadUrl,
    filename: params.filename,
    mimeType: params.mimeType,
    headers,
    parameters: { filename: params.filename, mimeType: params.mimeType },
  };
  let res: { readonly status: number; readonly body: string };
  if (params.uploadFileUri) {
    res = await params.uploadFileUri(request);
  } else {
    const fs = await import("expo-file-system");
    const task = new fs.UploadTask(new fs.File(request.uri), request.url, {
      httpMethod: "POST",
      uploadType: fs.UploadType.MULTIPART,
      fieldName: "file",
      mimeType: request.mimeType,
      headers: { ...request.headers },
      parameters: { ...request.parameters },
    });
    try {
      const uploaded = await task.uploadAsync();
      res = { status: uploaded.status, body: uploaded.body };
    } finally {
      task.release();
    }
  }
  if (res.status < 200 || res.status >= 300) {
    throw parseUploadError(res.status, res.body);
  }
  const parsed: unknown = JSON.parse(res.body);
  if (
    !isPlainRecord(parsed) ||
    !isPlainRecord(parsed.attachment) ||
    typeof parsed.attachment.id !== "string" ||
    typeof parsed.downloadUrl !== "string"
  ) {
    throw new InkadeApiError(res.status, "INVALID_RESPONSE", "Malformed attachment upload response");
  }
  return {
    attachmentId: asAttachmentId(parsed.attachment.id),
    downloadUrl: parsed.downloadUrl,
  };
}

/**
 * Materializes a staged external share attachment into either the standalone local vault sidecar
 * or the remote attachment endpoint (online), returning the bindable attachment
 * descriptor and Markdown snippet to include in the captured document.
 */
export async function prepareStagedShareAttachmentForSubmit(params: {
  readonly shareHandle: string;
  readonly attachment: StagedShareAttachment;
  readonly adapter: WorkspaceDataAdapter | null;
  readonly localVaultSession: LocalVaultSession | null;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly nativeModuleOverride?: InkadeOfflineShellNativeModule | null | undefined;
  readonly uploadFileUri?: MultipartUriUploader | undefined;
}): Promise<StageShareAttachmentOutcome> {
  const filename = buildFallbackFilename(params.attachment);
  const { mimeType } = params.attachment;
  const failToastKey = mimeType.toLowerCase().startsWith("image/")
    ? "mobile.capture.mediaPhotoFailed"
    : "mobile.capture.mediaFileFailed";

  if (params.adapter?.mode === "local_only") {
    if (!params.localVaultSession) {
      params.showToast({ message: params.t(failToastKey), tone: "error" });
      return { ok: false };
    }
    try {
      const bytes = await readStagedAttachmentBytes(
        params.shareHandle,
        params.attachment,
        params.nativeModuleOverride,
      );
      const attachmentId = createClientDeterministicId(ID_PREFIXES.attachment);
      await putLocalVaultCaptureAttachment({
        session: params.localVaultSession,
        attachmentId,
        filename,
        mimeType,
        bytes,
        documentId: null,
      });
      const downloadUrl = `local-att://${attachmentId}`;
      return {
        ok: true,
        attachment: { attachmentId, filename, mimeType, downloadUrl },
        markdown: formatCaptureMediaMarkdown(filename, mimeType, downloadUrl),
      };
    } catch (err) {
      console.warn("[capture-share] failed persisting staged attachment to local vault", err);
      params.showToast({ message: params.t(failToastKey), tone: "error" });
      return { ok: false };
    }
  }

  if (!params.isOnline || !params.client) {
    params.showToast({ message: params.t("mobile.offline.bannerOffline"), tone: "warning" });
    return { ok: false };
  }

  try {
    let upload: { readonly attachmentId: AttachmentId; readonly downloadUrl: string };
    if (params.attachment.uri.startsWith("content://")) {
      upload = await uploadContentUriAttachment({
        client: params.client,
        uri: params.attachment.uri,
        filename,
        mimeType,
        uploadFileUri: params.uploadFileUri,
      });
    } else {
      const bytes = await readStagedAttachmentBytes(
        params.shareHandle,
        params.attachment,
        params.nativeModuleOverride,
      );
      const uploadedRes = await params.client.attachments.upload({
        filename,
        mimeType,
        data: new Blob([toArrayBuffer(bytes)], { type: mimeType }),
      });
      upload = {
        attachmentId: uploadedRes.attachment.id,
        downloadUrl: uploadedRes.downloadUrl,
      };
    }
    const uploaded: CaptureUploadedAttachment = {
      attachmentId: upload.attachmentId,
      filename,
      mimeType,
      downloadUrl: upload.downloadUrl,
    };
    return {
      ok: true,
      attachment: uploaded,
      markdown: formatCaptureMediaMarkdown(filename, mimeType, upload.downloadUrl),
    };
  } catch (err) {
    console.warn("[capture-share] failed uploading staged share attachment", err);
    params.showToast({ message: params.t(failToastKey), tone: "error" });
    return { ok: false };
  }
}

export async function applyStagedShareAttachmentToForm(params: {
  readonly activeShareHandle: string | undefined;
  readonly stagedShareAttachment: StagedShareAttachment | null;
  readonly form: { readonly content: string };
  readonly pendingAttachments: readonly CaptureUploadedAttachment[];
  readonly adapter: WorkspaceDataAdapter | null;
  readonly localVaultSession: LocalVaultSession | null;
  readonly client: InkadeClient | null;
  readonly isOnline: boolean;
  readonly showToast: ShowToastFn;
  readonly t: TranslateFn;
  readonly onAttachmentsUpdated: (next: readonly CaptureUploadedAttachment[]) => void;
  readonly onContentUpdated: (nextContent: string) => void;
  readonly onClearStagedAttachment: () => void;
}): Promise<{
  readonly ok: boolean;
  readonly content: string;
  readonly attachments: readonly CaptureUploadedAttachment[];
}> {
  if (!params.activeShareHandle || !params.stagedShareAttachment) {
    return { ok: true, content: params.form.content.trim(), attachments: params.pendingAttachments };
  }
  const staged = await prepareStagedShareAttachmentForSubmit({
    shareHandle: params.activeShareHandle,
    attachment: params.stagedShareAttachment,
    adapter: params.adapter,
    localVaultSession: params.localVaultSession,
    client: params.client,
    isOnline: params.isOnline,
    showToast: params.showToast,
    t: params.t,
  });
  if (!staged.ok || !staged.attachment || !staged.markdown) {
    return { ok: false, content: params.form.content.trim(), attachments: params.pendingAttachments };
  }
  const nextAttachments = [...params.pendingAttachments, staged.attachment];
  const existingContent = params.form.content.trim();
  const nextContent = existingContent ? `${existingContent}\n\n${staged.markdown}` : staged.markdown;
  params.onAttachmentsUpdated(nextAttachments);
  params.onContentUpdated(nextContent);
  params.onClearStagedAttachment();
  return { ok: true, content: nextContent, attachments: nextAttachments };
}
