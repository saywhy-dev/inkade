import type { DocumentKind } from "./types/common.ts";
import { DOCUMENT_KINDS } from "./domain-constants-pure.ts";

export type DocumentContentEngine = "outline_nodes" | "markdown";
export type DocumentExportFormat = "markdown" | "html" | "docx";

export interface DocumentKindCapabilities {
  readonly kind: DocumentKind;
  readonly contentEngine: DocumentContentEngine;
  readonly supportsOutlineNodes: boolean;
  readonly supportsYjs: boolean;
  readonly supportsMarginalia: boolean;
  readonly supportsSplitToArticle: boolean;
  readonly supportsConvertToArticle: boolean;
  readonly supportsDirectMarkdownEdit: boolean;
  readonly exportFormats: readonly DocumentExportFormat[];
}

export const DOCUMENT_KIND_CAPABILITIES: Readonly<
  Record<DocumentKind, DocumentKindCapabilities>
> = {
  outline: {
    kind: DOCUMENT_KINDS.byKey.Outline,
    contentEngine: "outline_nodes",
    supportsOutlineNodes: true,
    supportsYjs: true,
    supportsMarginalia: false,
    supportsSplitToArticle: true,
    supportsConvertToArticle: false,
    supportsDirectMarkdownEdit: false,
    exportFormats: ["markdown", "html", "docx"],
  },
  article: {
    kind: DOCUMENT_KINDS.byKey.Article,
    contentEngine: "markdown",
    supportsOutlineNodes: false,
    supportsYjs: true,
    supportsMarginalia: true,
    supportsSplitToArticle: false,
    supportsConvertToArticle: false,
    supportsDirectMarkdownEdit: true,
    exportFormats: ["markdown", "html", "docx"],
  },
  clip: {
    kind: DOCUMENT_KINDS.byKey.Clip,
    contentEngine: "markdown",
    supportsOutlineNodes: false,
    supportsYjs: false,
    supportsMarginalia: true,
    supportsSplitToArticle: false,
    supportsConvertToArticle: true,
    supportsDirectMarkdownEdit: true,
    exportFormats: ["markdown", "html", "docx"],
  },
};

export function getDocumentKindCapabilities(kind: DocumentKind): DocumentKindCapabilities {
  return DOCUMENT_KIND_CAPABILITIES[kind];
}
