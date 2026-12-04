import { MAX_IMAGE_HEIGHT_PX, MAX_IMAGE_WIDTH_PX } from "./constants.ts";

export type RasterDocxImageType = "png" | "jpg" | "gif" | "bmp";

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] ?? 0) << 24) >>> 0) +
    ((bytes[offset + 1] ?? 0) << 16) +
    ((bytes[offset + 2] ?? 0) << 8) +
    (bytes[offset + 3] ?? 0)
  );
}

/** Reads intrinsic pixel dimensions from PNG / GIF / JPEG headers; 480×300 when unknown. */
export function getImageDimensionsPx(
  bytes: Uint8Array,
  mimeType: string,
): { readonly width: number; readonly height: number } {
  const png = readPngSize(bytes, mimeType);
  if (png) return png;
  const gif = readGifSize(bytes);
  if (gif) return gif;
  const jpeg = readJpegSize(bytes);
  if (jpeg) return jpeg;
  return { width: 480, height: 300 };
}

function readPngSize(
  bytes: Uint8Array,
  mimeType: string,
): { readonly width: number; readonly height: number } | null {
  const lowerMime = mimeType.toLowerCase();
  if (
    (lowerMime === "image/png" || bytes[0] === 0x89) &&
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const w = readUint32BE(bytes, 16);
    const h = readUint32BE(bytes, 20);
    if (w > 0 && h > 0) return { width: w, height: h };
  }
  return null;
}

function readGifSize(
  bytes: Uint8Array,
): { readonly width: number; readonly height: number } | null {
  if (
    bytes.byteLength >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    const w = readUint16LE(bytes, 6);
    const h = readUint16LE(bytes, 8);
    if (w > 0 && h > 0) return { width: w, height: h };
  }
  return null;
}

/** Walks JPEG segments until the SOF marker that carries the frame size. */
function readJpegSize(
  bytes: Uint8Array,
): { readonly width: number; readonly height: number } | null {
  if (!(bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8)) return null;
  let i = 2;
  while (i + 9 < bytes.byteLength) {
    if (bytes[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = bytes[i + 1] ?? 0;
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      marker === 0x00 ||
      (marker >= 0xd0 && marker <= 0xd7)
    ) {
      i += 2;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xc3) {
      const h = readUint16BE(bytes, i + 5);
      const w = readUint16BE(bytes, i + 7);
      if (w > 0 && h > 0) return { width: w, height: h };
      break;
    }
    const segLen = readUint16BE(bytes, i + 2);
    if (segLen < 2) break;
    i += 2 + segLen;
  }
  return null;
}

/** Keeps an image inside Word's printable page box while preserving its aspect ratio. */
export function clampImageTransformationPx(
  widthPx: number,
  heightPx: number,
): { readonly width: number; readonly height: number } {
  let width = Math.max(1, Math.round(widthPx));
  let height = Math.max(1, Math.round(heightPx));
  if (width > MAX_IMAGE_WIDTH_PX) {
    const ratio = MAX_IMAGE_WIDTH_PX / width;
    width = MAX_IMAGE_WIDTH_PX;
    height = Math.max(1, Math.round(height * ratio));
  }
  if (height > MAX_IMAGE_HEIGHT_PX) {
    const ratio = MAX_IMAGE_HEIGHT_PX / height;
    height = MAX_IMAGE_HEIGHT_PX;
    width = Math.max(1, Math.round(width * ratio));
  }
  return { width, height };
}

export function toDocxRasterImageType(mimeType: string): RasterDocxImageType | null {
  const lower = mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  switch (lower) {
    case "image/png":
      return "png";
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/bmp":
      return "bmp";
    default:
      return null;
  }
}

/** Sniffs the image mime type from magic bytes, then falls back to the archive extension. */
export function guessImageMimeFromArchivePath(archivePath: string, bytes?: Uint8Array): string {
  if (bytes && bytes.byteLength >= 8) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return "image/png";
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
      return "image/gif";
    }
    if (
      bytes.byteLength >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return "image/webp";
    }
  }
  const lower = archivePath.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".gif")) return "image/gif";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  return "application/octet-stream";
}
