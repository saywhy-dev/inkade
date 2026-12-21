import type { Nodes, RootContent } from "mdast";
import { normalizeLineEndings } from "../text.ts";
import { parseAst } from "./ast.ts";

const SPEAKER_NOTES_COMMENT_REGEX = /<!--\s*notes\s*:([\s\S]*?)-->/gi;

function normalizeSpeakerNoteBody(rawBody: string): string {
  const normalized = normalizeLineEndings(rawBody);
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

export function extractAndStripSpeakerNotes(source: string): {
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

/** mdast positions are usually present on parsed nodes; fall back to the document bounds. */
export function slideNodeOffset(node: RootContent, edge: "start" | "end", fallback: number): number {
  return node.position?.[edge].offset ?? fallback;
}
