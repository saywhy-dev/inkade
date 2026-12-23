import {
  CAPTURE_SOURCE_DESCRIPTORS,
  CAPTURE_SOURCES,
  buildCaptureSourceMeta,
  isSafeCaptureOriginUrl,
  isValidCaptureClient,
  type CaptureSource,
  type CaptureSourceMetadata,
  type MobileCaptureSource,
} from "@inkade/core";
import { Platform } from "react-native";
import type { CaptureIncomingParams } from "../lib/capture-intent.ts";

interface MobileCaptureSourceOptions {
  readonly isShareCapture?: boolean | undefined;
  readonly hasPhotoAttachments?: boolean | undefined;
  readonly rawOriginUrl?: string | null | undefined;
  readonly captureClient?: string | undefined;
  readonly forceSource?: MobileCaptureSource | undefined;
}

function resolveMobileCaptureSource(options: {
  readonly isShareCapture?: boolean | undefined;
  readonly hasPhotoAttachments?: boolean | undefined;
  readonly forceSource?: MobileCaptureSource | undefined;
}): MobileCaptureSource {
  if (options.forceSource) return options.forceSource;
  if (options.hasPhotoAttachments) return CAPTURE_SOURCES.byKey.MobilePhoto;
  if (options.isShareCapture) return CAPTURE_SOURCES.byKey.MobileShare;
  return CAPTURE_SOURCES.byKey.MobileQuick;
}

function resolveSafeCaptureOriginUrl(
  rawUrl: string | null | undefined,
  source: CaptureSource,
): string | undefined {
  if (!CAPTURE_SOURCE_DESCRIPTORS[source].supportsOriginUrl) return undefined;
  if (typeof rawUrl !== "string") return undefined;
  const trimmed = rawUrl.trim();
  return isSafeCaptureOriginUrl(trimmed) ? trimmed : undefined;
}

export function isExternalShareCaptureParams(params: CaptureIncomingParams): boolean {
  return Boolean(
    params.url?.trim() ||
      params.text?.trim() ||
      params.title?.trim() ||
      params.shareHandle?.trim(),
  );
}

export function resolveMobileCaptureClient(platformOs: string = Platform.OS): string {
  const normalizedOs = platformOs.trim().toLowerCase();
  const candidate =
    normalizedOs.length > 0 ? `inkade-mobile/${normalizedOs}` : "inkade-mobile/mobile";
  return isValidCaptureClient(candidate) ? candidate : "inkade-mobile/mobile";
}

export function resolveMobileCaptureMetadata(
  options: MobileCaptureSourceOptions = {},
): CaptureSourceMetadata {
  const captureSource = resolveMobileCaptureSource(options);
  const captureClientRaw = options.captureClient?.trim();
  const captureClient =
    captureClientRaw && isValidCaptureClient(captureClientRaw)
      ? captureClientRaw
      : resolveMobileCaptureClient();
  const captureOriginUrl = resolveSafeCaptureOriginUrl(options.rawOriginUrl, captureSource);
  return {
    captureSource,
    captureClient,
    ...(captureOriginUrl ? { captureOriginUrl } : {}),
  };
}

export function buildMobileCaptureSourceMeta(
  options: MobileCaptureSourceOptions = {},
): Record<string, unknown> {
  return buildCaptureSourceMeta(resolveMobileCaptureMetadata(options));
}
