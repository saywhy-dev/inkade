import { beforeAll, describe, expect, test } from "bun:test";
import { asAttachmentId, asAuditBatchId, asSpaceId } from "@inkade/core";
import { t as inkadeT } from "@inkade/i18n";
import { InkadeClient, type FetchLike } from "@inkade/sdk";
import type { useAppStore } from "../store/app-store.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import type {
  CaptureUploadedAttachment,
  FileImportCaptureResult,
  PhotoCaptureResult,
  VoiceCaptureResult,
} from "./capture-media-executors.ts";
import {
  CaptureMediaTooLargeError,
  CaptureMicrophonePermissionDeniedError,
  MAX_CAPTURE_IMAGE_DIMENSION,
  MAX_CAPTURE_MEDIA_BYTES,
  resetCaptureMediaAdapterCache,
  resolveCaptureMediaAdapter,
  type CaptureFileAdapter,
  type CapturePhotoAdapter,
  type CaptureVoiceAdapter,
  type ExpoMediaRuntimeDeps,
  type NativeMediaAsset,
  type NativeVoiceRecording,
} from "./native-media-adapter.ts";

let bindCaptureAttachments: typeof import("./capture-media-executors.ts").bindCaptureAttachments;
let formatCaptureMediaMarkdown: typeof import("./capture-media-executors.ts").formatCaptureMediaMarkdown;
let pickAndImportFile: typeof import("./capture-media-executors.ts").pickAndImportFile;
let pickAndUploadPhoto: typeof import("./capture-media-executors.ts").pickAndUploadPhoto;
let resolveCaptureImportFormat: typeof import("./capture-media-executors.ts").resolveCaptureImportFormat;
let resolveVoiceTranscribePayloadOptions: typeof import("./capture-media-executors.ts").resolveVoiceTranscribePayloadOptions;
let resolveVoiceTranscribeTarget: typeof import("./capture-media-executors.ts").resolveVoiceTranscribeTarget;
let startVoiceRecording: typeof import("./capture-media-executors.ts").startVoiceRecording;
let transcribeVoiceCapture: typeof import("./capture-media-executors.ts").transcribeVoiceCapture;

beforeAll(async () => {
  await ensureRnModuleMocks();
  ({
    bindCaptureAttachments,
    formatCaptureMediaMarkdown,
    pickAndImportFile,
    pickAndUploadPhoto,
    resolveCaptureImportFormat,
    resolveVoiceTranscribePayloadOptions,
    resolveVoiceTranscribeTarget,
    startVoiceRecording,
    transcribeVoiceCapture,
  } = await import("./capture-media-executors.ts"));
});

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
  filename: "capture-photo.jpg",
  mimeType: "image/jpeg",
  uri: "file:///mock-sandbox/cache/capture-photo.jpg",
  byteSize: 4,
};

const FILE_ASSET: NativeMediaAsset = {
  filename: "vault.md",
  mimeType: "text/markdown",
  uri: "file:///mock-sandbox/cache/vault.md",
  byteSize: 7,
};

const VOICE_ASSET: NativeMediaAsset = {
  filename: "voice-memo.m4a",
  mimeType: "audio/mp4",
  uri: "file:///mock-sandbox/document/inkade-voice-recordings/voice-memo.m4a",
  persistedUri: "file:///mock-sandbox/document/inkade-voice-recordings/voice-memo.m4a",
  byteSize: 3,
};

function createUriUploaderForTest(
  requests: RecordedRequest[],
): (req: {
  readonly uri: string;
  readonly url: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly parameters: Readonly<Record<string, string>>;
}) => Promise<{ readonly status: number; readonly body: string }> {
  return (req) => {
    const pathname = new URL(req.url).pathname;
    requests.push({
      path: pathname,
      method: "POST",
      body: JSON.stringify({ uri: req.uri, filename: req.filename, ...req.parameters }),
    });
    if (pathname === "/api/v1/attachments") {
      return Promise.resolve({
        status: 201,
        body: JSON.stringify({
          attachment: {
            id: "att_capture_1",
            workspaceId: "ws_1",
            mimeType: req.mimeType,
            byteSize: 4,
            sha256: "sha",
            storageKey: "attachments/capture-photo.jpg",
            filename: req.filename,
            createdAt: "2026-12-08T09:00:00.000Z",
          },
          downloadUrl: "/api/v1/attachments/att_capture_1/download",
        }),
      });
    }
    if (pathname === "/api/v1/import/commit") {
      return Promise.resolve({
        status: 201,
        body: JSON.stringify({
          batchId: "bat_import_1",
          format: req.parameters.format ?? "obsidian",
          createdDocumentIds: ["doc_import_1"],
          updatedDocumentIds: [],
          skippedCount: 0,
          createdSpaceIds: [],
          attachmentIds: [],
          schemaUpdatedSpaceIds: [],
          wikilinksReboundCount: 0,
          warnings: [],
        }),
      });
    }
    if (pathname === "/api/v1/ingest/audio") {
      return Promise.resolve({
        status: 201,
        body: JSON.stringify({
          text: "Transcribed voice memo",
          language: "en",
          durationSec: 4,
          attachmentId: "att_voice_1",
          assetId: "ast_voice_1",
        }),
      });
    }
    return Promise.resolve({ status: 404, body: "{}" });
  };
}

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

  test("resolves Expo SDK 58 media adapter with 2048px downsample, <=10 MiB limit, offline voice persistence, and temp cleanup", async () => {
    const virtualSizes = new Map<string, number>([
      ["file:///cache/picked-shot.heic", 14_000_000],
      ["file:///cache/downsampled-shot.jpg", 42_000],
      ["file:///cache/picked-doc.md", 128],
      ["file:///cache/oversized.bin", MAX_CAPTURE_MEDIA_BYTES + 1],
      ["file:///cache/voice-temp.m4a", 8_192],
    ]);
    const deletedUris: string[] = [];
    const manipulateCalls: Array<{ readonly uri: string; readonly maxWidth?: number; readonly maxHeight?: number }> = [];
    const audioModeCalls: boolean[] = [];

    class StubDirectory {
      readonly uri: string;
      constructor(...parts: Array<string | { readonly uri: string }>) {
        this.uri = parts.map((p) => (typeof p === "string" ? p : p.uri)).join("/");
      }
      get exists(): boolean {
        return true;
      }
      create(): void {}
    }
    class StubFile {
      readonly uri: string;
      constructor(...parts: Array<string | { readonly uri: string }>) {
        this.uri = parts.map((p) => (typeof p === "string" ? p : p.uri)).join("/");
      }
      get exists(): boolean {
        return virtualSizes.has(this.uri);
      }
      get size(): number {
        return virtualSizes.get(this.uri) ?? 0;
      }
      delete(): void {
        deletedUris.push(this.uri);
        virtualSizes.delete(this.uri);
      }
      copy(dest: StubFile): Promise<void> {
        virtualSizes.set(dest.uri, virtualSizes.get(this.uri) ?? 0);
        return Promise.resolve();
      }
    }

    let docMode: "ok" | "oversized" = "ok";
    const expoDeps: ExpoMediaRuntimeDeps = {
      imagePicker: {
        requestMediaLibraryPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: "granted", canAskAgain: true, expires: "never" }) as never,
        launchImageLibraryAsync: () =>
          Promise.resolve({
            canceled: false,
            assets: [{ uri: "file:///cache/picked-shot.heic", fileName: "IMG_001.heic", width: 4032, height: 3024 }],
          }) as never,
      },
      imageManipulator: {
        SaveFormat: { JPEG: "jpeg", PNG: "png", WEBP: "webp" } as never,
        ImageManipulator: {
          manipulate: ((uri: string, opts?: { readonly maxWidth?: number; readonly maxHeight?: number }) => {
            manipulateCalls.push({
              uri,
              ...(opts?.maxWidth !== undefined ? { maxWidth: opts.maxWidth } : {}),
              ...(opts?.maxHeight !== undefined ? { maxHeight: opts.maxHeight } : {}),
            });
            return {
              renderAsync: () =>
                Promise.resolve({
                  saveAsync: () =>
                    Promise.resolve({
                      uri: "file:///cache/downsampled-shot.jpg",
                      width: 2048,
                      height: 1536,
                    }),
                  release: () => undefined,
                }),
              release: () => undefined,
            };
          }) as never,
        },
      },
      documentPicker: {
        getDocumentAsync: () =>
          Promise.resolve(
            docMode === "ok"
              ? {
                  canceled: false,
                  assets: [{ uri: "file:///cache/picked-doc.md", name: "doc.md", mimeType: "text/markdown", size: 128, lastModified: 1 }],
                }
              : {
                  canceled: false,
                  assets: [{ uri: "file:///cache/oversized.bin", name: "huge.bin", mimeType: "application/octet-stream", size: MAX_CAPTURE_MEDIA_BYTES + 1, lastModified: 1 }],
                },
          ) as never,
      },
      audio: {
        RecordingPresets: { HIGH_QUALITY: {} as never, LOW_QUALITY: {} as never },
        requestRecordingPermissionsAsync: () =>
          Promise.resolve({ granted: true, status: "granted", canAskAgain: true, expires: "never" }) as never,
        setAudioModeAsync: (mode) => {
          audioModeCalls.push(Boolean(mode.allowsRecording));
          return Promise.resolve();
        },
        AudioModule: {
          AudioRecorder: class {
            uri: string | null = "file:///cache/voice-temp.m4a";
            prepareToRecordAsync(): Promise<void> { return Promise.resolve(); }
            record(): void {}
            stop(): Promise<void> { return Promise.resolve(); }
          } as never,
        } as unknown as NonNullable<ExpoMediaRuntimeDeps["audio"]>["AudioModule"],
      },
      fileSystem: {
        File: StubFile as never,
        Directory: StubDirectory as never,
        Paths: {
          cache: new StubDirectory("file:///cache"),
          document: new StubDirectory("file:///document"),
        } as unknown as NonNullable<ExpoMediaRuntimeDeps["fileSystem"]>["Paths"],
        UploadType: { BINARY_CONTENT: 0, MULTIPART: 1 },
      },
    };

    const adapter = resolveCaptureMediaAdapter(undefined, { expoDeps });
    expect(adapter.photo.isAvailable).toBe(true);
    expect(adapter.file.isAvailable).toBe(true);
    expect(adapter.voice.isAvailable).toBe(true);

    const photo = await adapter.photo.pickPhoto();
    expect(manipulateCalls).toEqual([
      {
        uri: "file:///cache/picked-shot.heic",
        maxWidth: MAX_CAPTURE_IMAGE_DIMENSION,
        maxHeight: MAX_CAPTURE_IMAGE_DIMENSION,
      },
    ]);
    expect(photo?.filename).toBe("IMG_001.jpg");
    expect(photo?.mimeType).toBe("image/jpeg");
    expect(photo?.uri).toBe("file:///cache/downsampled-shot.jpg");
    expect(photo?.byteSize).toBe(42_000);
    expect(deletedUris).toContain("file:///cache/picked-shot.heic");
    await Promise.resolve(photo?.cleanup?.());
    expect(deletedUris).toContain("file:///cache/downsampled-shot.jpg");

    const file = await adapter.file.pickFile();
    expect(file?.filename).toBe("doc.md");
    expect(file?.uri).toBe("file:///cache/picked-doc.md");
    await Promise.resolve(file?.cleanup?.());
    expect(deletedUris).toContain("file:///cache/picked-doc.md");

    docMode = "oversized";
    let oversizedErr: unknown = null;
    try {
      await adapter.file.pickFile();
    } catch (err) {
      oversizedErr = err;
    }
    expect(oversizedErr).toBeInstanceOf(CaptureMediaTooLargeError);
    expect(deletedUris).toContain("file:///cache/oversized.bin");

    const rec = await adapter.voice.startRecording();
    expect(rec).not.toBeNull();
    const voice = await rec?.stop();
    expect(voice?.mimeType).toBe("audio/mp4");
    expect(voice?.uri.startsWith("file:///document/inkade-voice-recordings/")).toBe(true);
    expect(voice?.persistedUri).toBe(voice?.uri);
    expect(deletedUris).toContain("file:///cache/voice-temp.m4a");
    expect(audioModeCalls).toEqual([true, false]);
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
  test("photo upload streams file URI multipart and returns image Markdown", async () => {
    const toasts = createToastSpy();
    const { client, requests } = createClientWithRoutes();

    const result: PhotoCaptureResult = await pickAndUploadPhoto({
      adapter: photoAdapter(),
      client,
      isOnline: true,
      showToast: toasts.showToast,
      t: inkadeT,
      uploadFileUri: createUriUploaderForTest(requests),
    });

    expect(result.ok).toBe(true);
    expect(result.attachment).toEqual({
      attachmentId: asAttachmentId("att_capture_1"),
      filename: "capture-photo.jpg",
      mimeType: "image/jpeg",
      downloadUrl: "/api/v1/attachments/att_capture_1/download",
    });
    expect(result.markdown).toBe(
      "![capture-photo.jpg](/api/v1/attachments/att_capture_1/download)",
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe("/api/v1/attachments");
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.body).toContain("capture-photo.jpg");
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
      uploadFileUri: createUriUploaderForTest(requests),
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

  test("pending photo attachments enqueue atomically via syncEngine.enqueueMutationWithProjection even offline", async () => {
    const toasts = createToastSpy();
    const { client, requests } = createClientWithRoutes();
    const enqueued: Array<{ readonly op: unknown; readonly projection?: unknown }> = [];
    const fakeEngine: NonNullable<Parameters<typeof bindCaptureAttachments>[0]["syncEngine"]> = {
      enqueueMutationWithProjection: (input) => {
        enqueued.push(input);
        return Promise.resolve({ record: { mutationId: "mut_att_1" }, appliedEntities: [], deletedEntities: [] });
      },
    };
    const fakeReplica = {} as Parameters<typeof bindCaptureAttachments>[0]["replicaStore"];

    const bound = await bindCaptureAttachments({
      client,
      isOnline: false,
      target: { entityType: "document", entityId: "doc_capture_offline_1" },
      attachments: [
        {
          attachmentId: asAttachmentId("att_capture_offline_1"),
          filename: "offline.jpg",
          mimeType: "image/jpeg",
          downloadUrl: "/api/v1/attachments/att_capture_offline_1/download",
        },
      ],
      showToast: toasts.showToast,
      t: inkadeT,
      syncEngine: fakeEngine,
      replicaStore: fakeReplica,
      spaceId: asSpaceId("spc_inbox"),
    });

    expect(bound).toEqual({ boundCount: 1, failureCount: 0 });
    expect(requests).toHaveLength(0);
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.op).toMatchObject({
      op: "relation.mutate",
      relation: "object_blob",
      action: "bind",
      blobId: "att_capture_offline_1",
      targetType: "document",
      targetId: "doc_capture_offline_1",
      role: "inline",
    });
    expect(enqueued[0]?.projection).toBeDefined();
  });

  test("file import streams file URI multipart to /api/v1/import/commit", async () => {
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
      uploadFileUri: createUriUploaderForTest(requests),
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

  test("denied microphone permission rejects with typed error, warns specifically, and skips setAudioModeAsync", async () => {
    const audioModeCalls: boolean[] = [];
    const stubFile = class {
      readonly uri = "";
      get exists(): boolean {
        return false;
      }
      get size(): number {
        return 0;
      }
      delete(): void {}
      copy(): Promise<void> {
        return Promise.resolve();
      }
    };
    const stubDir = class {
      readonly uri = "";
      get exists(): boolean {
        return true;
      }
      create(): void {}
    };
    const adapter = resolveCaptureMediaAdapter(undefined, {
      expoDeps: {
        audio: {
          RecordingPresets: { HIGH_QUALITY: {} as never, LOW_QUALITY: {} as never },
          requestRecordingPermissionsAsync: () =>
            Promise.resolve({
              granted: false,
              status: "denied",
              canAskAgain: false,
              expires: "never",
            }) as never,
          setAudioModeAsync: (mode) => {
            audioModeCalls.push(Boolean(mode.allowsRecording));
            return Promise.resolve();
          },
          AudioModule: {
            AudioRecorder: class {
              uri: string | null = null;
              prepareToRecordAsync(): Promise<void> {
                return Promise.resolve();
              }
              record(): void {}
              stop(): Promise<void> {
                return Promise.resolve();
              }
            } as never,
          } as unknown as NonNullable<ExpoMediaRuntimeDeps["audio"]>["AudioModule"],
        },
        fileSystem: {
          File: stubFile as never,
          Directory: stubDir as never,
          Paths: {
            cache: new stubDir(),
            document: new stubDir(),
          } as unknown as NonNullable<ExpoMediaRuntimeDeps["fileSystem"]>["Paths"],
          UploadType: { BINARY_CONTENT: 0, MULTIPART: 1 },
        },
      },
    });

    let deniedErr: unknown = null;
    try {
      await adapter.voice.startRecording();
    } catch (err) {
      deniedErr = err;
    }
    expect(deniedErr).toBeInstanceOf(CaptureMicrophonePermissionDeniedError);

    const toasts = createToastSpy();
    const session = await startVoiceRecording({
      adapter: adapter.voice,
      showToast: toasts.showToast,
      t: inkadeT,
    });
    expect(session).toBeNull();
    expect(toasts.toasts).toEqual([
      {
        message: inkadeT("mobile.capture.microphonePermissionDenied"),
        tone: "warning",
      },
    ]);
    expect(toasts.toasts[0]?.message).not.toBe(inkadeT("mobile.capture.mediaUnavailable"));
    expect(audioModeCalls).toEqual([]);
  });

  test("injected voice session transcribes through client.ingestAudio.transcribe", async () => {
    const toasts = createToastSpy();
    const { client, requests } = createClientWithRoutes();
    let cleanedOnSuccess = 0;
    const session = await startVoiceRecording({
      adapter: voiceAdapter({
        stop: () =>
          Promise.resolve({
            ...VOICE_ASSET,
            cleanup: () => {
              cleanedOnSuccess += 1;
            },
          }),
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
      uploadFileUri: createUriUploaderForTest(requests),
    });

    expect(result.ok).toBe(true);
    expect(cleanedOnSuccess).toBe(1);
    expect(result.result?.text).toBe("Transcribed voice memo");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe("/api/v1/ingest/audio");
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.body).toContain("mobile_voice");
    expect(requests[0]?.body).toContain("inkade-mobile/ios");
    expect(requests[0]?.body).not.toContain("merge_notes");
    expect(requests[0]?.body).not.toContain("userNotesMarkdown");
    expect(resolveVoiceTranscribeTarget("inbox")).toBe("clip");
    expect(resolveVoiceTranscribeTarget("clip")).toBe("clip");
    expect(resolveVoiceTranscribeTarget("daily")).toBe("daily");
    expect(resolveVoiceTranscribeTarget("daily", "article")).toBe("clip");
    expect(resolveVoiceTranscribeTarget("daily", "note", true)).toBe("clip");
  });

  test("resolves merge_notes + userNotesMarkdown only when draft notes coexist with voice", async () => {
    expect(resolveVoiceTranscribePayloadOptions({})).toEqual({});
    expect(resolveVoiceTranscribePayloadOptions({ userNotesMarkdown: "   \n  " })).toEqual({});
    expect(
      resolveVoiceTranscribePayloadOptions({
        mode: "raw_only",
        userNotesMarkdown: "- Keep raw",
      }),
    ).toEqual({});
    expect(
      resolveVoiceTranscribePayloadOptions({
        userNotesMarkdown: "  - Point 1\n- Point 2\n- Point 3  ",
      }),
    ).toEqual({
      mode: "merge_notes",
      userNotesMarkdown: "- Point 1\n- Point 2\n- Point 3",
    });

    const toasts = createToastSpy();
    const { client, requests } = createClientWithRoutes();
    const uriResult = await transcribeVoiceCapture({
      asset: VOICE_ASSET,
      client,
      isOnline: true,
      target: "daily",
      captureMorphMode: "note",
      userNotesMarkdown: "  - Point 1\n- Point 2\n- Point 3  ",
      spaceId: asSpaceId("spc_inbox"),
      title: "Sync meeting",
      tags: ["meeting"],
      showToast: toasts.showToast,
      t: inkadeT,
      uploadFileUri: createUriUploaderForTest(requests),
    });

    expect(uriResult.ok).toBe(true);
    expect(uriResult.mode).toBe("merge_notes");
    expect(requests).toHaveLength(1);
    const parsedUriParams = JSON.parse(requests[0]?.body ?? "{}") as Record<string, unknown>;
    expect(parsedUriParams.target).toBe("clip");
    expect(parsedUriParams.mode).toBe("merge_notes");
    expect(parsedUriParams.userNotesMarkdown).toBe("- Point 1\n- Point 2\n- Point 3");
    expect(parsedUriParams.spaceId).toBe("spc_inbox");

    // In-memory Blob fallback also carries mode: "merge_notes" + userNotesMarkdown intact.
    let capturedFormData: FormData | null = null;
    const sdkClient = new InkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_media_test",
      fetch: ((_input, init) => {
        if (init?.body instanceof FormData) {
          capturedFormData = init.body;
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              text: "Merged transcript",
              language: "zh",
              durationSec: 6,
              attachmentId: "att_voice_mem_1",
              assetId: "ast_voice_mem_1",
              mode: "merge_notes",
            }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      }) satisfies FetchLike,
    });
    const memResult = await transcribeVoiceCapture({
      asset: {
        ...VOICE_ASSET,
        data: new Uint8Array([1, 2, 3, 4]),
      },
      client: sdkClient,
      isOnline: true,
      target: "daily",
      captureMorphMode: "note",
      userNotesMarkdown: "- Keep skeleton\n- Add details",
      spaceId: asSpaceId("spc_inbox"),
      title: undefined,
      tags: [],
      showToast: toasts.showToast,
      t: inkadeT,
    });
    expect(memResult.ok).toBe(true);
    expect(memResult.mode).toBe("merge_notes");
    expect(capturedFormData).not.toBeNull();
    expect((capturedFormData as unknown as FormData).get("mode")).toBe("merge_notes");
    expect((capturedFormData as unknown as FormData).get("target")).toBe("clip");
    expect((capturedFormData as unknown as FormData).get("userNotesMarkdown")).toBe(
      "- Keep skeleton\n- Add details",
    );

    // Offline with draft notes warns with localized merge queue message.
    const offlineToasts = createToastSpy();
    const offlineRes = await transcribeVoiceCapture({
      asset: VOICE_ASSET,
      client: null,
      isOnline: false,
      target: "daily",
      userNotesMarkdown: "- Offline point",
      spaceId: asSpaceId("spc_inbox"),
      title: undefined,
      tags: [],
      showToast: offlineToasts.showToast,
      t: inkadeT,
    });
    expect(offlineRes.ok).toBe(false);
    expect(offlineRes.mode).toBe("merge_notes");
    expect(offlineRes.persistedAsset).toBe(VOICE_ASSET);
    expect(offlineToasts.toasts[0]).toEqual({
      message: inkadeT("mobile.capture.voiceOfflineQueuedMerge"),
      tone: "warning",
    });
  });

  test("transcription failure retains persisted voice file and surfaces localized failure toast", async () => {
    const toasts = createToastSpy();
    const failingClient = new InkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_media_test",
      fetch: () =>
        Promise.resolve(new Response(JSON.stringify({ error: "boom" }), { status: 500 })),
    });
    let cleanedOnFailure = 0;

    const result = await transcribeVoiceCapture({
      asset: {
        ...VOICE_ASSET,
        cleanup: () => {
          cleanedOnFailure += 1;
        },
      },
      client: failingClient,
      isOnline: true,
      target: "clip",
      spaceId: undefined,
      title: undefined,
      tags: [],
      showToast: toasts.showToast,
      t: inkadeT,
      uploadFileUri: () => Promise.resolve({ status: 500, body: JSON.stringify({ error: "boom" }) }),
    });

    expect(result.ok).toBe(false);
    expect(cleanedOnFailure).toBe(0);
    expect(result.persistedAsset?.persistedUri).toBe(VOICE_ASSET.persistedUri);
    expect(toasts.toasts[0]).toEqual({
      message: inkadeT("mobile.capture.voiceFailed"),
      tone: "error",
    });
  });

  test("forwards AbortSignal to client.ingestAudio.transcribe and default Expo UploadTask", async () => {
    const toasts = createToastSpy();
    let capturedSdkSignal: AbortSignal | undefined;
    const sdkAbortController = new AbortController();
    const sdkClient = new InkadeClient({
      baseUrl: "https://mock.inkade.test",
      token: "tok_media_test",
      fetch: ((_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal ?? undefined;
          capturedSdkSignal = signal;
          signal?.addEventListener(
            "abort",
            () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            },
            { once: true },
          );
        })) satisfies FetchLike,
    });

    const sdkPromise = transcribeVoiceCapture({
      asset: {
        ...VOICE_ASSET,
        data: new Uint8Array([1, 2, 3, 4]),
      },
      client: sdkClient,
      isOnline: true,
      target: "clip",
      spaceId: undefined,
      title: undefined,
      tags: [],
      showToast: toasts.showToast,
      t: inkadeT,
      signal: sdkAbortController.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(capturedSdkSignal).toBeDefined();
    expect(capturedSdkSignal?.aborted).toBe(false);
    sdkAbortController.abort();
    const sdkRes = await sdkPromise;
    expect(sdkRes.ok).toBe(false);
    expect(capturedSdkSignal?.aborted).toBe(true);

    // Default URI upload path (expo-file-system UploadTask) must also cancel the underlying fetch.
    const prevFetch = globalThis.fetch;
    let capturedNativeSignal: AbortSignal | undefined;
    const nativeAbortController = new AbortController();
    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal ?? undefined;
        capturedNativeSignal = signal;
        signal?.addEventListener(
          "abort",
          () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          },
          { once: true },
        );
      })) as unknown as typeof globalThis.fetch;
    try {
      const nativePromise = transcribeVoiceCapture({
        asset: VOICE_ASSET,
        client: sdkClient,
        isOnline: true,
        target: "clip",
        spaceId: undefined,
        title: undefined,
        tags: [],
        showToast: toasts.showToast,
        t: inkadeT,
        signal: nativeAbortController.signal,
      });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(capturedNativeSignal).toBeDefined();
      expect(capturedNativeSignal?.aborted).toBe(false);
      nativeAbortController.abort();
      const nativeRes = await nativePromise;
      expect(nativeRes.ok).toBe(false);
      expect(capturedNativeSignal?.aborted).toBe(true);
    } finally {
      globalThis.fetch = prevFetch;
    }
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
