import { XMLParser } from "fast-xml-parser";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";

export const textDecoder = new TextDecoder("utf-8", { fatal: false });
export const EMU_PER_PX = 9525;
export const MAX_IMAGE_WIDTH_PX = Math.floor(5_715_000 / EMU_PER_PX);
export const MAX_IMAGE_HEIGHT_PX = Math.floor(7_200_000 / EMU_PER_PX);
export const MONOSPACE_FONT_PATTERN =
  /(?:consolas|courier|menlo|monaco|fira\s*code|jetbrains|monospace|source\s*code)/i;

/** `preserveOrder` parser: OOXML element order is meaningful for paragraphs and runs. */
export const DOCX_XML_PARSER = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  preserveOrder: true,
  trimValues: false,
  parseTagValue: false,
  processEntities: true,
});

/** Markdown → mdast parser shared by export and artifact-fallback rendering. */
export const DOCX_MARKDOWN_PARSER = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ["yaml"])
  .use(remarkGfm);
