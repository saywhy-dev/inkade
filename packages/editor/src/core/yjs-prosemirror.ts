import type { Command, Plugin } from "@tiptap/pm/state";
import { Extension } from "@tiptap/react";
import {
  prosemirrorToYXmlFragment,
  redo as yProseMirrorRedo,
  redoCommand as yProseMirrorRedoCommand,
  undo as yProseMirrorUndo,
  undoCommand as yProseMirrorUndoCommand,
  ySyncPlugin,
  ySyncPluginKey,
  yUndoPlugin,
  yUndoPluginKey,
} from "y-prosemirror";
import type * as Y from "yjs";

export {
  prosemirrorToYXmlFragment,
  ySyncPlugin,
  ySyncPluginKey,
  yUndoPlugin,
  yUndoPluginKey,
};

export const yjsUndoCommand: Command = (state, dispatch) => {
  if (!dispatch) {
    return yProseMirrorUndo(state);
  }
  return yProseMirrorUndoCommand(state, dispatch);
};

export const yjsRedoCommand: Command = (state, dispatch) => {
  if (!dispatch) {
    return yProseMirrorRedo(state);
  }
  return yProseMirrorRedoCommand(state, dispatch);
};

/**
 * Isolated `y-prosemirror` / `@tiptap/pm` Plugin type bridge: `y-prosemirror` bundles
 * `prosemirror-state` type definitions that differ structurally from `@tiptap/pm/state`'s `Plugin`.
 */
const createSyncPlugin = ySyncPlugin as (yXmlFragment: Y.XmlFragment) => Plugin;
const createUndoPlugin = yUndoPlugin as () => Plugin;

export function createInkadeYjsProseMirrorPlugins(fragment: Y.XmlFragment): Plugin[] {
  return [createSyncPlugin(fragment), createUndoPlugin()];
}

export interface InkadeYjsCollaborationOptions {
  readonly fragment: Y.XmlFragment | null;
}

export const InkadeYjsCollaborationExtension = Extension.create<InkadeYjsCollaborationOptions>({
  name: "inkadeYjsCollaboration",

  addOptions() {
    return {
      fragment: null,
    };
  },

  addProseMirrorPlugins() {
    if (!this.options.fragment) {
      return [];
    }
    return createInkadeYjsProseMirrorPlugins(this.options.fragment);
  },

  addKeyboardShortcuts() {
    return {
      "Mod-z": () => (this.options.fragment ? yProseMirrorUndo(this.editor.state) : false),
      "Mod-Shift-z": () =>
        this.options.fragment ? yProseMirrorRedo(this.editor.state) : false,
      "Mod-y": () => (this.options.fragment ? yProseMirrorRedo(this.editor.state) : false),
    };
  },
});
