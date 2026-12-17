import { decodeBase64ToUint8Array } from "../inkade-offline-shell/index.ts";

export interface InkadeNativeMediaPayload {
  readonly filename: string;
  readonly mimeType: string;
  readonly dataBase64: string;
}

export interface InkadeMediaNativeModule {
  readonly isPhotoPickerSupported?: boolean | undefined;
  readonly isFilePickerSupported?: boolean | undefined;
  readonly isVoiceRecorderSupported?: boolean | undefined;
  pickPhotoAsync?(): Promise<InkadeNativeMediaPayload | null>;
  pickFileAsync?(): Promise<InkadeNativeMediaPayload | null>;
  startVoiceRecordingAsync?(): Promise<boolean>;
  stopVoiceRecordingAsync?(): Promise<InkadeNativeMediaPayload | null>;
  cancelVoiceRecordingAsync?(): Promise<void>;
}

interface ExpoRuntimeLike {
  readonly requireOptionalNativeModule?: <T>(name: string) => T | null;
}

let cachedMediaNativeModule: InkadeMediaNativeModule | null | undefined;

/** Clears the cached optional native media module handle (for tests). */
export function resetInkadeMediaModuleCache(): void {
  cachedMediaNativeModule = undefined;
}

/** Decodes a native base64 media payload into raw bytes. */
export function decodeInkadeMediaBase64(dataBase64: string): Uint8Array {
  return decodeBase64ToUint8Array(dataBase64);
}

/**
 * Resolves the local `InkadeMediaModule` Expo native module when running inside iOS/Android
 * (or a mocked Expo test host), returning `null` in headless Bun or web runtimes.
 */
export function resolveInkadeMediaModule(
  nativeModuleOverride?: InkadeMediaNativeModule | null,
): InkadeMediaNativeModule | null {
  if (nativeModuleOverride !== undefined) {
    return nativeModuleOverride;
  }
  if (cachedMediaNativeModule !== undefined) {
    return cachedMediaNativeModule;
  }
  try {
    // Metro requires a literal synchronous require() so non-RN runtimes fall back cleanly.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const expo = require("expo") as ExpoRuntimeLike;
    if (typeof expo?.requireOptionalNativeModule === "function") {
      cachedMediaNativeModule =
        expo.requireOptionalNativeModule<InkadeMediaNativeModule>("InkadeMediaModule") ?? null;
      return cachedMediaNativeModule;
    }
  } catch {
    // intentional-fallback: non-native test runtime lacks Expo native module registry.
  }
  cachedMediaNativeModule = null;
  return null;
}
