import { Document, Packer, Paragraph, TextRun } from "docx";
import type { MarkdownToDocxOptions, DocxPackageOutput } from "@inkade/core";
import { stripMarkdownSpeakerNotes } from "@inkade/core/editor-lite";
import { toString as mdastToString } from "mdast-util-to-string";
import type { BlockContent, Root } from "mdast";
import { safeUnzipEntries } from "../safe-unzip.ts";
import { DOCX_MARKDOWN_PARSER } from "./constants.ts";
import { renderBlocks } from "./export-blocks.ts";
import { createDocxBuildState, type DocxDocChild } from "./export-state.ts";
import { buildDocxParagraphStyles, buildNumberingLevels } from "./export-styles.ts";

/**
 * Generates `.docx` archive bytes from Inkade Markdown via `docx` (MIT).
 */
export async function markdownToDocxBytes(options: MarkdownToDocxOptions): Promise<{
  readonly bytes: Uint8Array;
  readonly mediaCount: number;
  readonly hyperlinkCount: number;
}> {
  let cleanedMarkdown: string | null = stripMarkdownSpeakerNotes(options.markdown ?? "");
  let tree: Root | null = DOCX_MARKDOWN_PARSER.parse(cleanedMarkdown);
  cleanedMarkdown = null;
  const state = createDocxBuildState(options.media ?? []);

  let blocks: readonly BlockContent[] = tree.children.filter(
    (n) => n.type !== "yaml",
  ) as readonly BlockContent[];
  const trimmedTitle = options.title?.trim() ?? "";
  const children: DocxDocChild[] = [];

  if (trimmedTitle) {
    const firstBlock = blocks[0];
    const alreadyStartsWithSameH1 =
      firstBlock?.type === "heading" &&
      firstBlock.depth === 1 &&
      mdastToString(firstBlock).trim().toLowerCase() === trimmedTitle.toLowerCase();
    if (!alreadyStartsWithSameH1) {
      children.push(
        new Paragraph({
          style: "Title",
          children: [new TextRun(trimmedTitle)],
        }),
      );
    }
  }

  children.push(...renderBlocks(blocks, state));
  // Release intermediate mdast tree before Packer serializes the OOXML archive.
  blocks = [];
  tree = null;
  if (children.length === 0) {
    children.push(new Paragraph(""));
  }

  const doc = new Document({
    title: trimmedTitle || "Inkade Document",
    creator: options.creator?.trim() || "Inkade",
    styles: {
      default: {
        document: {
          run: {
            font: { ascii: "Calibri", hAnsi: "Calibri", eastAsia: "PingFang SC", cs: "Calibri" },
            size: 22,
            color: "18181B",
          },
          paragraph: {
            spacing: { after: 120, line: 276 },
          },
        },
      },
      paragraphStyles: buildDocxParagraphStyles(state.codeLanguages),
    },
    numbering: {
      config: [
        { reference: "inkade-ul", levels: buildNumberingLevels(false) },
        { reference: "inkade-ol", levels: buildNumberingLevels(true) },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size: { width: 11906, height: 16838 },
            margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 },
          },
        },
        children,
      },
    ],
  });

  const buffer = await Packer.toBuffer(doc);
  return {
    bytes: new Uint8Array(buffer),
    mediaCount: state.mediaCount,
    hyperlinkCount: state.hyperlinkCount,
  };
}

/**
 * Generates an unpacked OOXML `.docx` file map from Inkade Markdown via `docx` (MIT).
 */
export async function markdownToDocxFiles(
  options: MarkdownToDocxOptions,
): Promise<DocxPackageOutput> {
  const { bytes, mediaCount, hyperlinkCount } = await markdownToDocxBytes(options);
  return {
    files: Object.fromEntries(
      safeUnzipEntries(bytes, {
        maxEntries: 2000,
        maxTotalBytes: 50 * 1024 * 1024,
        archiveLabel: "DOCX",
      }).map((entry) => [entry.path, entry.bytes]),
    ),
    mediaCount,
    hyperlinkCount,
  };
}
