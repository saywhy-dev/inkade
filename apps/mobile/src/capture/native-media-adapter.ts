import {
  decodeInkadeMediaBase64,
  resetInkadeMediaModuleCache,
  resolveInkadeMediaModule,
  type InkadeMediaNativeModule,
  type InkadeNativeMediaPayload,
} from "../../modules/inkade-media/index.ts";

export type CaptureMediaAction = "photo" | "file" | "voice";

export interface NativeMediaAsset {
  readonly filename: string;
  readonly mimeType: string;
  readonly data: Blob | Uint8Array;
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

/**
 * Deterministic unavailable fallback for headless Bun suites, offline web exports, and Expo
 * builds without native picker/recorder modules linked. Every method resolves `null` instead of
 * throwing, so callers can show localized feedback without importing native-only code.
 */
function createUnavailableCaptureMediaAdapter(): CaptureMediaAdapter {
  return {
    photo: EMPTY_PHOTO_ADAPTER,
    file: EMPTY_FILE_ADAPTER,
    voice: EMPTY_VOICE_ADAPTER,
  };
}

function decodeNativePayload(payload: InkadeNativeMediaPayload | null): NativeMediaAsset | null {
  if (!payload || !payload.dataBase64) return null;
  const data = decodeInkadeMediaBase64(payload.dataBase64);
  if (data.byteLength === 0) return null;
  return {
    filename: payload.filename,
    mimeType: payload.mimeType,
    data,
  };
}

function buildNativeCaptureMediaAdapter(
  nativeModule: InkadeMediaNativeModule | null,
): CaptureMediaAdapter {
  if (!nativeModule) {
    return createUnavailableCaptureMediaAdapter();
  }

  const photo: CapturePhotoAdapter =
    typeof nativeModule.pickPhotoAsync === "function" && nativeModule.isPhotoPickerSupported !== false
      ? {
          isAvailable: true,
          pickPhoto: async () => decodeNativePayload((await nativeModule.pickPhotoAsync?.()) ?? null),
        }
      : EMPTY_PHOTO_ADAPTER;

  const file: CaptureFileAdapter =
    typeof nativeModule.pickFileAsync === "function" && nativeModule.isFilePickerSupported !== false
      ? {
          isAvailable: true,
          pickFile: async () => decodeNativePayload((await nativeModule.pickFileAsync?.()) ?? null),
        }
      : EMPTY_FILE_ADAPTER;

  const voice: CaptureVoiceAdapter =
    typeof nativeModule.startVoiceRecordingAsync === "function" &&
    typeof nativeModule.stopVoiceRecordingAsync === "function" &&
    nativeModule.isVoiceRecorderSupported !== false
      ? {
          isAvailable: true,
          startRecording: async () => {
            const started = await nativeModule.startVoiceRecordingAsync?.();
            if (!started) return null;
            return {
              stop: async () =>
                decodeNativePayload((await nativeModule.stopVoiceRecordingAsync?.()) ?? null),
              cancel: async () => {
                await nativeModule.cancelVoiceRecordingAsync?.();
              },
            };
          },
        }
      : EMPTY_VOICE_ADAPTER;

  return { photo, file, voice };
}

/** Clears the cached default capture media adapter and underlying native module handle. */
export function resetCaptureMediaAdapterCache(): void {
  cachedDefaultAdapter = undefined;
  resetInkadeMediaModuleCache();
}

/**
 * Resolves the capture media adapter. Explicit injections win (for unit tests); otherwise
 * production hosts resolve the local `InkadeMediaModule` Expo module (iOS PHPicker /
 * UIDocumentPicker / AVAudioRecorder and Android content pickers / MediaRecorder), degrading
 * deterministically to the unavailable fallback in headless Bun or web runtimes.
 */
export function resolveCaptureMediaAdapter(
  injected?: Partial<CaptureMediaAdapter> | null,
  options?: { readonly nativeModule?: InkadeMediaNativeModule | null | undefined },
): CaptureMediaAdapter {
  if (injected) {
    return {
      photo: injected.photo ?? EMPTY_PHOTO_ADAPTER,
      file: injected.file ?? EMPTY_FILE_ADAPTER,
      voice: injected.voice ?? EMPTY_VOICE_ADAPTER,
    };
  }
  if (options?.nativeModule !== undefined) {
    return buildNativeCaptureMediaAdapter(options.nativeModule);
  }
  if (cachedDefaultAdapter !== undefined) return cachedDefaultAdapter;
  cachedDefaultAdapter = buildNativeCaptureMediaAdapter(resolveInkadeMediaModule());
  return cachedDefaultAdapter;
}
