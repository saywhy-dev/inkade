import type { Nodes, Root } from "mdast";
import { diff3Merge } from "node-diff3";
import { parseDocument } from "yaml";
import { parseMarkdownWithFrontmatter } from "../frontmatter.ts";
import { parseAst } from "../markdown/ast.ts";
import { extractTypedFenceBlocks, INKADE_FENCE_LANGS, type InkadeFenceKind } from "../markdown/fence.ts";
import { normalizeLineEndings } from "../text.ts";
import type { MarkdownMerge3Result, MarkdownMergeConflictRegion } from "../types/sync.ts";
import { isPlainRecord } from "../utils/index.ts";

const FENCE_KINDS = Object.keys(INKADE_FENCE_LANGS) as readonly InkadeFenceKind[];

function splitMarkdownLines(value: string): string[] {
  if (value.length === 0) return [];
  return value.split("\n");
}

function detachTrailingNewlines(value: string): {
  readonly core: string;
  readonly trailingNewlines: number;
} {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 10) {
    end -= 1;
  }
  return {
    core: value.slice(0, end),
    trailingNewlines: value.length - end,
  };
}

function resolveMergedTrailingNewlines(
  ancestorTrailing: number,
  localTrailing: number,
  serverTrailing: number,
): number {
  if (localTrailing === serverTrailing) return serverTrailing;
  if (localTrailing === ancestorTrailing) return serverTrailing;
  if (serverTrailing === ancestorTrailing) {
    // TipTap serialization often strips a trailing `\n` without a user edit at EOF.
    return localTrailing === 0 && serverTrailing > 0 ? serverTrailing : localTrailing;
  }
  return Math.max(localTrailing, serverTrailing);
}

function formatWithTrailingNewlines(core: string, trailingNewlines: number): string {
  if (trailingNewlines <= 0) return core;
  return `${core}${"\n".repeat(trailingNewlines)}`;
}

function extractTypedFenceSignature(markdown: string): string {
  const blocks: Array<{ kind: InkadeFenceKind; rawFence: string }> = [];
  for (const kind of FENCE_KINDS) {
    const extracted = extractTypedFenceBlocks(markdown, kind, (ctx) => ({
      kind: ctx.kind,
      rawFence: ctx.rawFence,
    }));
    blocks.push(...extracted);
  }
  return JSON.stringify(blocks);
}

function hasUnclosedCodeFence(markdown: string): boolean {
  const lines = splitMarkdownLines(markdown);
  let activeFenceChar: "`" | "~" | null = null;
  let activeFenceLen = 0;

  for (const line of lines) {
    const openerMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!openerMatch?.[1]) {
      continue;
    }
    const marker = openerMatch[1];
    const rest = openerMatch[2] ?? "";
    const ch = marker[0] as "`" | "~";

    if (activeFenceChar === null) {
      // Backtick info strings cannot contain backticks per CommonMark.
      if (ch === "`" && rest.includes("`")) {
        continue;
      }
      activeFenceChar = ch;
      activeFenceLen = marker.length;
    } else if (
      ch === activeFenceChar &&
      marker.length >= activeFenceLen &&
      rest.trim().length === 0
    ) {
      activeFenceChar = null;
      activeFenceLen = 0;
    }
  }

  return activeFenceChar !== null;
}

function validateGfmTables(tree: Root): boolean {
  let valid = true;

  function walk(node: Nodes): void {
    if (!valid) return;
    if (node.type === "table") {
      const rows = node.children;
      if (rows.length === 0) {
        valid = false;
        return;
      }
      const expectedCols = rows[0]?.children.length ?? 0;
      if (expectedCols <= 0) {
        valid = false;
        return;
      }
      for (const row of rows) {
        if (row.children.length !== expectedCols) {
          valid = false;
          return;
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
  return valid;
}

function hasBrokenMarkdownTableLines(markdown: string): boolean {
  // Detect a GFM table header+separator followed by a pipe row whose column count disagrees
  // (remark-gfm pads/truncates cells silently in some cases, so check raw pipe row widths too).
  const lines = splitMarkdownLines(markdown);
  let activeFenceChar: "`" | "~" | null = null;
  let activeFenceLen = 0;

  const countPipeCells = (rawLine: string): number => {
    const trimmed = rawLine.trim().replace(/^\|/, "").replace(/\|$/, "");
    // Count unescaped pipe separators.
    let count = 1;
    for (let i = 0; i < trimmed.length; i += 1) {
      if (trimmed[i] === "|" && trimmed[i - 1] !== "\\") {
        count += 1;
      }
    }
    return count;
  };

  let inTableExpectedCols: number | null = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1];
      const ch = marker[0] as "`" | "~";
      const rest = fenceMatch[2] ?? "";
      if (activeFenceChar === null && !(ch === "`" && rest.includes("`"))) {
        activeFenceChar = ch;
        activeFenceLen = marker.length;
        inTableExpectedCols = null;
        continue;
      }
      if (ch === activeFenceChar && marker.length >= activeFenceLen && rest.trim() === "") {
        activeFenceChar = null;
        activeFenceLen = 0;
        continue;
      }
    }
    if (activeFenceChar !== null) continue;

    if (inTableExpectedCols !== null) {
      if (line.trim().length === 0 || !line.includes("|")) {
        inTableExpectedCols = null;
      } else if (countPipeCells(line) !== inTableExpectedCols) {
        return true;
      }
      continue;
    }

    const nextLine = lines[i + 1];
    if (
      nextLine !== undefined &&
      line.includes("|") &&
      /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(nextLine)
    ) {
      const headerCols = countPipeCells(line);
      const sepCols = countPipeCells(nextLine);
      if (headerCols !== sepCols) {
        return true;
      }
      inTableExpectedCols = headerCols;
      i += 1;
    }
  }

  return false;
}

function validateMarkdownAstIntegrity(markdown: string): boolean {
  if (hasUnclosedCodeFence(markdown)) {
    return false;
  }
  if (hasBrokenMarkdownTableLines(markdown)) {
    return false;
  }

  let tree: Root;
  try {
    tree = parseAst(markdown);
  } catch {
    // intentional-fallback: best-effort check failed; treat as false
    return false;
  }

  // Verify YAML frontmatter uniqueness & parse validity.
  let yamlNodeCount = 0;
  for (let i = 0; i < tree.children.length; i += 1) {
    const child = tree.children[i];
    if (child?.type === "yaml") {
      yamlNodeCount += 1;
      if (i !== 0 || yamlNodeCount > 1) {
        return false;
      }
      const doc = parseDocument(child.value ?? "");
      if (doc.errors.length > 0) {
        return false;
      }
      const parsed: unknown = doc.toJS();
      if (child.value.trim().length > 0 && !isPlainRecord(parsed)) {
        return false;
      }
    }
  }

  // Also reject a stray leading `---` that failed to close as valid frontmatter.
  if (markdown.startsWith("---\n") && yamlNodeCount === 0) {
    const rest = markdown.slice(4);
    if (!/\n---(?:\n|$)/.test(rest)) {
      return false;
    }
  }

  if (!validateGfmTables(tree)) {
    return false;
  }

  return true;
}

/**
 * Performs a structure-safe 3-way Markdown merge using `node-diff3` (`excludeFalseConflicts: true`)
 * gated by Frontmatter dual-edit detection, Inkade typed-fence protection, and `remark` AST validation.
 * Any structural damage automatically downgrades to `conflict` so corrupted syntax never lands in DB.
 */
export function mergeMarkdownSafely(
  rawAncestor: string,
  rawLocal: string,
  rawServer: string,
): MarkdownMerge3Result {
  const ancestor = normalizeLineEndings(rawAncestor);
  const local = normalizeLineEndings(rawLocal);
  const server = normalizeLineEndings(rawServer);

  if (local === server) {
    return {
      status: "merged",
      mergedMarkdown: server,
      autoMergedSections: 0,
      changedByLocal: local !== ancestor,
      changedByServer: server !== ancestor,
    };
  }
  if (local === ancestor) {
    return {
      status: "merged",
      mergedMarkdown: server,
      autoMergedSections: 1,
      changedByLocal: false,
      changedByServer: true,
    };
  }
  if (server === ancestor) {
    return {
      status: "merged",
      mergedMarkdown: local,
      autoMergedSections: 1,
      changedByLocal: true,
      changedByServer: false,
    };
  }

  // Guard 1: Reject concurrent edits to YAML Frontmatter.
  const ancestorFm = parseMarkdownWithFrontmatter(ancestor).rawYaml;
  const localFm = parseMarkdownWithFrontmatter(local).rawYaml;
  const serverFm = parseMarkdownWithFrontmatter(server).rawYaml;
  if (localFm !== ancestorFm && serverFm !== ancestorFm && localFm !== serverFm) {
    return {
      status: "conflict",
      reason: "frontmatter_both_modified",
      ancestorMarkdown: ancestor,
      localMarkdown: local,
      serverMarkdown: server,
      conflictRegions: [
        {
          baseLines: splitMarkdownLines(ancestorFm ?? ""),
          localLines: splitMarkdownLines(localFm ?? ""),
          serverLines: splitMarkdownLines(serverFm ?? ""),
        },
      ],
    };
  }

  // Guard 2: Reject concurrent edits to Inkade typed fence blocks (`inkade-view`, `inkade-artifact`, `inkade-pending`).
  const ancestorFences = extractTypedFenceSignature(ancestor);
  const localFences = extractTypedFenceSignature(local);
  const serverFences = extractTypedFenceSignature(server);
  if (
    localFences !== ancestorFences &&
    serverFences !== ancestorFences &&
    localFences !== serverFences
  ) {
    return {
      status: "conflict",
      reason: "typed_fence_both_modified",
      ancestorMarkdown: ancestor,
      localMarkdown: local,
      serverMarkdown: server,
      conflictRegions: [],
    };
  }

  // Detach trailing newlines so serializers omitting trailing `\n` (e.g. TipTap)
  // never synthesize a spurious EOF `""` line or trigger false overlapping conflicts.
  const ancestorTrimmed = detachTrailingNewlines(ancestor);
  const localTrimmed = detachTrailingNewlines(local);
  const serverTrimmed = detachTrailingNewlines(server);

  if (localTrimmed.core === serverTrimmed.core) {
    const trailing = resolveMergedTrailingNewlines(
      ancestorTrimmed.trailingNewlines,
      localTrimmed.trailingNewlines,
      serverTrimmed.trailingNewlines,
    );
    return {
      status: "merged",
      mergedMarkdown: formatWithTrailingNewlines(serverTrimmed.core, trailing),
      autoMergedSections: 0,
      changedByLocal: localTrimmed.core !== ancestorTrimmed.core,
      changedByServer: serverTrimmed.core !== ancestorTrimmed.core,
    };
  }
  if (localTrimmed.core === ancestorTrimmed.core) {
    return {
      status: "merged",
      mergedMarkdown: server,
      autoMergedSections: 1,
      changedByLocal: false,
      changedByServer: true,
    };
  }
  if (serverTrimmed.core === ancestorTrimmed.core) {
    return {
      status: "merged",
      mergedMarkdown: local,
      autoMergedSections: 1,
      changedByLocal: true,
      changedByServer: false,
    };
  }

  // Execute node-diff3 structured 3-way merge (immune to literal conflict markers in user text).
  const ancestorLines = splitMarkdownLines(ancestorTrimmed.core);
  const localLines = splitMarkdownLines(localTrimmed.core);
  const serverLines = splitMarkdownLines(serverTrimmed.core);
  const chunks = diff3Merge(localLines, ancestorLines, serverLines, {
    excludeFalseConflicts: true,
  });

  const conflictRegions: MarkdownMergeConflictRegion[] = [];
  const mergedLines: string[] = [];
  let autoMergedSections = 0;

  for (const chunk of chunks) {
    if ("conflict" in chunk && chunk.conflict) {
      conflictRegions.push({
        baseLines: chunk.conflict.o,
        localLines: chunk.conflict.a,
        serverLines: chunk.conflict.b,
      });
    } else if ("ok" in chunk && chunk.ok) {
      mergedLines.push(...chunk.ok);
      autoMergedSections += 1;
    }
  }

  if (conflictRegions.length > 0) {
    return {
      status: "conflict",
      reason: "overlapping_changes",
      ancestorMarkdown: ancestor,
      localMarkdown: local,
      serverMarkdown: server,
      conflictRegions,
    };
  }

  const trailingNewlines = resolveMergedTrailingNewlines(
    ancestorTrimmed.trailingNewlines,
    localTrimmed.trailingNewlines,
    serverTrimmed.trailingNewlines,
  );
  const mergedMarkdown = formatWithTrailingNewlines(mergedLines.join("\n"), trailingNewlines);

  // Guard 3: Remark AST + structural integrity gate.
  if (!validateMarkdownAstIntegrity(mergedMarkdown)) {
    return {
      status: "conflict",
      reason: "ast_integrity_failed",
      ancestorMarkdown: ancestor,
      localMarkdown: local,
      serverMarkdown: server,
      conflictRegions: [],
    };
  }

  return {
    status: "merged",
    mergedMarkdown,
    autoMergedSections: Math.max(1, autoMergedSections),
    changedByLocal: true,
    changedByServer: true,
  };
}
