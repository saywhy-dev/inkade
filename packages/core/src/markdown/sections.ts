import GithubSlugger from "github-slugger";
import type { Root } from "mdast";
import { toString as mdastToString } from "mdast-util-to-string";
import { InkadeError } from "../errors.ts";
import type { SectionPatchMode, TocEntry } from "../types/index.ts";
import { parseAst } from "./ast.ts";
import { PATCH_MODES } from "../domain-constants-pure.ts";

export interface InternalSectionEntry extends TocEntry {
  readonly slugPath: readonly string[];
  readonly headingEndOffset: number;
}

/**
 * Builds a flat hierarchical section index from a parsed mdast tree in O(H) time.
 */
export function buildSectionIndexFromTree(
  tree: Root,
  markdownLength: number,
): InternalSectionEntry[] {
  const slugger = new GithubSlugger();
  const entries: Array<{
    depth: number;
    text: string;
    slug: string;
    path: string[];
    slugPath: string[];
    startOffset: number;
    headingEndOffset: number;
    endOffset: number;
  }> = [];
  const stack: Array<{ depth: number; entryIdx: number }> = [];

  for (const child of tree.children) {
    if (child.type !== "heading") continue;
    const text = mdastToString(child).trim();
    const slug = slugger.slug(text || "section");
    const startOffset = child.position?.start.offset ?? 0;
    const headingEndOffset = child.position?.end.offset ?? startOffset;

    while (stack.length > 0) {
      const top = stack.at(-1);
      if (!top || (entries[top.entryIdx]?.depth ?? 0) < child.depth) break;
      const closed = stack.pop();
      if (closed) {
        const closedEntry = entries[closed.entryIdx];
        if (closedEntry) {
          closedEntry.endOffset = startOffset;
        }
      }
    }

    const top = stack.at(-1);
    const parent = top ? entries[top.entryIdx] : undefined;
    const path = parent ? [...parent.path, text] : [text];
    const slugPath = parent ? [...parent.slugPath, slug] : [slug];

    const entryIdx = entries.length;
    entries.push({
      depth: child.depth,
      text,
      slug,
      path,
      slugPath,
      startOffset,
      headingEndOffset,
      endOffset: markdownLength,
    });
    stack.push({ depth: child.depth, entryIdx });
  }

  return entries;
}

function buildSectionIndex(markdown: string): InternalSectionEntry[] {
  const tree = parseAst(markdown);
  return buildSectionIndexFromTree(tree, markdown.length);
}

/**
 * Extracts a hierarchical Table of Contents using the remark AST (code blocks ignored).
 */
export function extractToc(markdown: string): TocEntry[] {
  return buildSectionIndex(markdown).map(
    ({ depth, text, slug, path, startOffset, endOffset }) => ({
      depth,
      text,
      slug,
      path,
      startOffset,
      endOffset,
    }),
  );
}

function normalizeHeadingSegments(headingPath: string | readonly string[]): string[] {
  const raw =
    typeof headingPath === "string"
      ? headingPath.split(">").map((part) => part.trim())
      : headingPath.map((part) => part.trim());
  const segments = raw.filter((part) => part.length > 0);
  if (segments.length === 0) {
    throw new InkadeError("VALIDATION_ERROR", "headingPath must not be empty");
  }
  return segments;
}

function segmentMatches(entryText: string, entrySlug: string, query: string): boolean {
  const qLower = query.toLowerCase();
  return entryText.toLowerCase() === qLower || entrySlug.toLowerCase() === qLower;
}

function findMatchingSection(
  sections: readonly InternalSectionEntry[],
  segments: readonly string[],
): InternalSectionEntry | undefined {
  if (segments.length === 1) {
    const query = segments[0] ?? "";
    return sections.find((entry) => segmentMatches(entry.text, entry.slug, query));
  }

  const exact = sections.find((entry) => {
    if (entry.path.length !== segments.length) return false;
    return segments.every((seg, idx) =>
      segmentMatches(entry.path[idx] ?? "", entry.slugPath[idx] ?? "", seg),
    );
  });
  if (exact) return exact;

  // Suffix match allows targeting e.g. ["Research", "Findings"] when nested under document H1.
  return sections.find((entry) => {
    if (entry.path.length < segments.length) return false;
    const offset = entry.path.length - segments.length;
    return segments.every((seg, idx) =>
      segmentMatches(
        entry.path[offset + idx] ?? "",
        entry.slugPath[offset + idx] ?? "",
        seg,
      ),
    );
  });
}

function insertMissingSection(
  markdown: string,
  sections: readonly InternalSectionEntry[],
  segments: readonly string[],
  content: string,
): string {
  const body = content.trim();
  const newTitle = segments[segments.length - 1] ?? "Section";

  if (segments.length > 1) {
    const parent = findMatchingSection(sections, segments.slice(0, -1));
    if (parent) {
      const depth = Math.min(parent.depth + 1, 6);
      const headingLine = `${"#".repeat(depth)} ${newTitle}`;
      const newSection = body ? `${headingLine}\n\n${body}` : headingLine;
      const beforeParentEnd = markdown.slice(0, parent.endOffset).replace(/\s+$/, "");
      const afterParentEnd = markdown.slice(parent.endOffset);
      const prefixSep = beforeParentEnd.length > 0 ? "\n\n" : "";
      const suffixSep = afterParentEnd.length > 0 ? "\n\n" : markdown.endsWith("\n") ? "\n" : "";
      return `${beforeParentEnd}${prefixSep}${newSection}${suffixSep}${afterParentEnd}`;
    }
  }

  const hasH1 = sections.some((s) => s.depth === 1);
  const depth = Math.min(segments.length === 1 && hasH1 ? 2 : segments.length, 6);
  const headingLine = `${"#".repeat(depth)} ${newTitle}`;
  const newSection = body ? `${headingLine}\n\n${body}` : headingLine;
  const trimmedDoc = markdown.replace(/\s+$/, "");
  const trailing = markdown.endsWith("\n") ? "\n" : "";
  return trimmedDoc ? `${trimmedDoc}\n\n${newSection}${trailing}` : `${newSection}${trailing}`;
}

/**
 * Surgically replaces, appends, or prepends content inside a Markdown heading section
 * using AST byte offsets so all untouched sections remain byte-for-byte identical.
 */
export function patchMarkdownSection(
  markdown: string,
  headingPath: string | readonly string[],
  mode: SectionPatchMode,
  content: string,
  options?: { readonly createIfMissing?: boolean | undefined },
): string {
  const segments = normalizeHeadingSegments(headingPath);
  const sections = buildSectionIndex(markdown);
  const target = findMatchingSection(sections, segments);

  if (!target) {
    if (!options?.createIfMissing) {
      throw new InkadeError(
        "SECTION_NOT_FOUND",
        `Heading section "${segments.join(" > ")}" was not found`,
      );
    }
    return insertMissingSection(markdown, sections, segments, content);
  }

  const before = markdown.slice(0, target.startOffset);
  const headingLine = markdown.slice(target.startOffset, target.headingEndOffset);
  const existingBody = markdown.slice(target.headingEndOffset, target.endOffset).trim();
  const after = markdown.slice(target.endOffset);
  const incoming = content.trim();

  let nextBody = "";
  if (mode === PATCH_MODES.byKey.Replace) {
    nextBody = incoming;
  } else if (mode === PATCH_MODES.byKey.Append) {
    nextBody =
      existingBody && incoming
        ? `${existingBody}\n\n${incoming}`
        : existingBody || incoming;
  } else {
    nextBody =
      incoming && existingBody
        ? `${incoming}\n\n${existingBody}`
        : incoming || existingBody;
  }

  const sectionBlock = nextBody ? `${headingLine}\n\n${nextBody}` : headingLine;
  const separatorAfter = after.length > 0 ? "\n\n" : markdown.endsWith("\n") ? "\n" : "";
  return `${before}${sectionBlock}${separatorAfter}${after}`;
}
