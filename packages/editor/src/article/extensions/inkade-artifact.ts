import {
  formatInkadeArtifactFence,
  INKADE_ARTIFACT_FENCE_LANG,
  parseInkadeArtifactPayload,
} from "@inkade/core/editor-lite";
import { mergeAttributes, Node } from "@tiptap/react";
import { createAtomNodeViewRenderer } from "../../core/extensions/atom-node-view-helpers.ts";
import {
  readNumberAttr,
  readStringAttr,
  readTokenRecord,
  readTokenString,
} from "../../core/extensions/markdown-node-helpers.ts";
import { InkadeArtifactNodeView } from "../node-views/InkadeArtifactNodeView.tsx";

export const InkadeArtifactExtension = Node.create({
  name: "inkadeArtifact",
  group: "block",
  atom: true,
  selectable: true,
  markdownTokenName: "inkadeArtifact",

  addAttributes() {
    return {
      artifactId: { default: "" },
      title: { default: "" },
      height: { default: undefined },
    };
  },

  parseHTML() {
    return [
      {
        tag: `div[data-type="${INKADE_ARTIFACT_FENCE_LANG}"]`,
        getAttrs: (el) => {
          if (typeof el === "string") return false;
          const heightRaw = el.getAttribute("data-height");
          const parsedHeight = heightRaw ? Number(heightRaw) : undefined;
          return {
            artifactId: el.getAttribute("data-artifact-id") ?? "",
            title: el.getAttribute("data-title") ?? "",
            height:
              parsedHeight !== undefined && Number.isFinite(parsedHeight) && parsedHeight > 0
                ? parsedHeight
                : undefined,
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const artifactId = readStringAttr(HTMLAttributes, "artifactId");
    const title = readStringAttr(HTMLAttributes, "title");
    const parsedHeight = readNumberAttr(HTMLAttributes, "height");
    const height =
      parsedHeight !== null && parsedHeight > 0 ? String(Math.round(parsedHeight)) : undefined;
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-type": INKADE_ARTIFACT_FENCE_LANG,
        "data-artifact-id": artifactId,
        "data-title": title,
        ...(height ? { "data-height": height } : {}),
      }),
    ];
  },

  markdownTokenizer: {
    name: "inkadeArtifact",
    level: "block",
    start(src: string) {
      return src.search(/^```inkade-artifact\b/m);
    },
    tokenize(src: string) {
      const match = /^```inkade-artifact[ \t]*\r?\n([\s\S]*?)```(?:\s*\r?\n+|$)/.exec(src);
      if (!match) return undefined;
      const body = (match[1] ?? "").replace(/\r?\n$/, "");
      const payload = parseInkadeArtifactPayload(body);
      return {
        type: "inkadeArtifact",
        raw: match[0],
        artifactId: payload.id,
        title: payload.title ?? "",
        height: payload.height,
        tokens: [],
      };
    },
  },

  parseMarkdown(token, helpers) {
    const tokenRecord = readTokenRecord(token);
    const height = readNumberAttr(tokenRecord, "height") ?? undefined;
    return helpers.createNode("inkadeArtifact", {
      artifactId: readTokenString(token, "artifactId"),
      title: readTokenString(token, "title"),
      height,
    });
  },

  renderMarkdown(node) {
    const title = readStringAttr(node.attrs, "title").trim();
    const height = readNumberAttr(node.attrs, "height");
    return formatInkadeArtifactFence({
      id: readStringAttr(node.attrs, "artifactId"),
      ...(title ? { title } : {}),
      ...(height !== null ? { height } : {}),
    });
  },

  addNodeView() {
    return createAtomNodeViewRenderer(InkadeArtifactNodeView);
  },
});
