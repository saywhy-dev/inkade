import { mock } from "bun:test";
import { resetCaptureMediaAdapterCache } from "../capture/native-media-adapter.ts";

export interface ExpoMediaMockHooks {
  readonly pickedPhoto?: {
    readonly uri: string;
    readonly fileName?: string | null | undefined;
    readonly width?: number | undefined;
    readonly height?: number | undefined;
    readonly fileSize?: number | undefined;
    readonly savedByteSize?: number | undefined;
  } | null | undefined;
  readonly pickedFile?: {
    readonly uri: string;
    readonly name: string;
    readonly mimeType?: string | undefined;
    readonly size?: number | undefined;
  } | null | undefined;
  readonly voiceSupported?: boolean | undefined;
  readonly onStopRecording?: (() => Promise<{ readonly uri: string; readonly byteSize: number } | null>) | undefined;
  readonly onCancelRecording?: (() => Promise<void> | void) | undefined;
}

const EXPO_MEDIA_NATIVE_MODULE_NAMES = new Set([
  "FileSystem",
  "ExponentImagePicker",
  "ExpoImageManipulator",
  "ExpoDocumentPicker",
  "ExpoAudio",
]);

let activeExpoMediaHooks: ExpoMediaMockHooks | null = null;
const mockVirtualFiles = new Map<string, Uint8Array>();

export function hasActiveExpoMediaNativeModule(name: string): boolean {
  return activeExpoMediaHooks !== null && EXPO_MEDIA_NATIVE_MODULE_NAMES.has(name);
}

export function resetExpoMediaMockState(): void {
  activeExpoMediaHooks = null;
  mockVirtualFiles.clear();
}

export function setExpoMediaMocksForTesting(hooks: ExpoMediaMockHooks | null): void {
  activeExpoMediaHooks = hooks;
  mockVirtualFiles.clear();
  if (hooks?.pickedPhoto) {
    mockVirtualFiles.set(
      hooks.pickedPhoto.uri,
      new Uint8Array(hooks.pickedPhoto.savedByteSize ?? hooks.pickedPhoto.fileSize ?? 4).fill(1),
    );
  }
  if (hooks?.pickedFile) {
    mockVirtualFiles.set(
      hooks.pickedFile.uri,
      new Uint8Array(hooks.pickedFile.size ?? 7).fill(35),
    );
  }
  resetCaptureMediaAdapterCache();
}

export function installExpoMediaAndFsMocks(): void {
  void mock.module("expo-file-system", () => {
    class MockDirectory {
      readonly uri: string;
      constructor(...parts: Array<string | MockDirectory>) {
        const segs = parts.map((p) => (typeof p === "string" ? p : p.uri)).join("/");
        this.uri = segs.startsWith("file://") ? segs : `file:///mock-sandbox/${segs.replace(/^\/+/, "")}`;
      }
      get exists(): boolean {
        return true;
      }
      create(): void {
        /* mock sandbox directory */
      }
      delete(): void {
        const prefix = this.uri.endsWith("/") ? this.uri : `${this.uri}/`;
        for (const key of [...mockVirtualFiles.keys()]) {
          if (key === this.uri || key.startsWith(prefix)) {
            mockVirtualFiles.delete(key);
          }
        }
      }
    }
    class MockFile {
      readonly uri: string;
      constructor(...parts: Array<string | MockDirectory | MockFile>) {
        const segs = parts.map((p) => (typeof p === "string" ? p : p.uri)).join("/");
        this.uri = segs.startsWith("file://") ? segs : `file:///mock-sandbox/${segs.replace(/^\/+/, "")}`;
      }
      get exists(): boolean {
        return mockVirtualFiles.has(this.uri);
      }
      get size(): number {
        return mockVirtualFiles.get(this.uri)?.byteLength ?? 0;
      }
      delete(): void {
        mockVirtualFiles.delete(this.uri);
      }
      write(bytes: Uint8Array): Promise<void> {
        mockVirtualFiles.set(this.uri, new Uint8Array(bytes));
        return Promise.resolve();
      }
      bytes(): Promise<Uint8Array> {
        return Promise.resolve(new Uint8Array(mockVirtualFiles.get(this.uri) ?? []));
      }
      copy(dest: MockFile): Promise<void> {
        const existing = mockVirtualFiles.get(this.uri) ?? new Uint8Array([5, 6, 7, 8]);
        mockVirtualFiles.set(dest.uri, existing.slice());
        return Promise.resolve();
      }
      async upload(
        url: string,
        options?: {
          readonly httpMethod?: string | undefined;
          readonly mimeType?: string | undefined;
          readonly headers?: Record<string, string> | undefined;
          readonly parameters?: Record<string, string> | undefined;
        },
      ): Promise<{ readonly status: number; readonly headers: Record<string, string>; readonly body: string }> {
        const payload = mockVirtualFiles.get(this.uri) ?? new Uint8Array(0);
        const body = JSON.stringify({
          ...(options?.parameters ?? {}),
          uri: this.uri,
          mimeType: options?.mimeType ?? "application/octet-stream",
          byteSize: payload.byteLength,
        });
        const resp = await globalThis.fetch(url, {
          method: options?.httpMethod ?? "POST",
          headers: {
            "content-type": "application/json",
            ...(options?.headers ?? {}),
          },
          body,
        });
        const headers: Record<string, string> = {};
        resp.headers.forEach((v, k) => {
          headers[k.toLowerCase()] = v;
        });
        return { status: resp.status, headers, body: await resp.text() };
      }
    }
    class MockUploadTask {
      private state: "idle" | "active" | "completed" | "cancelled" | "error" = "idle";
      private readonly controller = new AbortController();
      private readonly onExternalAbort: () => void;
      constructor(
        private readonly file: MockFile,
        private readonly url: string,
        private readonly options?: {
          readonly httpMethod?: string | undefined;
          readonly mimeType?: string | undefined;
          readonly headers?: Record<string, string> | undefined;
          readonly parameters?: Record<string, string> | undefined;
          readonly signal?: AbortSignal | undefined;
        },
      ) {
        this.onExternalAbort = () => this.cancel();
      }
      async uploadAsync(): Promise<{
        readonly status: number;
        readonly headers: Record<string, string>;
        readonly body: string;
      }> {
        if (this.options?.signal?.aborted) {
          this.state = "cancelled";
          const err = new Error("The operation was aborted.");
          err.name = "AbortError";
          throw err;
        }
        this.state = "active";
        this.options?.signal?.addEventListener("abort", this.onExternalAbort, { once: true });
        try {
          const payload = mockVirtualFiles.get(this.file.uri) ?? new Uint8Array(0);
          const body = JSON.stringify({
            ...(this.options?.parameters ?? {}),
            uri: this.file.uri,
            mimeType: this.options?.mimeType ?? "application/octet-stream",
            byteSize: payload.byteLength,
          });
          const resp = await globalThis.fetch(this.url, {
            method: this.options?.httpMethod ?? "POST",
            headers: {
              "content-type": "application/json",
              ...(this.options?.headers ?? {}),
            },
            body,
            signal: this.controller.signal,
          });
          const headers: Record<string, string> = {};
          resp.headers.forEach((v, k) => {
            headers[k.toLowerCase()] = v;
          });
          this.state = "completed";
          return { status: resp.status, headers, body: await resp.text() };
        } catch (err) {
          this.state =
            this.options?.signal?.aborted || this.controller.signal.aborted ? "cancelled" : "error";
          throw err;
        } finally {
          this.options?.signal?.removeEventListener("abort", this.onExternalAbort);
        }
      }
      cancel(): void {
        if (this.state === "completed" || this.state === "cancelled" || this.state === "error") {
          return;
        }
        this.state = "cancelled";
        this.controller.abort();
      }
      release(): void {
        this.options?.signal?.removeEventListener("abort", this.onExternalAbort);
      }
    }
    return {
      File: MockFile,
      Directory: MockDirectory,
      UploadTask: MockUploadTask,
      Paths: {
        cache: new MockDirectory("file:///mock-sandbox/cache"),
        document: new MockDirectory("file:///mock-sandbox/document"),
      },
      UploadType: { BINARY_CONTENT: 0, MULTIPART: 1 },
    };
  });
  void mock.module("expo-image-picker", () => ({
    requestMediaLibraryPermissionsAsync: () =>
      Promise.resolve({ granted: true, status: "granted", canAskAgain: true, expires: "never" }),
    launchImageLibraryAsync: () => {
      const photo = activeExpoMediaHooks?.pickedPhoto;
      if (!photo) return Promise.resolve({ canceled: true, assets: null });
      return Promise.resolve({
        canceled: false,
        assets: [
          {
            uri: photo.uri,
            fileName: photo.fileName ?? "photo.png",
            width: photo.width ?? 4000,
            height: photo.height ?? 3000,
            fileSize: photo.fileSize ?? 4,
          },
        ],
      });
    },
  }));
  void mock.module("expo-image-manipulator", () => ({
    SaveFormat: { JPEG: "jpeg", PNG: "png", WEBP: "webp" },
    ImageManipulator: {
      manipulate: (sourceUri: string) => ({
        renderAsync: () =>
          Promise.resolve({
            saveAsync: () => {
              const outUri = `${sourceUri.replace(/\.[^.]+$/, "")}.manipulated.jpg`;
              const bytes = mockVirtualFiles.get(sourceUri) ?? new Uint8Array([1, 2, 3, 4]);
              mockVirtualFiles.set(outUri, bytes);
              return Promise.resolve({ uri: outUri, width: 2048, height: 1536 });
            },
            release: () => undefined,
          }),
        release: () => undefined,
      }),
    },
  }));
  void mock.module("expo-document-picker", () => ({
    getDocumentAsync: () => {
      const file = activeExpoMediaHooks?.pickedFile;
      if (!file) return Promise.resolve({ canceled: true, assets: null });
      return Promise.resolve({
        canceled: false,
        assets: [
          {
            uri: file.uri,
            name: file.name,
            mimeType: file.mimeType ?? "application/octet-stream",
            size: file.size ?? 7,
            lastModified: Date.now(),
          },
        ],
      });
    },
  }));
  void mock.module("expo-audio", () => {
    class MockAudioRecorder {
      uri: string | null = null;
      prepareToRecordAsync(): Promise<void> {
        this.uri = "file:///mock-sandbox/cache/recording-temp.m4a";
        return Promise.resolve();
      }
      record(): void {
        if (this.uri) {
          mockVirtualFiles.set(this.uri, new Uint8Array([5, 6, 7, 8]));
        }
      }
      async stop(): Promise<void> {
        if (activeExpoMediaHooks?.onStopRecording) {
          const override = await activeExpoMediaHooks.onStopRecording();
          if (override) {
            this.uri = override.uri;
            mockVirtualFiles.set(override.uri, new Uint8Array(override.byteSize).fill(7));
          } else {
            this.uri = null;
          }
        }
      }
    }
    return {
      AudioModule: { AudioRecorder: MockAudioRecorder },
      RecordingPresets: { HIGH_QUALITY: { extension: ".m4a" } },
      requestRecordingPermissionsAsync: () =>
        Promise.resolve({
          granted: activeExpoMediaHooks?.voiceSupported !== false,
          status: activeExpoMediaHooks?.voiceSupported !== false ? "granted" : "denied",
          canAskAgain: true,
          expires: "never",
        }),
      setAudioModeAsync: () => Promise.resolve(),
    };
  });
}
