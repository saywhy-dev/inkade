import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { asAttachmentId, asAuditBatchId, asSpaceId } from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import { InkadeClient, type FetchLike } from "@inkade/sdk";
import { useAppStore } from "../store/app-store.ts";
import {
  bindCaptureAttachments,
  formatCaptureMediaMarkdown,
  pickAndImportFile,
  pickAndUploadPhoto,
  resolveCaptureImportFormat,
  resolveVoiceTranscribeTarget,
  startVoiceRecording,
  transcribeVoiceCapture,
  type CaptureUploadedAttachment,
  type FileImportCaptureResult,
  type PhotoCaptureResult,
  type VoiceCaptureResult,
} from "./capture-media-executors.ts";
import {
  resetCaptureMediaAdapterCache,
  resolveCaptureMediaAdapter,
  type CaptureFileAdapter,
  type CapturePhotoAdapter,
  type CaptureVoiceAdapter,
  type NativeMediaAsset,
  type NativeVoiceRecording,
} from "./native-media-adapter.ts";

type ShowToastInput = Parameters<ReturnType<typeof useAppStore.getState>["showToast"]>[0];

interface RecordedToast {
  readonly message: string;
  readonly tone: string;
}

interface RecordedRequest {
  readonly path: string;
  readonly method: string;
  readonly body: string | null;
}

const PHOTO_ASSET: NativeMediaAsset = {
  filename: "capture-photo.png",
  mimeType: "image/png",
  data: new Uint8Array([1, 2, 3, 4]),
};

const FILE_ASSET: NativeMediaAsset = {
  filename: "vault.md",
  mimeType: "text/markdown",
  data: new Uint8Array([35, 32, 86, 97, 117, 108, 116]),
};

const VOICE_ASSET: NativeMediaAsset = {
  filename: "voice-memo.m4a",
  mimeType: "audio/mp4",
  data: new Uint8Array([5, 6, 7]),
};

function createToastSpy(): {
  readonly showToast: (input: ShowToastInput) => string;
  readonly toasts: readonly RecordedToast[];
} {
  const toasts: RecordedToast[] = [];
  return {
    showToast: (input) => {
      toasts.push({ message: input.message, tone: input.tone });
      return `toast_${toasts.length}`;
    },
    toasts,
  };
}

function createClientWithRoutes(): {
  readonly client: InkadeClient;
  readonly requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const client = new InkadeClient({
    baseUrl: "https://mock.inkade.test",
    token: "tok_media_test",
    preferJsonAttachmentUpload: true,
    fetch: ((input, init) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl);
      const method = (init?.method ?? "GET").toUpperCase();
      requests.push({
        path: url.pathname,
        method,
        body: typeof init?.body === "string" ? init.body : null,
      });
      if (url.pathname === "/api/v1/attachments" && method === "POST") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              attachment: {
                id: "att_capture_1",
                workspaceId: "ws_1",
                mimeType: "image/png",
                byteSize: 4,
                sha256: "sha",
                storageKey: "attachments/capture-photo.png",
                filename: "capture-photo.png",
                createdAt: "2026-12-08T09:00:00.000Z",
              },
              downloadUrl: "/api/v1/attachments/att_capture_1/download",
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.pathname === "/api/v1/attachments/att_capture_1/bind" && method === "POST") {
        return Promise.resolve(
          new Response(JSON.stringify({ binding: { id: "eab_1" } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      if (url.pathname === "/api/v1/import/commit" && method === "POST") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              batchId: "bat_import_1",
              format: "obsidian",
              createdDocumentIds: ["doc_import_1"],
              updatedDocumentIds: [],
              skippedCount: 0,
              createdSpaceIds: [],
              attachmentIds: [],
              schemaUpdatedSpaceIds: [],
              wikilinksReboundCount: 0,
              warnings: [],
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      if (url.pathname === "/api/v1/ingest/audio" && method === "POST") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              text: "Transcribed voice memo",
              language: "en",
              durationSec: 4,
              attachmentId: "att_voice_1",
              assetId: "ast_voice_1",
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response("{}", { status: 404 }));
    }) satisfies FetchLike,
  });
  return { client, requests };
}

function photoAdapter(asset: NativeMediaAsset | null = PHOTO_ASSET): CapturePhotoAdapter {
  return { isAvailable: true, pickPhoto: () => Promise.resolve(asset) };
}

function fileAdapter(asset: NativeMediaAsset | null = FILE_ASSET): CaptureFileAdapter {
  return { isAvailable: true, pickFile: () => Promise.resolve(asset) };
}

function voiceAdapter(
  session: NativeVoiceRecording | null,
): CaptureVoiceAdapter {
  return { isAvailable: true, startRecording: () => Promise.resolve(session) };
}

describe("native capture media adapters degrade deterministically", () => {
  test("headless Bun resolves an unavailable adapter without throwing", async () => {
    resetCaptureMediaAdapterCache();
    const adapter = resolveCaptureMediaAdapter();
    expect(adapter.photo.isAvailable).toBe(false);
    expect(adapter.file.isAvailable).toBe(false);
    expect(adapter.voice.isAvailable).toBe(false);
    expect(await adapter.photo.pickPhoto()).toBeNull();
    expect(await adapter.file.pickFile()).toBeNull();
    expect(await adapter.voice.startRecording()).toBeNull();
  });

  test("resolves default native media adapter from InkadeMediaModule and aligns Swift/Kotlin Expo module contracts", async () => {
    let cancelled = 0;
    const adapter = resolveCaptureMediaAdapter(undefined, {
      nativeModule: {
        isPhotoPickerSupported: true,
        isFilePickerSupported: true,
        isVoiceRecorderSupported: true,
        pickPhotoAsync: () =>
          Promise.resolve({ filename: "shot.png", mimeType: "image/png", dataBase64: "AQIDBA==" }),
        pickFileAsync: () =>
          Promise.resolve({ filename: "doc.md", mimeType: "text/markdown", dataBase64: "IyBIaQ==" }),
        startVoiceRecordingAsync: () => Promise.resolve(true),
        stopVoiceRecordingAsync: () =>
          Promise.resolve({ filename: "memo.m4a", mimeType: "audio/mp4", dataBase64: "BQYH" }),
        cancelVoiceRecordingAsync: () => {
          cancelled += 1;
          return Promise.resolve();
        },
      },
    });
    expect(adapter.photo.isAvailable).toBe(true);
    expect(adapter.file.isAvailable).toBe(true);
    expect(adapter.voice.isAvailable).toBe(true);

    const photo = await adapter.photo.pickPhoto();
    expect(photo?.filename).toBe("shot.png");
    expect(photo?.data instanceof Uint8Array).toBe(true);
    expect(Array.from(photo?.data as Uint8Array)).toEqual([1, 2, 3, 4]);

    const file = await adapter.file.pickFile();
    expect(file?.filename).toBe("doc.md");
    expect(file?.data instanceof Uint8Array).toBe(true);
    expect(Array.from(file?.data as Uint8Array)).toEqual([35, 32, 72, 105]);

    const rec = await adapter.voice.startRecording();
    expect(rec).not.toBeNull();
    const voice = await rec?.stop();
    expect(voice?.mimeType).toBe("audio/mp4");
    expect(voice?.data instanceof Uint8Array).toBe(true);
    expect(Array.from(voice?.data as Uint8Array)).toEqual([5, 6, 7]);
    await rec?.cancel();
    expect(cancelled).toBe(1);

    const mediaRoot = join(import.meta.dir, "../../modules/inkade-media");
    const cfg = JSON.parse(await Bun.file(join(mediaRoot, "expo-module.config.json")).text()) as {
      readonly apple: { readonly modules: readonly string[] };
      readonly android: { readonly modules: readonly string[] };
    };
    expect(cfg.apple.modules).toEqual(["InkadeMediaModule"]);
    expect(cfg.android.modules).toEqual(["app.inkade.mobile.media.InkadeMediaModule"]);
    const swiftSrc = await Bun.file(join(mediaRoot, "ios/InkadeMediaModule.swift")).text();
    const kotlinSrc = await Bun.file(
      join(mediaRoot, "android/src/main/java/app/inkade/mobile/media/InkadeMediaModule.kt"),
    ).text();
    expect(swiftSrc).toContain('Name("InkadeMediaModule")');
    expect(kotlinSrc).toContain('Name("InkadeMediaModule")');
    expect(kotlinSrc).toContain("PermissionsStatus.GRANTED");
  });

  test("unavailable photo/file/voice actions show localized feedback without SDK calls", async () => {
    const toasts = createToastSpy();
    const { client, requests } = createClientWithRoutes();
    const adapter = resolveCaptureMediaAdapter();

    const photo = await pickAndUploadPhoto({
      adapter: adapter.photo,
      client,
      isOnline: true,
      showToast: toasts.showToast,
      t: inkadeT,
    });
    const file = await pickAndImportFile({
      adapter: adapter.file,
      client,
      isOnline: true,
      spaceId: asSpaceId("spc_inbox"),
      tags: [],
      showToast: toasts.showToast,
      t: inkadeT,
    });
    const voice = await startVoiceRecording({
      adapter: adapter.voice,
      showToast: toasts.showToast,
      t: inkadeT,
    });

    expect(photo).toEqual({ ok: false });
    expect(file).toEqual({ ok: false });
    expect(voice).toBeNull();
    expect(requests).toHaveLength(0);
    expect(toasts.toasts).toHaveLength(3);
    for (const toast of toasts.toasts) {
      expect(toast).toEqual({
        message: inkadeT("mobile.capture.mediaUnavailable"),
        tone: "warning",
      });
    }
  });

  test("offline media actions warn before touching adapters or SDK resources", async () => {
    const toasts = createToastSpy();
    const { client, requests } = createClientWithRoutes();
    let photoPicked = 0;
    let filePicked = 0;

    const photo = await pickAndUploadPhoto({
      adapter: {
        isAvailable: true,
        pickPhoto: () => {
          photoPicked += 1;
          return Promise.resolve(PHOTO_ASSET);
        },
      },
      client,
      isOnline: false,
      showToast: toasts.showToast,
      t: inkadeT,
    });
    const file = await pickAndImportFile({
      adapter: {
        isAvailable: true,
        pickFile: () => {
          filePicked += 1;
          return Promise.resolve(FILE_ASSET);
        },
      },
      client,
      isOnline: false,
      spaceId: undefined,
      tags: [],
      showToast: toasts.showToast,
      t: inkadeT,
    });

    expect(photo).toEqual({ ok: false });
    expect(file).toEqual({ ok: false });
    expect(photoPicked).toBe(0);
    expect(filePicked).toBe(0);
    expect(requests).toHaveLength(0);
    expect(toasts.toasts.map((toast) => toast.message)).toEqual([
      inkadeT("mobile.offline.bannerOffline"),
      inkadeT("mobile.offline.bannerOffline"),
    ]);
  });
});

describe("photo and file media adapters call exact @inkade/sdk resources", () => {
  test("photo upload calls client.attachments.upload and returns image Markdown", async () => {
    const toasts = createToastSpy();
    const { client, requests } = createClientWithRoutes();

    const result: PhotoCaptureResult = await pickAndUploadPhoto({
      adapter: photoAdapter(),
      client,
      isOnline: true,
      showToast: toasts.showToast,
      t: inkadeT,
    });

    expect(result.ok).toBe(true);
    expect(result.attachment).toEqual({
      attachmentId: asAttachmentId("att_capture_1"),
      filename: "capture-photo.png",
      mimeType: "image/png",
      downloadUrl: "/api/v1/attachments/att_capture_1/download",
    });
    expect(result.markdown).toBe(
      "![capture-photo.png](/api/v1/attachments/att_capture_1/download)",
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe("/api/v1/attachments");
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.body).toContain("capture-photo.png");
  });

  test("pending photo attachments bind through client.attachments.bindEntity after document/task creation", async () => {
    const toasts = createToastSpy();
    const { client, requests } = createClientWithRoutes();
    const uploaded = await pickAndUploadPhoto({
      adapter: photoAdapter(),
      client,
      isOnline: true,
      showToast: toasts.showToast,
      t: inkadeT,
    });
    if (!uploaded.attachment) throw new Error("expected uploaded attachment");

    const attachments: readonly CaptureUploadedAttachment[] = [uploaded.attachment];
    const bound = await bindCaptureAttachments({
      client,
      isOnline: true,
      target: { entityType: "document", entityId: "doc_capture_1" },
      attachments,
      showToast: toasts.showToast,
      t: inkadeT,
    });

    expect(bound).toEqual({ boundCount: 1, failureCount: 0 });
    expect(requests.map((request) => request.path)).toEqual([
      "/api/v1/attachments",
      "/api/v1/attachments/att_capture_1/bind",
    ]);
    const bindRequest = requests[1];
    expect(bindRequest?.body).toContain('"entityType":"document"');
    expect(bindRequest?.body).toContain('"entityId":"doc_capture_1"');
    expect(bindRequest?.body).toContain('"role":"inline"');
  });

  test("file import calls client.importHub.commit with the resolved format and filename", async () => {
    const toasts = createToastSpy();
    const { client, requests } = createClientWithRoutes();

    const result: FileImportCaptureResult = await pickAndImportFile({
      adapter: fileAdapter(),
      client,
      isOnline: true,
      spaceId: asSpaceId("spc_inbox"),
      tags: ["import"],
      showToast: toasts.showToast,
      t: inkadeT,
    });

    expect(result.ok).toBe(true);
    expect(result.result?.batchId).toBe(asAuditBatchId("bat_import_1"));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe("/api/v1/import/commit");
    expect(requests[0]?.method).toBe("POST");
  });

  test("picker failures surface localized photo/file error toasts", async () => {
    const toasts = createToastSpy();
    const { client, requests } = createClientWithRoutes();

    const photo = await pickAndUploadPhoto({
      adapter: { isAvailable: true, pickPhoto: () => Promise.reject(new Error("picker failed")) },
      client,
      isOnline: true,
      showToast: toasts.showToast,
      t: inkadeT,
    });
    const file = await pickAndImportFile({
      adapter: { isAvailable: true, pickFile: () => Promise.reject(new Error("picker failed")) },
      client,
      isOnline: true,
      spaceId: undefined,
      tags: [],
      showToast: toasts.showToast,
      t: inkadeT,
    });

    expect(photo).toEqual({ ok: false });
    expect(file).toEqual({ ok: false });
    expect(requests).toHaveLength(0);
    expect(toasts.toasts.map((toast) => toast.message)).toEqual([
      inkadeT("mobile.capture.mediaPhotoFailed"),
      inkadeT("mobile.capture.mediaFileFailed"),
    ]);
  });
});

describe("voice media adapter calls client.ingestAudio.transcribe", () => {
  test("starting an unavailable recording session warns locally", async () => {
    const toasts = createToastSpy();
    const session = await startVoiceRecording({
      adapter: { isAvailable: false, startRecording: () => Promise.resolve(null) },
      showToast: toasts.showToast,
      t: inkadeT,
    });

    expect(session).toBeNull();
    expect(toasts.toasts[0]).toEqual({
      message: inkadeT("mobile.capture.mediaUnavailable"),
      tone: "warning",
    });
  });

  test("injected voice session transcribes through client.ingestAudio.transcribe", async () => {
    const toasts = createToastSpy();
    const { client, requests } = createClientWithRoutes();
    const session = await startVoiceRecording({
      adapter: voiceAdapter({
        stop: () => Promise.resolve(VOICE_ASSET),
        cancel: () => Promise.resolve(),
      }),
      showToast: toasts.showToast,
      t: inkadeT,
    });
    expect(session).not.toBeNull();

    const asset = await session?.stop();
    if (!asset) throw new Error("expected recorded asset");
    const result: VoiceCaptureResult = await transcribeVoiceCapture({
      asset,
      client,
      isOnline: true,
      target: "daily",
      spaceId: asSpaceId("spc_daily"),
      title: "Voice note",
      tags: ["voice"],
      showToast: toasts.showToast,
      t: inkadeT,
    });

    expect(result.ok).toBe(true);
    expect(result.result?.text).toBe("Transcribed voice memo");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe("/api/v1/ingest/audio");
    expect(requests[0]?.method).toBe("POST");
    expect(resolveVoiceTranscribeTarget("inbox")).toBe("clip");
    expect(resolveVoiceTranscribeTarget("clip")).toBe("clip");
    expect(resolveVoiceTranscribeTarget("daily")).toBe("daily");
  });

  test("transcription failure surfaces the localized voice failure toast", async () => {
    const toasts = createToastSpy();
    const failingClient = new InkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_media_test",
      fetch: () =>
        Promise.resolve(new Response(JSON.stringify({ error: "boom" }), { status: 500 })),
    });

    const result = await transcribeVoiceCapture({
      asset: VOICE_ASSET,
      client: failingClient,
      isOnline: true,
      target: "clip",
      spaceId: undefined,
      title: undefined,
      tags: [],
      showToast: toasts.showToast,
      t: inkadeT,
    });

    expect(result.ok).toBe(false);
    expect(toasts.toasts[0]).toEqual({
      message: inkadeT("mobile.capture.voiceFailed"),
      tone: "error",
    });
  });
});

describe("capture import format and markdown helpers", () => {
  test("resolves import formats from filename and MIME type", () => {
    expect(resolveCaptureImportFormat("vault.md", "text/markdown")).toBe("obsidian");
    expect(resolveCaptureImportFormat("readme.txt", "text/plain")).toBe("obsidian");
    expect(resolveCaptureImportFormat("page.html", "text/html")).toBe("html");
    expect(resolveCaptureImportFormat("notes.docx", "")).toBe("docx");
    expect(resolveCaptureImportFormat("export.zip", "application/zip")).toBe("notion");
    expect(resolveCaptureImportFormat("unknown.bin", "application/octet-stream")).toBe("html");
  });

  test("formats image and file attachment Markdown links", () => {
    expect(formatCaptureMediaMarkdown("photo.png", "image/png", "/download")).toBe(
      "![photo.png](/download)",
    );
    expect(formatCaptureMediaMarkdown("file.pdf", "application/pdf", "/download")).toBe(
      "[file.pdf](/download)",
    );
    expect(formatCaptureMediaMarkdown("[bad].png", "image/png", "/download")).toBe(
      "![bad.png](/download)",
    );
  });
});
