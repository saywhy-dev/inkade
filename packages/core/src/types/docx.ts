export const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export interface DocxExportMediaAsset {
  readonly url: string;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly filename?: string | undefined;
}

export interface MarkdownToDocxOptions {
  readonly title?: string | undefined;
  readonly markdown: string;
  readonly creator?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly media?: readonly DocxExportMediaAsset[] | undefined;
}

export interface DocxPackageOutput {
  readonly files: Readonly<Record<string, Uint8Array>>;
  readonly mediaCount: number;
  readonly hyperlinkCount: number;
}

export interface DocxExtractedImage {
  readonly archivePath: string;
  readonly placeholderUrl: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface ParsedDocxDocument {
  readonly title: string;
  readonly markdown: string;
  readonly images: readonly DocxExtractedImage[];
  readonly warnings: readonly string[];
}
