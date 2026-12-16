import { saveBlob } from "@inkade/ui";

/**
 * Downloads binary payloads via `@inkade/ui`'s `saveBlob` helper after creating a clean byte copy.
 */
export function downloadBinaryFile(
  bytes: Uint8Array | ArrayBuffer,
  filename: string,
  mimeType = "application/octet-stream",
): void {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  saveBlob(new Blob([copy], { type: mimeType }), filename);
}
