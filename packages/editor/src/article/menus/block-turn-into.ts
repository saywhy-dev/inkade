import { Fragment, type Node as PMNode, type Schema } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";
import { ARTICLE_BLOCK_TYPE_MAP } from "../../core/editor-actions.ts";
import type { BlockTurnIntoTarget } from "../types.ts";

export const NON_CONVERTIBLE_ARTICLE_BLOCK_TYPES = new Set<string>([
  "image",
  "inkadeMathBlock",
  "inkadeColumns",
  "table",
  "horizontalRule",
  "inkadeArtifact",
  "inkadePending",
  "inkadeView",
  "inkadeSpeakerNote",
]);

export function isConvertibleArticleBlockType(nodeTypeName: string): boolean {
  return !NON_CONVERTIBLE_ARTICLE_BLOCK_TYPES.has(nodeTypeName);
}

function replaceBlockRange(
  editor: Editor,
  pos: number,
  node: PMNode,
  replacement: Fragment | PMNode,
): boolean {
  return editor
    .chain()
    .focus()
    .command(({ tr, dispatch }) => {
      if (dispatch) {
        tr.replaceWith(pos, pos + node.nodeSize, replacement);
        const insidePos = Math.min(tr.doc.content.size, pos + 1);
        tr.setSelection(TextSelection.near(tr.doc.resolve(insidePos)));
      }
      return true;
    })
    .run();
}

function collectFragmentChildren(fragment: Fragment): PMNode[] {
  const children: PMNode[] = [];
  fragment.forEach((child) => {
    children.push(child);
  });
  return children;
}

function extractContainerBodyBlocks(schema: Schema, node: PMNode): Fragment {
  const headerText =
    node.type.name === "inkadeCallout"
      ? String(node.attrs.title ?? "").trim()
      : node.type.name === "inkadeToggle"
        ? String(node.attrs.summary ?? "").trim()
        : "";
  if (!headerText) {
    return node.content;
  }

  const children = collectFragmentChildren(node.content);
  const paragraphType = schema.nodes.paragraph;
  if (!paragraphType) {
    return node.content;
  }

  const headerPara = paragraphType.create(null, [schema.text(headerText)]);
  const onlyEmptyParagraph =
    children.length === 1 &&
    children[0]?.type.name === "paragraph" &&
    children[0].content.size === 0;
  return onlyEmptyParagraph
    ? Fragment.from(headerPara)
    : Fragment.from([headerPara, ...children]);
}

function joinBlocksText(fragment: Fragment): string {
  const parts: string[] = [];
  fragment.forEach((block) => {
    const text = block.textBetween(0, block.content.size, "\n");
    if (text.length > 0 || parts.length === 0) {
      parts.push(text);
    }
  });
  return parts.join("\n").trimEnd();
}

function wrapBlocksAsList(
  schema: Schema,
  body: Fragment,
  target: "bullet" | "ordered" | "task",
): PMNode | null {
  const listTypeName =
    target === "bullet" ? "bulletList" : target === "ordered" ? "orderedList" : "taskList";
  const itemTypeName = target === "task" ? "taskItem" : "listItem";
  const listType = schema.nodes[listTypeName];
  const itemType = schema.nodes[itemTypeName];
  const paragraphType = schema.nodes.paragraph;
  if (!listType || !itemType) return null;

  const itemAttrs = target === "task" ? { checked: false } : null;
  const items: PMNode[] = [];

  for (const child of collectFragmentChildren(body)) {
    if (
      child.type.name === "bulletList" ||
      child.type.name === "orderedList" ||
      child.type.name === "taskList"
    ) {
      child.content.forEach((existingItem) => {
        const converted = itemType.createAndFill(itemAttrs, existingItem.content);
        if (converted) items.push(converted);
      });
      continue;
    }

    if (
      child.isTextblock &&
      !child.type.spec.code &&
      child.type.name !== "paragraph" &&
      paragraphType
    ) {
      const asPara =
        paragraphType.createAndFill(null, child.content) ??
        paragraphType.create(null, child.textContent ? [schema.text(child.textContent)] : []);
      const wrapped = itemType.createAndFill(itemAttrs, asPara);
      if (wrapped) items.push(wrapped);
      continue;
    }

    const wrapped = itemType.createAndFill(itemAttrs, child);
    if (wrapped) items.push(wrapped);
  }

  return items.length > 0 ? listType.createAndFill(null, items) : null;
}

const HEADING_LEVEL_MAP: Readonly<Partial<Record<BlockTurnIntoTarget, 1 | 2 | 3>>> = {
  h1: 1,
  h2: 2,
  h3: 3,
};

function unwrapContainerToHeading(
  schema: Schema,
  body: Fragment,
  level: 1 | 2 | 3,
): Fragment {
  const headingType = schema.nodes.heading;
  const blocks = collectFragmentChildren(body);
  const first = blocks[0];
  if (!headingType || !first?.isTextblock) {
    return body;
  }
  const headingContent = first.type.spec.code
    ? first.textContent
      ? [schema.text(first.textContent)]
      : []
    : first.content;
  const headingNode =
    headingType.createAndFill({ level }, headingContent) ??
    headingType.create({ level }, first.textContent ? [schema.text(first.textContent)] : []);
  return Fragment.from([headingNode, ...blocks.slice(1)]);
}

function unwrapContainerToParagraph(schema: Schema, body: Fragment): Fragment | PMNode {
  const paragraphType = schema.nodes.paragraph;
  if (body.childCount === 1 && body.firstChild?.isTextblock && paragraphType) {
    const first = body.firstChild;
    return (
      paragraphType.createAndFill(null, first.content) ??
      paragraphType.create(null, first.textContent ? [schema.text(first.textContent)] : [])
    );
  }
  return body;
}

function convertContainerBlock(
  editor: Editor,
  pos: number,
  node: PMNode,
  target: BlockTurnIntoTarget,
): boolean {
  const { schema } = editor.state;

  if (target === "callout") {
    if (node.type.name === "inkadeCallout") return false;
    const calloutType = schema.nodes.inkadeCallout;
    if (!calloutType) return false;
    const title = node.type.name === "inkadeToggle" ? String(node.attrs.summary ?? "") : "";
    const calloutNode = calloutType.createAndFill({ kind: "note", title }, node.content);
    return calloutNode ? replaceBlockRange(editor, pos, node, calloutNode) : false;
  }

  if (target === "toggle") {
    if (node.type.name === "inkadeToggle") return false;
    const toggleType = schema.nodes.inkadeToggle;
    if (!toggleType) return false;
    const summary = node.type.name === "inkadeCallout" ? String(node.attrs.title ?? "") : "";
    const toggleNode = toggleType.createAndFill({ summary, open: true }, node.content);
    return toggleNode ? replaceBlockRange(editor, pos, node, toggleNode) : false;
  }

  const body = extractContainerBodyBlocks(schema, node);
  const headingLevel = HEADING_LEVEL_MAP[target];
  if (headingLevel) {
    return replaceBlockRange(editor, pos, node, unwrapContainerToHeading(schema, body, headingLevel));
  }

  switch (target) {
    case "paragraph":
      return replaceBlockRange(editor, pos, node, unwrapContainerToParagraph(schema, body));
    case "code": {
      const codeBlockType = schema.nodes.codeBlock;
      if (!codeBlockType) return false;
      const text = joinBlocksText(body);
      return replaceBlockRange(editor, pos, node, codeBlockType.create(null, text ? [schema.text(text)] : []));
    }
    case "blockquote": {
      if (node.type.name === "blockquote") return false;
      const blockquoteType = schema.nodes.blockquote;
      if (!blockquoteType) return false;
      const flattened = collectFragmentChildren(body).flatMap((child) =>
        child.type.name === "blockquote" ? collectFragmentChildren(child.content) : [child],
      );
      const quoteNode = blockquoteType.createAndFill(null, flattened);
      return quoteNode ? replaceBlockRange(editor, pos, node, quoteNode) : false;
    }
    case "bullet":
    case "ordered":
    case "task": {
      const listNode = wrapBlocksAsList(schema, body, target);
      return listNode ? replaceBlockRange(editor, pos, node, listNode) : false;
    }
    default:
      return false;
  }
}

export function convertArticleBlockAtPos(
  editor: Editor,
  pos: number,
  target: BlockTurnIntoTarget,
): boolean {
  const node = editor.state.doc.nodeAt(pos);
  if (!node || !isConvertibleArticleBlockType(node.type.name)) {
    return false;
  }

  if (
    node.type.name === "inkadeCallout" ||
    node.type.name === "inkadeToggle" ||
    node.type.name === "blockquote"
  ) {
    return convertContainerBlock(editor, pos, node, target);
  }

  const { schema } = editor.state;
  if (target === "callout") {
    const calloutType = schema.nodes.inkadeCallout;
    if (!calloutType) return false;
    const calloutNode = calloutType.createAndFill({ kind: "note" }, Fragment.from(node));
    return calloutNode ? replaceBlockRange(editor, pos, node, calloutNode) : false;
  }

  if (target === "toggle") {
    const toggleType = schema.nodes.inkadeToggle;
    if (!toggleType) return false;
    const toggleNode = toggleType.createAndFill({ summary: "", open: true }, Fragment.from(node));
    return toggleNode ? replaceBlockRange(editor, pos, node, toggleNode) : false;
  }

  const isListNode =
    node.type.name === "bulletList" ||
    node.type.name === "orderedList" ||
    node.type.name === "taskList";

  if (isListNode && target === "code") {
    const codeBlockType = schema.nodes.codeBlock;
    if (!codeBlockType) return false;
    const text = node.textBetween(0, node.content.size, "\n");
    return replaceBlockRange(editor, pos, node, codeBlockType.create(null, text ? [schema.text(text)] : []));
  }

  const maxInsidePos = Math.max(pos + 1, pos + node.nodeSize - 1);
  const innerPos = Math.min(editor.state.doc.content.size, Math.min(maxInsidePos, pos + (node.isTextblock ? 1 : 2)));
  const resolved = TextSelection.near(editor.state.doc.resolve(innerPos));
  editor.chain().focus().setTextSelection({ from: resolved.from, to: resolved.to }).run();

  return ARTICLE_BLOCK_TYPE_MAP[target]?.applyTurnIntoSelection(editor) ?? false;
}
