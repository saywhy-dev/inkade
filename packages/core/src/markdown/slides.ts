import type { RootContent } from "mdast";
import { toString as mdastToString } from "mdast-util-to-string";
import { parseMarkdownWithFrontmatter } from "../frontmatter.ts";
import { truncateText } from "../text.ts";
import { parseAst } from "./ast.ts";
import { markdownToPlainText } from "./parse-once.ts";
import {
  extractAndStripSpeakerNotes,
  slideNodeOffset as nodeOffset,
  stripMarkdownSpeakerNotes,
} from "./speaker-notes.ts";

export { stripMarkdownSpeakerNotes };

export interface MarkdownPresentationSlide {
  readonly index: number;
  readonly title: string;
  readonly markdown: string;
  readonly speakerNotes: string;
}

export interface SplitMarkdownSlidesResult {
  readonly slides: readonly MarkdownPresentationSlide[];
}

function extractFirstHeadingText(markdown: string): string {
  if (!markdown.trim()) return "";
  const tree = parseAst(markdown);
  for (const child of tree.children) {
    if (child.type === "heading") {
      return mdastToString(child).trim();
    }
  }
  return "";
}

function startsWithH1(markdown: string): boolean {
  if (!markdown.trim()) return false;
  const tree = parseAst(markdown);
  const first = tree.children.find((n) => n.type !== "yaml");
  return Boolean(first && first.type === "heading" && first.depth === 1);
}

function extractFirstPlainLine(markdown: string): string {
  const plain = markdownToPlainText(markdown);
  const firstLine = plain.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() ?? "";
  return truncateText(firstLine, 72);
}

function extractBodyAndFrontmatterTitle(
  markdown: string,
  documentTitle?: string,
): { readonly body: string; readonly effectiveTitle: string } {
  const parsed = parseMarkdownWithFrontmatter(markdown);
  const rawTitle = parsed.frontmatter.title;
  const fmTitle = typeof rawTitle === "string" ? rawTitle.trim() : "";

  return {
    body: parsed.bodyMarkdown,
    effectiveTitle: (documentTitle ?? "").trim() || fmTitle,
  };
}

function splitSlidesByThematicBreaks(
  body: string,
  thematicBreaks: readonly RootContent[],
  effectiveTitle: string,
): SplitMarkdownSlidesResult {
  const rawChunks: string[] = [];
  let cursor = 0;
  for (const br of thematicBreaks) {
    const start = nodeOffset(br, "start", cursor);
    const end = nodeOffset(br, "end", start);
    rawChunks.push(body.slice(cursor, start));
    cursor = end;
  }
  rawChunks.push(body.slice(cursor));

  const slides: MarkdownPresentationSlide[] = [];
  for (const rawChunk of rawChunks) {
    const cleaned = extractAndStripSpeakerNotes(rawChunk);
    if (!cleaned.markdown && !cleaned.speakerNotes) continue;
    const idx = slides.length;
    const slideTitle =
      extractFirstHeadingText(cleaned.markdown) ||
      (idx === 0 && effectiveTitle ? effectiveTitle : "") ||
      extractFirstPlainLine(cleaned.markdown) ||
      `Slide ${idx + 1}`;
    slides.push({
      index: idx,
      title: slideTitle,
      markdown: cleaned.markdown,
      speakerNotes: cleaned.speakerNotes,
    });
  }

  if (slides.length === 0 && effectiveTitle) {
    return {
      slides: [
        {
          index: 0,
          title: effectiveTitle,
          markdown: `# ${effectiveTitle}`,
          speakerNotes: "",
        },
      ],
    };
  }
  return { slides };
}

function splitSlidesByH2Headings(
  body: string,
  h2Nodes: readonly RootContent[],
  effectiveTitle: string,
): SplitMarkdownSlidesResult {
  const slides: MarkdownPresentationSlide[] = [];
  const firstH2 = h2Nodes[0];
  if (!firstH2) return { slides: [] };
  const firstH2Start = nodeOffset(firstH2, "start", 0);
  const coverCleaned = extractAndStripSpeakerNotes(body.slice(0, firstH2Start));
  let coverMarkdown = coverCleaned.markdown;

  if (effectiveTitle && !startsWithH1(coverMarkdown)) {
    coverMarkdown = coverMarkdown
      ? `# ${effectiveTitle}\n\n${coverMarkdown}`
      : `# ${effectiveTitle}`;
  }

  if (coverMarkdown || coverCleaned.speakerNotes) {
    const coverTitle =
      extractFirstHeadingText(coverMarkdown) ||
      effectiveTitle ||
      extractFirstPlainLine(coverMarkdown) ||
      "Cover";
    slides.push({
      index: 0,
      title: coverTitle,
      markdown: coverMarkdown,
      speakerNotes: coverCleaned.speakerNotes,
    });
  }

  for (const [i, h2] of h2Nodes.entries()) {
    const start = nodeOffset(h2, "start", body.length);
    const nextH2 = h2Nodes[i + 1];
    const end = nextH2 ? nodeOffset(nextH2, "start", body.length) : body.length;
    const sectionCleaned = extractAndStripSpeakerNotes(body.slice(start, end));
    const sectionTitle =
      mdastToString(h2).trim() ||
      extractFirstHeadingText(sectionCleaned.markdown) ||
      `Slide ${slides.length + 1}`;
    slides.push({
      index: slides.length,
      title: sectionTitle,
      markdown: sectionCleaned.markdown,
      speakerNotes: sectionCleaned.speakerNotes,
    });
  }

  return { slides };
}

/**
 * Splits a Markdown report into presentation slides:
 * 1) Extracts and strips `<!-- notes: ... -->` HTML comments into `speakerNotes`.
 * 2) Splits by top-level `---` (`thematicBreak`) AST nodes when present (never splitting inside code blocks).
 * 3) Otherwise splits by top-level `## ` headings, generating a title cover frame at index 0.
 */
export function splitMarkdownIntoSlides(
  markdown: string,
  documentTitle?: string,
): SplitMarkdownSlidesResult {
  const safe = typeof markdown === "string" ? markdown : "";
  const { body, effectiveTitle } = extractBodyAndFrontmatterTitle(safe, documentTitle);
  const bodyTree = parseAst(body);

  const thematicBreaks = bodyTree.children.filter(
    (n) =>
      n.type === "thematicBreak" &&
      n.position?.start.offset !== undefined &&
      n.position?.end.offset !== undefined,
  );
  if (thematicBreaks.length > 0) {
    return splitSlidesByThematicBreaks(body, thematicBreaks, effectiveTitle);
  }

  const h2Nodes = bodyTree.children.filter(
    (n) =>
      n.type === "heading" &&
      n.depth === 2 &&
      n.position?.start.offset !== undefined,
  );
  if (h2Nodes.length > 0) {
    return splitSlidesByH2Headings(body, h2Nodes, effectiveTitle);
  }

  const singleCleaned = extractAndStripSpeakerNotes(body);
  let singleMarkdown = singleCleaned.markdown;
  if (!singleMarkdown && !singleCleaned.speakerNotes && !effectiveTitle) {
    return { slides: [] };
  }
  if (effectiveTitle && !startsWithH1(singleMarkdown)) {
    singleMarkdown = singleMarkdown ? `# ${effectiveTitle}\n\n${singleMarkdown}` : `# ${effectiveTitle}`;
  }
  const singleTitle =
    extractFirstHeadingText(singleMarkdown) ||
    effectiveTitle ||
    extractFirstPlainLine(singleMarkdown) ||
    "Slide 1";

  return {
    slides: [
      {
        index: 0,
        title: singleTitle,
        markdown: singleMarkdown,
        speakerNotes: singleCleaned.speakerNotes,
      },
    ],
  };
}
