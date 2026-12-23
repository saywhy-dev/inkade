import { Node } from "@tiptap/react";
import { createAtomNodeViewRenderer } from "../core/extensions/atom-node-view-helpers.ts";
import { InkadeTaskNodeView } from "./InkadeTaskNodeView.tsx";
import {
  inkadeTaskNodeSpec,
  type InkadeTaskAttrs,
  type InkadeTaskExtensionOptions,
} from "./inkade-task-node-spec.ts";

export type { InkadeTaskAttrs, InkadeTaskExtensionOptions };

/**
 * TipTap Node extension for fenced ```` ```inkade-task ```` live task embed blocks.
 * Reuses `inkadeTaskNodeSpec` so the web editor and mobile-editor build share a single
 * typed schema, tokenizer, and Markdown codec.
 */
export const InkadeTaskExtension = Node.create<InkadeTaskExtensionOptions>({
  ...inkadeTaskNodeSpec,

  addNodeView() {
    return createAtomNodeViewRenderer(InkadeTaskNodeView);
  },
});

export function createInkadeTaskExtension(
  options?: InkadeTaskExtensionOptions,
) {
  return options ? InkadeTaskExtension.configure(options) : InkadeTaskExtension;
}
