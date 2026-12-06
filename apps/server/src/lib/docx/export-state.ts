import type { DocxExportMediaAsset } from "@inkade/core";
import type { ISectionOptions } from "docx";
import { buildAttachmentDownloadUrl, parseAttachmentDownloadUrl } from "../internal-asset-urls.ts";
import { toDocxRasterImageType, type RasterDocxImageType } from "./images.ts";

export type DocxDocChild = NonNullable<ISectionOptions["children"]>[number];

export interface InlineStyle {
  readonly bold?: boolean | undefined;
  readonly italic?: boolean | undefined;
  readonly strike?: boolean | undefined;
  readonly code?: boolean | undefined;
  readonly color?: string | undefined;
}

/** Accumulators for one export run: media lookup, code-style ids and the counters reported back. */
export interface DocxBuildState {
  readonly mediaByLookupKey: ReadonlyMap<string, DocxExportMediaAsset>;
  readonly embeddedKeys: Set<string>;
  readonly codeLanguages: Map<string, string>;
  mediaCount: number;
  hyperlinkCount: number;
}

/** Attachment URLs are stored with query strings/signatures; match them on the stable path only. */
export function normalizeMediaLookupKey(url: string): string {
  const trimmed = url.trim();
  const attId = parseAttachmentDownloadUrl(trimmed);
  return attId ? buildAttachmentDownloadUrl(attId) : trimmed;
}

export function createDocxBuildState(
  media: readonly DocxExportMediaAsset[] = [],
): DocxBuildState {
  const mediaByLookupKey = new Map<string, DocxExportMediaAsset>();
  for (const item of media) {
    mediaByLookupKey.set(item.url.trim(), item);
    mediaByLookupKey.set(normalizeMediaLookupKey(item.url), item);
  }
  return {
    mediaByLookupKey,
    embeddedKeys: new Set(),
    codeLanguages: new Map(),
    mediaCount: 0,
    hyperlinkCount: 0,
  };
}

/** Registers a per-language paragraph style so fenced code keeps its language label. */
export function registerCodeStyleId(
  state: DocxBuildState,
  rawLang: string | null | undefined,
): string {
  const lang = (rawLang ?? "").trim();
  if (!lang) return "Code";
  const safeSlug = lang.replace(/[^a-zA-Z0-9_-]/g, "_") || "plain";
  let candidate = `InkadeCode_${safeSlug}`;
  let suffix = 2;
  while (state.codeLanguages.has(candidate) && state.codeLanguages.get(candidate) !== lang) {
    candidate = `InkadeCode_${safeSlug}_${suffix}`;
    suffix += 1;
  }
  state.codeLanguages.set(candidate, lang);
  return candidate;
}

/** Resolves an image URL to an embeddable raster asset, counting each distinct media once. */
export function resolveMediaAsset(
  state: DocxBuildState,
  rawUrl: string,
): { readonly asset: DocxExportMediaAsset; readonly imageType: RasterDocxImageType } | null {
  const key = normalizeMediaLookupKey(rawUrl);
  const asset = state.mediaByLookupKey.get(rawUrl.trim()) ?? state.mediaByLookupKey.get(key);
  if (!asset || asset.bytes.byteLength === 0) return null;
  const imageType = toDocxRasterImageType(asset.mimeType);
  if (!imageType) return null;
  if (!state.embeddedKeys.has(key)) {
    state.embeddedKeys.add(key);
    state.mediaCount += 1;
  }
  return { asset, imageType };
}
