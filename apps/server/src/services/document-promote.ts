import type { OutlineNode } from "@inkade/core";
import { buildOutlineDocumentMarkdown } from "../lib/outline-markdown.ts";

export function buildSubtreeMarkdown(
  root: OutlineNode,
  allNodes: readonly OutlineNode[],
  explicitTitle?: string,
): { readonly title: string; readonly markdown: string } {
  const plainRoot = root.contentText.replace(/\s+/g, " ").trim();
  const title =
    explicitTitle && explicitTitle.trim().length > 0
      ? explicitTitle.trim()
      : plainRoot.length > 0
        ? plainRoot.slice(0, 120)
        : "Promoted Note";

  const rootNote = (root.noteMarkdown ?? "").trim();
  const body = [root.contentMarkdown.trim(), rootNote].filter(Boolean).join("\n\n");
  const normalizedNodes = allNodes.map((node) => ({
    ...node,
    contentMarkdown: node.contentMarkdown.trim() || node.contentText.trim(),
  }));
  const content = buildOutlineDocumentMarkdown(body, normalizedNodes, {
    rootParentId: root.id,
    notePrefix: "",
  });

  const markdown = content ? `# ${title}\n\n${content}\n` : `# ${title}\n`;
  return {
    title,
    markdown,
  };
}
