import { z } from "zod";
import {
  documentIdSchema,
  outlineNodeIdSchema,
  type AttachmentId,
  type DocumentAssetId,
  type DocumentId,
  type WorkspaceId,
} from "../ids.ts";
import { highlightColorSchema, localeSchema } from "./common.ts";
import type { DocumentRecord } from "./document.ts";
import type { OutlineNode } from "./outline.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const ASSET_KINDS = /*#__PURE__*/ defineLiteralSet(["pdf", "audio"]);
export type AssetKind = (typeof ASSET_KINDS.values)[number];
export const assetKindSchema = z.enum(ASSET_KINDS.values);

export const pdfRectSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});
export type PdfRect = z.infer<typeof pdfRectSchema>;

export const pdfAnnotationSchema = z.object({
  id: z.string().trim().min(1).max(80),
  page: z.number().int().min(1).max(10000),
  rects: z.array(pdfRectSchema).min(1).max(50),
  quote: z.string().trim().min(1).max(8000),
  color: highlightColorSchema.default("amber"),
  noteNodeId: outlineNodeIdSchema.nullable().optional(),
  noteDocumentId: documentIdSchema.nullable().optional(),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type PdfAnnotation = z.infer<typeof pdfAnnotationSchema>;
export const pdfAnnotationArraySchema = z.array(pdfAnnotationSchema);

export const pdfExtractedPageSchema = z.object({
  page: z.number().int().min(1),
  text: z.string(),
});
export const pdfExtractedPageArraySchema = z.array(pdfExtractedPageSchema);

export const createPdfAnnotationInputSchema = z.object({
  page: z.number().int().min(1).max(10000),
  rects: z.array(pdfRectSchema).min(1).max(50),
  quote: z.string().trim().min(1).max(8000),
  color: highlightColorSchema.default("amber"),
  createCompanionNode: z.boolean().default(true),
  parentNodeId: outlineNodeIdSchema.nullable().optional(),
});
export type CreatePdfAnnotationInput = z.input<typeof createPdfAnnotationInputSchema>;
export type ParsedCreatePdfAnnotationInput = z.infer<typeof createPdfAnnotationInputSchema>;

export const updatePdfAnnotationInputSchema = z.object({
  color: highlightColorSchema.optional(),
  quote: z.string().trim().min(1).max(8000).optional(),
  noteNodeId: outlineNodeIdSchema.nullable().optional(),
});
export type UpdatePdfAnnotationInput = z.infer<typeof updatePdfAnnotationInputSchema>;

export const pdfDistillPageInputSchema = z.object({
  page: z.number().int().min(1).max(10000),
  prompt: z.string().trim().max(1000).optional(),
  targetLanguage: localeSchema.optional(),
});
export type PdfDistillPageInput = z.input<typeof pdfDistillPageInputSchema>;

export interface PdfExtractedPage {
  readonly page: number;
  readonly text: string;
}

export interface DocumentAsset {
  readonly id: DocumentAssetId;
  readonly workspaceId: WorkspaceId;
  readonly attachmentId: AttachmentId;
  readonly companionDocumentId: DocumentId | null;
  readonly assetKind: AssetKind;
  readonly pageCount: number;
  readonly annotations: readonly PdfAnnotation[];
  readonly extractedPages?: readonly PdfExtractedPage[] | undefined;
  readonly filename?: string | undefined;
  readonly mimeType?: string | undefined;
  readonly byteSize?: number | undefined;
  readonly downloadUrl?: string | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface UploadPdfWorkspaceResult {
  readonly asset: DocumentAsset;
  readonly document: DocumentRecord;
  readonly nodes: readonly OutlineNode[];
  readonly downloadUrl: string;
}

export interface PdfAnnotationMutationResult {
  readonly asset: DocumentAsset;
  readonly annotation: PdfAnnotation;
  readonly createdNode?: OutlineNode | null | undefined;
}

export interface PdfDistillPageResult {
  readonly assetId: DocumentAssetId;
  readonly page: number;
  readonly summaryMarkdown: string;
  readonly createdNode: OutlineNode;
  readonly usedFallback: boolean;
}

export interface ParsedPdfCitationUri {
  readonly docId: DocumentId;
  readonly page: number;
  readonly rect: PdfRect | null;
}
