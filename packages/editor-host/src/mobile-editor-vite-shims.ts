export interface MobileEditorVirtualIds {
  readonly omittedShiki: string;
  readonly noopSkin: string;
  readonly noopSketchRuntime: string;
  readonly noopReaderMarginalia: string;
  readonly omittedMermaidLayout: string;
  readonly omittedMermaidDiagram: string;
  readonly noopTaskEmbed: string;
}

const MOBILE_CORE_SHIKI_LANGS = new Set([
  "bash",
  "css",
  "diff",
  "go",
  "html",
  "javascript",
  "json",
  "jsonc",
  "jsx",
  "markdown",
  "python",
  "rust",
  "shellscript",
  "sql",
  "tsx",
  "typescript",
  "yaml",
]);

/**
 * Exotic/secondary Mermaid v11 diagrams that pull in Cytoscape (~1.6 MiB),
 * the Langium `@mermaid-js/parser` runtime (~1.3 MiB), or niche layouts.
 */
const OMITTED_MERMAID_CHUNK_RE =
  /(?:^|\/)(?:architectureDiagram|abnfDiagram|ebnfDiagram|pegDiagram|railroadDiagram|cynefinDiagram|wardleyDiagram|infoDiagram|pieDiagram|gitGraphDiagram|swimlanesDiagram|ishikawaDiagram|vennDiagram|mindmap-definition|kanban-definition|c4Diagram|sankeyDiagram|blockDiagram|requirementDiagram|quadrantDiagram|journeyDiagram|diagram)-[^/]+\.mjs$|\/(?:classDiagram|stateDiagram)-(?!v2-)[^/]+\.mjs$/;

const TASK_EMBED_ID_RE =
  /(?:^|\/)task-embed(?:\/(?:index|inkade-task-extension|InkadeTaskBlock|InkadeTaskNodeView|TaskBlockParts|checklist-promote)(?:\.[jt]sx?)?)?$/;

export function resolveMobileEditorVirtualId(
  source: string,
  importer: string | undefined,
  ids: MobileEditorVirtualIds,
): string | null {
  const normalizedSource = source.replace(/\\/g, "/");
  const normalizedImporter = importer?.replace(/\\/g, "/");
  const shikiLangMatch = normalizedSource.match(/^(?:@shikijs|shiki)\/langs\/([^/.]+)\.mjs$/);
  if (shikiLangMatch?.[1] && !MOBILE_CORE_SHIKI_LANGS.has(shikiLangMatch[1])) {
    return ids.omittedShiki;
  }
  if (
    normalizedImporter?.includes("/packages/ui/src/control-ui/skin-loader.ts") &&
    normalizedSource.startsWith("./skins/")
  ) {
    return ids.noopSkin;
  }
  if (normalizedSource.includes("sketch-stroke-runtime")) {
    return ids.noopSketchRuntime;
  }
  if (
    normalizedSource.endsWith("/ReaderMarginaliaSlot.tsx") ||
    normalizedSource === "./ReaderMarginaliaSlot.tsx" ||
    normalizedSource === "./article-reader/ReaderMarginaliaSlot.tsx"
  ) {
    return ids.noopReaderMarginalia;
  }
  if (normalizedSource === "@inkade/editor/task-embed" || TASK_EMBED_ID_RE.test(normalizedSource)) {
    return ids.noopTaskEmbed;
  }
  if (normalizedImporter?.includes("/mermaid/dist/") && normalizedSource.includes("cose-bilkent-")) {
    return ids.omittedMermaidLayout;
  }
  if (normalizedImporter?.includes("/mermaid/dist/") && OMITTED_MERMAID_CHUNK_RE.test(normalizedSource)) {
    return ids.omittedMermaidDiagram;
  }
  return null;
}

function buildTaskEmbedHelpersSource(): string {
  return `
import React from "react";
import { mergeAttributes, Node, NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { formatInkadeTaskFence, INKADE_TASK_FENCE_LANG, parseInkadeTaskPayload } from "@inkade/core";

function readStrAttr(attrs, key) {
  const val = attrs?.[key];
  return typeof val === "string" ? val : "";
}

function readOptStrAttr(attrs, key) {
  const val = attrs?.[key];
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

function readTokStr(token, key) {
  const val = token?.[key];
  return typeof val === "string" ? val : "";
}

function normalizeDisplayAttr(raw) {
  if (typeof raw !== "string") return undefined;
  const val = raw.trim().toLowerCase();
  if (val === "card" || val === "compact" || val === "inline") return val;
  return undefined;
}

function chooseTaskFallbackFence(rawBody) {
  let maxRun = 2;
  const runs = rawBody.match(/\`+/g);
  if (runs) {
    for (const run of runs) {
      if (run.length > maxRun) maxRun = run.length;
    }
  }
  const fence = "\`".repeat(Math.max(3, maxRun + 1));
  return fence + INKADE_TASK_FENCE_LANG + "\\n" + rawBody.trimEnd() + "\\n" + fence;
}
`;
}

function buildTaskEmbedViewSource(): string {
  return `
export function InkadeTaskBlock(props) {
  const task = props?.task ?? null;
  const taskId = typeof props?.taskId === "string" ? props.taskId : "";
  const fallbackTitle = typeof props?.fallbackTitle === "string" ? props.fallbackTitle : "";
  const display = props?.display ?? "card";
  const label = (task && typeof task.title === "string" && task.title) || fallbackTitle || taskId;
  const keyBadge = task && task.keyPrefix && typeof task.sequenceNumber === "number"
    ? task.keyPrefix + "-" + String(task.sequenceNumber)
    : "";
  const isCompleted = task?.statusCategory === "completed";
  const isCanceled = task?.statusCategory === "canceled";
  const glyph = isCompleted ? "✓" : isCanceled ? "×" : "○";
  const handleClick = typeof props?.onOpenTask === "function" && taskId
    ? () => props.onOpenTask(taskId)
    : undefined;
  return React.createElement(
    "div",
    {
      className: [
        "my-2 flex items-center gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-foreground",
        props?.className ?? "",
      ].filter(Boolean).join(" "),
      "data-inkade-task-embed": "true",
      "data-task-id": taskId,
      "data-display": display,
      "data-read-only": "true",
      onClick: handleClick,
    },
    React.createElement("span", { "aria-hidden": "true", className: "font-mono opacity-80" }, glyph),
    keyBadge ? React.createElement("span", { className: "font-mono text-[11px] opacity-65" }, keyBadge) : null,
    React.createElement("span", { className: "min-w-0 flex-1 truncate font-medium" }, label),
  );
}

function MobileTaskNodeView(props) {
  const attrs = props?.node?.attrs ?? {};
  const taskId = readStrAttr(attrs, "taskId");
  const fallbackTitle = readStrAttr(attrs, "title");
  const display = normalizeDisplayAttr(attrs.display) ?? "card";
  const opts = props?.extension?.options ?? {};
  const resolvedTask = taskId && typeof opts.resolveTask === "function"
    ? opts.resolveTask(taskId) ?? null
    : null;
  return React.createElement(
    NodeViewWrapper,
    {
      className: "inkade-task-node-wrapper",
      "data-type": INKADE_TASK_FENCE_LANG,
      "data-task-id": taskId,
    },
    React.createElement(InkadeTaskBlock, {
      taskId,
      fallbackTitle,
      display,
      task: resolvedTask,
      onOpenTask: opts.onOpenTask,
      readOnly: true,
      className: props?.selected ? "ring-2 ring-ring" : undefined,
    }),
  );
}
`;
}

function buildTaskEmbedExtensionParseSource(): string {
  return `
export const InkadeTaskExtension = Node.create({
  name: "inkadeTask",
  group: "block",
  atom: true,
  selectable: true,
  markdownTokenName: "inkadeTask",
  addOptions() {
    return {
      resolveTask: undefined,
      onToggleTaskComplete: undefined,
      onOpenTask: undefined,
      onOpenBinding: undefined,
    };
  },
  addAttributes() {
    return {
      taskId: { default: "" },
      title: { default: "" },
      display: { default: undefined },
      rawBody: { default: "" },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-type="' + INKADE_TASK_FENCE_LANG + '"]',
        getAttrs(el) {
          if (typeof el === "string") return false;
          return {
            taskId: el.getAttribute("data-task-id") ?? el.getAttribute("data-id") ?? "",
            title: el.getAttribute("data-title") ?? "",
            display: normalizeDisplayAttr(el.getAttribute("data-display")),
            rawBody: el.getAttribute("data-raw-body") ?? "",
          };
        },
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    const taskId = readStrAttr(HTMLAttributes, "taskId");
    const title = readStrAttr(HTMLAttributes, "title");
    const display = normalizeDisplayAttr(HTMLAttributes.display);
    const rawBody = readOptStrAttr(HTMLAttributes, "rawBody");
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": INKADE_TASK_FENCE_LANG,
        "data-task-id": taskId,
        ...(title ? { "data-title": title } : {}),
        ...(display ? { "data-display": display } : {}),
        ...(rawBody ? { "data-raw-body": rawBody } : {}),
      }),
    ];
  },
`;
}

function buildTaskEmbedExtensionMarkdownSource(): string {
  return `
  markdownTokenizer: {
    name: "inkadeTask",
    level: "block",
    start(src) {
      return src.search(/^\\\`{3,}inkade-task(?=[ \\t]*(?:\\r?\\n|$))/m);
    },
    tokenize(src) {
      const nonEmptyMatch = /^(\\\`{3,})inkade-task[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n\\1[ \\t]*(?:\\r?\\n+|$)/.exec(src);
      const emptyMatch = nonEmptyMatch
        ? null
        : /^(\\\`{3,})inkade-task[ \\t]*\\r?\\n\\1[ \\t]*(?:\\r?\\n+|$)/.exec(src);
      const match = nonEmptyMatch ?? emptyMatch;
      if (!match) return undefined;
      const body = nonEmptyMatch ? (nonEmptyMatch[2] ?? "") : "";
      const payload = parseInkadeTaskPayload(body);
      return {
        type: "inkadeTask",
        raw: match[0],
        taskId: payload.id,
        title: payload.title ?? "",
        display: payload.display,
        rawBody: body.replace(/\\r?\\n$/, ""),
        tokens: [],
      };
    },
  },
  parseMarkdown(token, helpers) {
    return helpers.createNode("inkadeTask", {
      taskId: readTokStr(token, "taskId"),
      title: readTokStr(token, "title"),
      display: normalizeDisplayAttr(readTokStr(token, "display")),
      rawBody: readTokStr(token, "rawBody"),
    });
  },
  renderMarkdown(node) {
    const taskId = readStrAttr(node.attrs, "taskId").trim();
    const title = readStrAttr(node.attrs, "title").trim();
    const display = normalizeDisplayAttr(node.attrs?.display);
    const rawBody = readStrAttr(node.attrs, "rawBody");
    if (taskId) {
      return formatInkadeTaskFence({
        id: taskId,
        ...(title ? { title } : {}),
        ...(display ? { display } : {}),
      });
    }
    if (rawBody.trim()) return chooseTaskFallbackFence(rawBody);
    return formatInkadeTaskFence({
      id: "",
      ...(title ? { title } : {}),
      ...(display ? { display } : {}),
    });
  },
  addNodeView() {
    return ReactNodeViewRenderer(MobileTaskNodeView);
  },
});

export function createInkadeTaskExtension(options) {
  return options ? InkadeTaskExtension.configure(options) : InkadeTaskExtension;
}

export function findActiveChecklistItem() {
  return null;
}

export async function promoteChecklistItemToTask() {
  return { promoted: false, reason: "schema_missing_node" };
}

export function replaceChecklistItemWithTaskEmbed() {
  return false;
}
`;
}

export function loadMobileEditorVirtualModule(
  id: string,
  ids: MobileEditorVirtualIds,
): string | null {
  if (id === ids.omittedShiki) {
    return 'throw new Error("Shiki grammar omitted from lean mobile-editor bundle");';
  }
  if (id === ids.noopSkin) {
    return "export {};";
  }
  if (id === ids.noopSketchRuntime) {
    return "export function SketchStrokeRuntime() { return null; }";
  }
  if (id === ids.noopReaderMarginalia) {
    return [
      "export function ReaderMarginaliaSlot() { return null; }",
      "export function ReaderTopMarginaliaDrawerTrigger() { return null; }",
      "export function ReaderInlineMarginaliaLayer() { return null; }",
    ].join("\n");
  }
  if (id === ids.omittedMermaidLayout) {
    return 'export const render = () => { throw new Error("cose-bilkent layout omitted in mobile-editor"); };';
  }
  if (id === ids.omittedMermaidDiagram) {
    return 'throw new Error("Exotic Mermaid diagram omitted from lean mobile-editor bundle");';
  }
  if (id === ids.noopTaskEmbed) {
    return (
      buildTaskEmbedHelpersSource() +
      buildTaskEmbedViewSource() +
      buildTaskEmbedExtensionParseSource() +
      buildTaskEmbedExtensionMarkdownSource()
    );
  }
  return null;
}
