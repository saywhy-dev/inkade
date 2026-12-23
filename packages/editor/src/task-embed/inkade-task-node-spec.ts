import {
  formatInkadeTaskFence,
  INKADE_TASK_FENCE_LANG,
  normalizeTaskEmbedDisplay,
  parseInkadeTaskPayload,
} from "@inkade/core/editor-lite";
import type { AdeThreadBinding, TaskEmbedDisplayMode } from "@inkade/core";
import { mergeAttributes, type NodeConfig } from "@tiptap/react";
import {
  readOptionalStringAttr,
  readStringAttr,
  readTokenString,
} from "../core/extensions/markdown-node-helpers.ts";
import type { TaskEmbedSummary } from "../core/task-embed-types.ts";

export interface InkadeTaskAttrs {
  readonly taskId: string;
  readonly title: string;
  readonly display: TaskEmbedDisplayMode | undefined;
  readonly rawBody: string;
}

export interface InkadeTaskExtensionOptions {
  readonly resolveTask?: ((taskId: string) => TaskEmbedSummary | null | undefined) | undefined;
  readonly onToggleTaskComplete?: ((taskId: string, nextCompleted: boolean) => void | Promise<unknown>) | undefined;
  readonly onOpenTask?: ((taskId: string) => void) | undefined;
  readonly onOpenBinding?: ((binding: AdeThreadBinding) => void) | undefined;
}

function chooseTaskFallbackFence(rawBody: string): string {
  let maxRun = 2;
  const runs = rawBody.match(/`+/g);
  if (runs) {
    for (const run of runs) {
      if (run.length > maxRun) maxRun = run.length;
    }
  }
  const fence = "`".repeat(Math.max(3, maxRun + 1));
  return `${fence}${INKADE_TASK_FENCE_LANG}\n${rawBody.trimEnd()}\n${fence}`;
}

/**
 * Pure, dependency-light TipTap Node specification for ```` ```inkade-task ```` blocks.
 * Shared verbatim by the full editor extension and the lean mobile-editor Vite build so
 * schema, HTML parsing, Markdown tokenization, and serialization never diverge.
 */
export const inkadeTaskNodeSpec: NodeConfig<InkadeTaskExtensionOptions> = {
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
        tag: `div[data-type="${INKADE_TASK_FENCE_LANG}"]`,
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          return {
            taskId: el.getAttribute("data-task-id") ?? el.getAttribute("data-id") ?? "",
            title: el.getAttribute("data-title") ?? "",
            display: normalizeTaskEmbedDisplay(el.getAttribute("data-display")),
            rawBody: el.getAttribute("data-raw-body") ?? "",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const taskId = readStringAttr(HTMLAttributes, "taskId");
    const title = readStringAttr(HTMLAttributes, "title");
    const display = normalizeTaskEmbedDisplay(HTMLAttributes.display);
    const rawBody = readOptionalStringAttr(HTMLAttributes, "rawBody");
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

  markdownTokenizer: {
    name: "inkadeTask",
    level: "block",
    start(src: string) {
      return src.search(/^`{3,}inkade-task(?=[ \t]*(?:\r?\n|$))/m);
    },
    tokenize(src: string) {
      const nonEmptyMatch =
        /^(`{3,})inkade-task[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*(?:\r?\n+|$)/.exec(src);
      const emptyMatch = nonEmptyMatch
        ? null
        : /^(`{3,})inkade-task[ \t]*\r?\n\1[ \t]*(?:\r?\n+|$)/.exec(src);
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
        rawBody: body.replace(/\r?\n$/, ""),
        tokens: [],
      };
    },
  },

  parseMarkdown(token, helpers) {
    return helpers.createNode("inkadeTask", {
      taskId: readTokenString(token, "taskId"),
      title: readTokenString(token, "title"),
      display: normalizeTaskEmbedDisplay(readTokenString(token, "display")),
      rawBody: readTokenString(token, "rawBody"),
    });
  },

  renderMarkdown(node) {
    const taskId = readStringAttr(node.attrs, "taskId").trim();
    const title = readStringAttr(node.attrs, "title").trim();
    const display = normalizeTaskEmbedDisplay(node.attrs?.display);
    const rawBody = readStringAttr(node.attrs, "rawBody");

    if (taskId) {
      return formatInkadeTaskFence({
        id: taskId,
        ...(title ? { title } : {}),
        ...(display ? { display } : {}),
      });
    }

    if (rawBody.trim()) {
      return chooseTaskFallbackFence(rawBody);
    }

    return formatInkadeTaskFence({
      id: "",
      ...(title ? { title } : {}),
      ...(display ? { display } : {}),
    });
  },
};
