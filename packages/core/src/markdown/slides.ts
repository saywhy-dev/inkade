import type { Nodes, RootContent } from "mdast";
import { toString as mdastToString } from "mdast-util-to-string";
import { parse as parseYaml } from "yaml";
import { parseAst } from "./ast.ts";
import { markdownToPlainText } from "./parse-once.ts";

export interface MarkdownPresentationSlide {
  readonly index: number;
  readonly title: string;
  readonly markdown: string;
  readonly speakerNotes: string;
}

export interface SplitMarkdownSlidesResult {
  readonly slides: readonly MarkdownPresentationSlide[];
}

const SPEAKER_NOTES_COMMENT_REGEX = /<!--\s*notes\s*:([\s\S]*?)-->/gi;

function normalizeSpeakerNoteBody(rawBody: string): string {
  const normalized = rawBody.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  while (lines.length > 0 && lines[0]?.trim() === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === "") lines.pop();
  if (lines.length === 0) return "";
  let minIndent = Number.POSITIVE_INFINITY;
  for (const line of lines) {
    if (!line.trim()) continue;
    const match = /^([ \t]*)/.exec(line);
    const indentLen = match?.[1]?.length ?? 0;
    if (indentLen < minIndent) minIndent = indentLen;
  }
  const stripLen = Number.isFinite(minIndent) ? minIndent : 0;
  return lines
    .map((line) => (line.length >= stripLen ? line.slice(stripLen).trimEnd() : line.trimEnd()))
    .join("\n")
    .trim();
}

function buildCommentRemovalEdit(
  safe: string,
  start: number,
  end: number,
): { readonly start: number; readonly end: number; readonly replacement: string } {
  let lineStart = start;
  while (lineStart > 0 && (safe[lineStart - 1] === " " || safe[lineStart - 1] === "\t")) {
    lineStart -= 1;
  }
  const atLineStart = lineStart === 0 || safe[lineStart - 1] === "\n";

  let lineEnd = end;
  while (lineEnd < safe.length && (safe[lineEnd] === " " || safe[lineEnd] === "\t")) {
    lineEnd += 1;
  }
  const atLineEnd =
    lineEnd === safe.length || safe[lineEnd] === "\n" || safe.slice(lineEnd, lineEnd + 2) === "\r\n";

  if (!atLineStart || !atLineEnd) {
    const delEnd = safe[start - 1] === " " && safe[end] === " " ? end + 1 : end;
    return { start, end: delEnd, replacement: "" };
  }

  let delStart = lineStart;
  let delEnd = lineEnd;
  if (safe.slice(delEnd, delEnd + 2) === "\r\n") {
    delEnd += 2;
  } else if (safe[delEnd] === "\n") {
    delEnd += 1;
  }
  const precededByBlank =
    delStart === 0 ||
    safe.slice(Math.max(0, delStart - 2), delStart) === "\n\n" ||
    safe.slice(Math.max(0, delStart - 4), delStart) === "\r\n\r\n";
  const followedByNewline = safe[delEnd] === "\n" || safe.slice(delEnd, delEnd + 2) === "\r\n";
  if (precededByBlank && followedByNewline) {
    delEnd += safe.slice(delEnd, delEnd + 2) === "\r\n" ? 2 : 1;
  } else if (delEnd === safe.length) {
    while (delStart > 0 && (safe[delStart - 1] === "\n" || safe[delStart - 1] === "\r")) {
      delStart -= 1;
    }
  }
  return { start: delStart, end: delEnd, replacement: "" };
}

function extractAndStripSpeakerNotes(source: string): {
  readonly markdown: string;
  readonly speakerNotes: string;
} {
  const safe = typeof source === "string" ? source : "";
  if (!safe || !/<!--\s*notes\s*:/i.test(safe)) {
    return { markdown: safe.trim(), speakerNotes: "" };
  }

  const tree = parseAst(safe);
  const collectedNotes: string[] = [];
  const edits: Array<{ readonly start: number; readonly end: number; readonly replacement: string }> = [];

  function walk(node: Nodes): void {
    if (node.type === "code" || node.type === "inlineCode") return;
    if (node.type === "html" && typeof node.value === "string") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start !== undefined && end !== undefined) {
        const rawSlice = safe.slice(start, end);
        SPEAKER_NOTES_COMMENT_REGEX.lastIndex = 0;
        let hasNote = false;
        const stripped = rawSlice.replace(SPEAKER_NOTES_COMMENT_REGEX, (_full, body: string) => {
          hasNote = true;
          const cleanNote = normalizeSpeakerNoteBody(body);
          if (cleanNote) collectedNotes.push(cleanNote);
          return "";
        });

        if (hasNote) {
          edits.push(
            stripped.trim() === ""
              ? buildCommentRemovalEdit(safe, start, end)
              : { start, end, replacement: stripped.trim() },
          );
        }
      }
      return;
    }

    if ("children" in node && Array.isArray(node.children)) {
      for (const child of node.children) {
        walk(child);
      }
    }
  }

  walk(tree);

  if (edits.length === 0) {
    return { markdown: safe.trim(), speakerNotes: "" };
  }

  let output = safe;
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    output = `${output.slice(0, edit.start)}${edit.replacement}${output.slice(edit.end)}`;
  }

  return {
    markdown: output.trim(),
    speakerNotes: collectedNotes.join("\n\n"),
  };
}

/**
 * Strips presentation speaker note comments (`<!-- notes: ... -->`) outside code blocks
 * so normal article reading and HTML/DOCX exports do not leak private presenter notes.
 */
export function stripMarkdownSpeakerNotes(markdown: string): string {
  return extractAndStripSpeakerNotes(markdown).markdown;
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
  return firstLine.length > 72 ? `${firstLine.slice(0, 71)}…` : firstLine;
}

function extractBodyAndFrontmatterTitle(
  markdown: string,
  documentTitle?: string,
): { readonly body: string; readonly effectiveTitle: string } {
  const rawTree = parseAst(markdown);
  const firstNode = rawTree.children[0];
  let body = markdown;
  let fmTitle = "";

  if (firstNode && firstNode.type === "yaml" && firstNode.position?.end.offset !== undefined) {
    body = markdown.slice(firstNode.position.end.offset).replace(/^(?:\r?\n){1,2}/, "");
    try {
      const parsedFm: unknown = parseYaml(firstNode.value ?? "");
      if (parsedFm && typeof parsedFm === "object" && !Array.isArray(parsedFm)) {
        const rawTitle = (parsedFm as Record<string, unknown>).title;
        if (typeof rawTitle === "string") fmTitle = rawTitle.trim();
      }
    } catch {
      fmTitle = "";
    }
  }

  return {
    body,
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
    const start = br.position!.start.offset!;
    const end = br.position!.end.offset!;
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
  const firstH2Start = h2Nodes[0]!.position!.start.offset!;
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

  for (let i = 0; i < h2Nodes.length; i += 1) {
    const h2 = h2Nodes[i]!;
    const start = h2.position!.start.offset!;
    const end =
      i + 1 < h2Nodes.length ? h2Nodes[i + 1]!.position!.start.offset! : body.length;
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
