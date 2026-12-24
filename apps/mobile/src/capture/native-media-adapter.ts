import { createClientDeterministicId, ID_PREFIXES } from "@inkade/core";
import type * as ExpoAudioTypes from "expo-audio";
import type * as ExpoDocumentPickerTypes from "expo-document-picker";
import type * as ExpoFileSystemTypes from "expo-file-system";
import type * as ExpoImageManipulatorTypes from "expo-image-manipulator";
import type * as ExpoImagePickerTypes from "expo-image-picker";

export const MAX_CAPTURE_MEDIA_BYTES = 10 * 1024 * 1024;
export const MAX_CAPTURE_IMAGE_DIMENSION = 2048;
export const VOICE_RECORDINGS_SUBDIR = "inkade-voice-recordings";

export class CaptureMediaTooLargeError extends Error {
  readonly code = "ERR_MEDIA_TOO_LARGE";
  constructor(byteSize: number) {
    super(`Media file (${byteSize} bytes) exceeds ${MAX_CAPTURE_MEDIA_BYTES} byte limit`);
    this.name = "CaptureMediaTooLargeError";
  }
}

export class CaptureMicrophonePermissionDeniedError extends Error {
  readonly code = "ERR_MICROPHONE_PERMISSION_DENIED";
  constructor() {
    super("Microphone permission denied");
    this.name = "CaptureMicrophonePermissionDeniedError";
  }
}

export type CaptureMediaAction = "photo" | "file" | "voice";

export interface NativeMediaAsset {
  readonly filename: string;
  readonly mimeType: string;
  readonly uri: string;
  readonly byteSize: number;
  readonly data?: Blob | Uint8Array | undefined;
  readonly persistedUri?: string | undefined;
  readonly cleanup?: (() => Promise<void> | void) | undefined;
}

export interface NativeVoiceRecording {
  stop(): Promise<NativeMediaAsset | null>;
  cancel(): Promise<void>;
}

export interface CapturePhotoAdapter {
  readonly isAvailable: boolean;
  pickPhoto(): Promise<NativeMediaAsset | null>;
}

export interface CaptureFileAdapter {
  readonly isAvailable: boolean;
  pickFile(): Promise<NativeMediaAsset | null>;
}

export interface CaptureVoiceAdapter {
  readonly isAvailable: boolean;
  startRecording(): Promise<NativeVoiceRecording | null>;
}

export interface CaptureMediaAdapter {
  readonly photo: CapturePhotoAdapter;
  readonly file: CaptureFileAdapter;
  readonly voice: CaptureVoiceAdapter;
}

export interface ExpoMediaRuntimeDeps {
  readonly imagePicker?: Pick<
    typeof ExpoImagePickerTypes,
    "launchImageLibraryAsync" | "requestMediaLibraryPermissionsAsync"
  > | null;
  readonly imageManipulator?: {
    readonly ImageManipulator: Pick<typeof ExpoImageManipulatorTypes.ImageManipulator, "manipulate">;
    readonly SaveFormat: typeof ExpoImageManipulatorTypes.SaveFormat;
  } | null;
  readonly documentPicker?: Pick<typeof ExpoDocumentPickerTypes, "getDocumentAsync"> | null;
  readonly audio?: Pick<
    typeof ExpoAudioTypes,
    "AudioModule" | "RecordingPresets" | "requestRecordingPermissionsAsync" | "setAudioModeAsync"
  > | null;
  readonly fileSystem?: Pick<
    typeof ExpoFileSystemTypes,
    "File" | "Directory" | "Paths" | "UploadType"
  > | null;
}

const EMPTY_PHOTO_ADAPTER: CapturePhotoAdapter = {
  isAvailable: false,
  pickPhoto: () => Promise.resolve(null),
};

const EMPTY_FILE_ADAPTER: CaptureFileAdapter = {
  isAvailable: false,
  pickFile: () => Promise.resolve(null),
};

const EMPTY_VOICE_ADAPTER: CaptureVoiceAdapter = {
  isAvailable: false,
  startRecording: () => Promise.resolve(null),
};

let cachedDefaultAdapter: CaptureMediaAdapter | undefined;
let cachedExpoDeps: Promise<ExpoMediaRuntimeDeps | null> | null | undefined;
let cachedExpoAvailability: {
  readonly fileSystem: boolean;
  readonly imagePicker: boolean;
  readonly imageManipulator: boolean;
  readonly documentPicker: boolean;
  readonly audio: boolean;
} | undefined;

function createUnavailableCaptureMediaAdapter(): CaptureMediaAdapter {
  return {
    photo: EMPTY_PHOTO_ADAPTER,
    file: EMPTY_FILE_ADAPTER,
    voice: EMPTY_VOICE_ADAPTER,
  };
}

async function tryImportModule<T>(loader: () => Promise<T>): Promise<T | null> {
  try {
    return await loader();
  } catch {
    // intentional-fallback: headless test runtimes without Expo native bridge lack optional modules.
    return null;
  }
}

function hasExpoNativeModule(moduleName: string): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const expo = require("expo") as {
      readonly requireOptionalNativeModule?: (name: string) => unknown;
    };
    if (typeof expo?.requireOptionalNativeModule !== "function") {
      return false;
    }
    return expo.requireOptionalNativeModule(moduleName) !== null;
  } catch {
    // intentional-fallback: non-Expo JS environments treat optional native modules as absent.
    return false;
  }
}

function resolveExpoAvailability() {
  if (cachedExpoAvailability) return cachedExpoAvailability;
  const hasFileSystem = hasExpoNativeModule("FileSystem");
  cachedExpoAvailability = {
    fileSystem: hasFileSystem,
    imagePicker: hasFileSystem && hasExpoNativeModule("ExponentImagePicker"),
    imageManipulator: hasFileSystem && hasExpoNativeModule("ExpoImageManipulator"),
    documentPicker: hasFileSystem && hasExpoNativeModule("ExpoDocumentPicker"),
    audio: hasFileSystem && hasExpoNativeModule("ExpoAudio"),
  };
  return cachedExpoAvailability;
}

function loadExpoMediaDeps(): Promise<ExpoMediaRuntimeDeps | null> {
  if (cachedExpoDeps !== undefined) {
    return cachedExpoDeps === null ? Promise.resolve(null) : cachedExpoDeps;
  }

  const avail = resolveExpoAvailability();
  if (!avail.fileSystem || (!avail.imagePicker && !avail.documentPicker && !avail.audio)) {
    cachedExpoDeps = null;
    return Promise.resolve(null);
  }

  cachedExpoDeps = (async (): Promise<ExpoMediaRuntimeDeps | null> => {
    const [fileSystem, imagePicker, imageManipulator, documentPicker, audio] = await Promise.all([
      tryImportModule<typeof ExpoFileSystemTypes>(() => import("expo-file-system")),
      avail.imagePicker ? tryImportModule<typeof ExpoImagePickerTypes>(() => import("expo-image-picker")) : null,
      avail.imageManipulator
        ? tryImportModule<typeof ExpoImageManipulatorTypes>(() => import("expo-image-manipulator"))
        : null,
      avail.documentPicker
        ? tryImportModule<typeof ExpoDocumentPickerTypes>(() => import("expo-document-picker"))
        : null,
      avail.audio ? tryImportModule<typeof ExpoAudioTypes>(() => import("expo-audio")) : null,
    ]);
    if (!fileSystem || (!imagePicker && !documentPicker && !audio)) {
      return null;
    }
    return { imagePicker, imageManipulator, documentPicker, audio, fileSystem };
  })();
  return cachedExpoDeps;
}

function safeDeleteUri(
  fileSystem: NonNullable<ExpoMediaRuntimeDeps["fileSystem"]> | null | undefined,
  uri: string | null | undefined,
): void {
  if (!fileSystem || !uri) return;
  try {
    const file = new fileSystem.File(uri);
    if (file.exists) {
      file.delete();
    }
  } catch (err) {
    console.warn("[capture-media] failed removing temporary media file", err);
  }
}

function readFileByteSize(
  fileSystem: NonNullable<ExpoMediaRuntimeDeps["fileSystem"]>,
  uri: string,
  hintSize?: number | null,
): number {
  try {
    const file = new fileSystem.File(uri);
    if (typeof file.size === "number" && file.size > 0) {
      return file.size;
    }
  } catch {
    // intentional-fallback: fall back to picker metadata if File.size cannot stat URI directly.
  }
  return typeof hintSize === "number" && Number.isFinite(hintSize) ? hintSize : 0;
}

function buildPhotoJpegFilename(rawName: string | null | undefined): string {
  const clean = (rawName ?? "").trim();
  const base = clean.replace(/\.[^./\\]+$/, "").trim() || "capture-photo";
  return `${base}.jpg`;
}

function buildPersistedVoiceFilename(): string {
  const stamp = Date.now();
  const token = createClientDeterministicId(ID_PREFIXES.attachment)
    .slice(ID_PREFIXES.attachment.length + 1)
    .toLowerCase();
  return `voice-memo-${stamp}-${token}.m4a`;
}

async function persistVoiceRecordingToSandbox(
  fileSystem: NonNullable<ExpoMediaRuntimeDeps["fileSystem"]>,
  sourceUri: string,
): Promise<{ readonly uri: string; readonly byteSize: number; readonly filename: string }> {
  const voiceDir = new fileSystem.Directory(fileSystem.Paths.document, VOICE_RECORDINGS_SUBDIR);
  if (!voiceDir.exists) {
    voiceDir.create({ intermediates: true, idempotent: true });
  }
  const filename = buildPersistedVoiceFilename();
  const destFile = new fileSystem.File(voiceDir, filename);
  const sourceFile = new fileSystem.File(sourceUri);
  await sourceFile.copy(destFile);
  safeDeleteUri(fileSystem, sourceUri);
  const byteSize = readFileByteSize(fileSystem, destFile.uri);
  if (byteSize <= 0) {
    safeDeleteUri(fileSystem, destFile.uri);
    throw new Error("Persisted voice recording is empty");
  }
  if (byteSize > MAX_CAPTURE_MEDIA_BYTES) {
    safeDeleteUri(fileSystem, destFile.uri);
    throw new CaptureMediaTooLargeError(byteSize);
  }
  return { uri: destFile.uri, byteSize, filename };
}

function buildPhotoAdapter(
  isAvailable: boolean,
  getDeps: () => Promise<ExpoMediaRuntimeDeps | null>,
): CapturePhotoAdapter {
  if (!isAvailable) {
    return EMPTY_PHOTO_ADAPTER;
  }

  return {
    isAvailable: true,
    pickPhoto: async (): Promise<NativeMediaAsset | null> => {
      const deps = await getDeps();
      const imagePicker = deps?.imagePicker;
      const imageManipulator = deps?.imageManipulator;
      const fileSystem = deps?.fileSystem;
      if (
        !imagePicker ||
        typeof imagePicker.launchImageLibraryAsync !== "function" ||
        !imageManipulator ||
        typeof imageManipulator.ImageManipulator?.manipulate !== "function" ||
        !fileSystem
      ) {
        return null;
      }

      if (typeof imagePicker.requestMediaLibraryPermissionsAsync === "function") {
        const perm = await imagePicker.requestMediaLibraryPermissionsAsync();
        if (perm && !perm.granted && perm.accessPrivileges !== "limited") {
          throw new Error("Photo library permission denied");
        }
      }
      const picked = await imagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"],
        allowsMultipleSelection: false,
        exif: true,
        base64: false,
        quality: 1,
      });
      if (picked.canceled || !picked.assets?.[0]) {
        return null;
      }

      const sourceAsset = picked.assets[0];
      const context = imageManipulator.ImageManipulator.manipulate(sourceAsset.uri, {
        maxWidth: MAX_CAPTURE_IMAGE_DIMENSION,
        maxHeight: MAX_CAPTURE_IMAGE_DIMENSION,
      });
      let rendered: Awaited<ReturnType<typeof context.renderAsync>> | null = null;
      let savedUri: string | null = null;

      try {
        rendered = await context.renderAsync();
        for (const compress of [0.82, 0.65]) {
          const result = await rendered.saveAsync({
            format: imageManipulator.SaveFormat.JPEG,
            compress,
          });
          const candidateSize = readFileByteSize(fileSystem, result.uri);
          if (candidateSize > 0 && candidateSize <= MAX_CAPTURE_MEDIA_BYTES) {
            savedUri = result.uri;
            return {
              filename: buildPhotoJpegFilename(sourceAsset.fileName),
              mimeType: "image/jpeg",
              uri: result.uri,
              byteSize: candidateSize,
              cleanup: () => safeDeleteUri(fileSystem, result.uri),
            };
          }
          safeDeleteUri(fileSystem, result.uri);
        }
        throw new CaptureMediaTooLargeError(MAX_CAPTURE_MEDIA_BYTES + 1);
      } finally {
        rendered?.release?.();
        context.release?.();
        if (sourceAsset.uri !== savedUri) {
          safeDeleteUri(fileSystem, sourceAsset.uri);
        }
      }
    },
  };
}

function buildFileAdapter(
  isAvailable: boolean,
  getDeps: () => Promise<ExpoMediaRuntimeDeps | null>,
): CaptureFileAdapter {
  if (!isAvailable) {
    return EMPTY_FILE_ADAPTER;
  }

  return {
    isAvailable: true,
    pickFile: async (): Promise<NativeMediaAsset | null> => {
      const deps = await getDeps();
      const documentPicker = deps?.documentPicker;
      const fileSystem = deps?.fileSystem;
      if (!documentPicker || typeof documentPicker.getDocumentAsync !== "function" || !fileSystem) {
        return null;
      }
      const picked = await documentPicker.getDocumentAsync({
        type: "*/*",
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (picked.canceled || !picked.assets?.[0]) {
        return null;
      }
      const asset = picked.assets[0];
      const byteSize = readFileByteSize(fileSystem, asset.uri, asset.size);
      if (byteSize <= 0) {
        safeDeleteUri(fileSystem, asset.uri);
        throw new Error("Picked file is empty");
      }
      if (byteSize > MAX_CAPTURE_MEDIA_BYTES) {
        safeDeleteUri(fileSystem, asset.uri);
        throw new CaptureMediaTooLargeError(byteSize);
      }
      return {
        filename: asset.name || "capture-file",
        mimeType: asset.mimeType || "application/octet-stream",
        uri: asset.uri,
        byteSize,
        cleanup: () => safeDeleteUri(fileSystem, asset.uri),
      };
    },
  };
}

function buildVoiceAdapter(
  isAvailable: boolean,
  getDeps: () => Promise<ExpoMediaRuntimeDeps | null>,
): CaptureVoiceAdapter {
  if (!isAvailable) {
    return EMPTY_VOICE_ADAPTER;
  }

  return {
    isAvailable: true,
    startRecording: async (): Promise<NativeVoiceRecording | null> => {
      const deps = await getDeps();
      const audio = deps?.audio;
      const fileSystem = deps?.fileSystem;
      if (
        !audio ||
        !audio.AudioModule?.AudioRecorder ||
        typeof audio.requestRecordingPermissionsAsync !== "function" ||
        !fileSystem
      ) {
        return null;
      }
      const perm = await audio.requestRecordingPermissionsAsync();
      if (!perm.granted) {
        throw new CaptureMicrophonePermissionDeniedError();
      }
      await audio.setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
      });
      const recorder = new audio.AudioModule.AudioRecorder(audio.RecordingPresets.HIGH_QUALITY);
      try {
        await recorder.prepareToRecordAsync();
        recorder.record();
      } catch (error) {
        await audio.setAudioModeAsync({ allowsRecording: false }).catch((resetErr) => {
          console.warn("[capture-media] audio mode reset failed on prepare error", resetErr);
        });
        throw error;
      }

      let settled = false;
      const finishSession = async (): Promise<void> => {
        await audio.setAudioModeAsync({ allowsRecording: false }).catch((resetErr) => {
          console.warn("[capture-media] audio mode reset failed", resetErr);
        });
      };

      return {
        stop: async (): Promise<NativeMediaAsset | null> => {
          if (settled) return null;
          settled = true;
          try {
            await recorder.stop();
            const rawUri = recorder.uri;
            if (!rawUri) return null;
            const rawSize = readFileByteSize(fileSystem, rawUri);
            if (rawSize > MAX_CAPTURE_MEDIA_BYTES) {
              safeDeleteUri(fileSystem, rawUri);
              throw new CaptureMediaTooLargeError(rawSize);
            }
            const persisted = await persistVoiceRecordingToSandbox(fileSystem, rawUri);
            return {
              filename: persisted.filename,
              mimeType: "audio/mp4",
              uri: persisted.uri,
              persistedUri: persisted.uri,
              byteSize: persisted.byteSize,
              cleanup: () => safeDeleteUri(fileSystem, persisted.uri),
            };
          } finally {
            await finishSession();
          }
        },
        cancel: async (): Promise<void> => {
          if (settled) return;
          settled = true;
          try {
            await recorder.stop().catch((stopErr) => {
              console.warn("[capture-media] recorder.stop failed during cancel", stopErr);
            });
            safeDeleteUri(fileSystem, recorder.uri);
          } finally {
            await finishSession();
          }
        },
      };
    },
  };
}

function buildExpoCaptureMediaAdapterFromDeps(deps: ExpoMediaRuntimeDeps | null): CaptureMediaAdapter {
  if (!deps) {
    return createUnavailableCaptureMediaAdapter();
  }
  const getDeps = () => Promise.resolve(deps);
  const photoOk = Boolean(
    deps.fileSystem &&
      deps.imagePicker &&
      typeof deps.imagePicker.launchImageLibraryAsync === "function" &&
      deps.imageManipulator &&
      typeof deps.imageManipulator.ImageManipulator?.manipulate === "function",
  );
  const fileOk = Boolean(
    deps.fileSystem &&
      deps.documentPicker &&
      typeof deps.documentPicker.getDocumentAsync === "function",
  );
  const voiceOk = Boolean(
    deps.fileSystem &&
      deps.audio &&
      deps.audio.AudioModule?.AudioRecorder &&
      typeof deps.audio.requestRecordingPermissionsAsync === "function",
  );
  return {
    photo: buildPhotoAdapter(photoOk, getDeps),
    file: buildFileAdapter(fileOk, getDeps),
    voice: buildVoiceAdapter(voiceOk, getDeps),
  };
}

function buildLazyExpoCaptureMediaAdapter(): CaptureMediaAdapter {
  const avail = resolveExpoAvailability();
  if (!avail.fileSystem || (!avail.imagePicker && !avail.documentPicker && !avail.audio)) {
    return createUnavailableCaptureMediaAdapter();
  }
  return {
    photo: buildPhotoAdapter(avail.imagePicker && avail.imageManipulator, loadExpoMediaDeps),
    file: buildFileAdapter(avail.documentPicker, loadExpoMediaDeps),
    voice: buildVoiceAdapter(avail.audio, loadExpoMediaDeps),
  };
}

/** Clears the cached default capture media adapter and resolved Expo module handles. */
export function resetCaptureMediaAdapterCache(): void {
  cachedDefaultAdapter = undefined;
  cachedExpoDeps = undefined;
  cachedExpoAvailability = undefined;
}

/**
 * Resolves the capture media adapter backed by official Expo SDK 58 MIT modules
 * (`expo-image-picker`, `expo-image-manipulator`, `expo-document-picker`, `expo-audio`,
 * `expo-file-system`), degrading deterministically to unavailable in headless Bun or web runtimes.
 */
export function resolveCaptureMediaAdapter(
  injected?: Partial<CaptureMediaAdapter> | null,
  options?: { readonly expoDeps?: ExpoMediaRuntimeDeps | null | undefined },
): CaptureMediaAdapter {
  if (injected) {
    return {
      photo: injected.photo ?? EMPTY_PHOTO_ADAPTER,
      file: injected.file ?? EMPTY_FILE_ADAPTER,
      voice: injected.voice ?? EMPTY_VOICE_ADAPTER,
    };
  }
  if (options?.expoDeps !== undefined) {
    return buildExpoCaptureMediaAdapterFromDeps(options.expoDeps);
  }
  if (cachedDefaultAdapter !== undefined) return cachedDefaultAdapter;
  cachedDefaultAdapter = buildLazyExpoCaptureMediaAdapter();
  return cachedDefaultAdapter;
}
