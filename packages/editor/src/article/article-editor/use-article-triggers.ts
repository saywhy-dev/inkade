import type { EditableDocumentKind } from "@inkade/core/pure";
import type { AdeThreadBinding, SelectionAnchor } from "@inkade/core";
import type { Editor } from "@tiptap/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import type { InkadeTranslate } from "../../core/editor-formatters.ts";
import type { QuickCreateTaskEmbedHandler } from "../../core/task-embed-types.ts";
import type { TriggerKeyboardState } from "../../core/triggers/useTriggerNavigation.ts";
import type {
  MentionDocumentCandidate,
  SlashCommandItem,
  TriggerCandidate,
  TriggerMatch,
} from "../types.ts";
import {
  buildArticleSlashCommands,
  computeArticleTriggerItems,
  extractArticleDocToc,
} from "./slash-commands.tsx";
import { TRIGGER_KINDS } from "@inkade/core/pure";

export interface UseArticleTriggersOptions {
  readonly editor: Editor | null;
  readonly docId: string;
  readonly docTitle: string;
  readonly mode: "rich" | "source";
  readonly sourceDraft: string;
  readonly bindings: readonly AdeThreadBinding[];
  readonly mentionCandidates: readonly MentionDocumentCandidate[];
  readonly t: InkadeTranslate;
  readonly triggerMatch: TriggerMatch | null;
  readonly setTriggerMatch: (next: TriggerMatch | null) => void;
  readonly triggerMatchRef: React.RefObject<TriggerMatch | null>;
  readonly triggerSelectedIdx: number;
  readonly setTriggerSelectedIdx: (next: number) => void;
  readonly triggerStateRef: React.RefObject<TriggerKeyboardState>;
  readonly onOpenImageDialog: () => void;
  readonly onOpenTemplatePicker: () => void;
  readonly onOpenChipPicker: () => void;
  readonly onInsertBindingChip: (binding: AdeThreadBinding) => void;
  readonly onBindAdeThread?: ((query: string) => void) | undefined;
  readonly onDispatchAde?: ((payload: {
    readonly anchor: SelectionAnchor;
    readonly instruction?: string | undefined;
  }) => void) | undefined;
  readonly onCreateLinkedDocument?: ((params: {
    readonly title: string;
    readonly kind: EditableDocumentKind;
  }) => Promise<{ readonly id: string; readonly title: string } | null>) | undefined;
  readonly onQuickCreateTask?: QuickCreateTaskEmbedHandler | undefined;
}

function replaceRangeWithWikilink(
  editor: Editor,
  rangeFrom: number,
  rangeTo: number,
  target: string,
): void {
  const maxPos = editor.state.doc.content.size;
  const safeFrom = Math.min(Math.max(0, rangeFrom), maxPos);
  const safeTo = Math.min(Math.max(safeFrom, rangeTo), maxPos);
  editor
    .chain()
    .focus()
    .deleteRange({ from: safeFrom, to: safeTo })
    .insertContent([
      { type: "inkadeWikilink", attrs: { target } },
      { type: "text", text: " " },
    ])
    .run();
}

export function useArticleTriggers({
  editor,
  docId,
  docTitle,
  mode,
  sourceDraft,
  bindings,
  mentionCandidates,
  t,
  triggerMatch,
  setTriggerMatch,
  triggerMatchRef,
  triggerSelectedIdx,
  setTriggerSelectedIdx,
  triggerStateRef,
  onOpenImageDialog,
  onOpenTemplatePicker,
  onOpenChipPicker,
  onInsertBindingChip,
  onBindAdeThread,
  onDispatchAde,
  onCreateLinkedDocument,
  onQuickCreateTask,
}: UseArticleTriggersOptions) {
  const [creatingMentionDoc, setCreatingMentionDoc] = useState(false);
  const creatingMentionRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEventListener(
    "pointerdown",
    (e: PointerEvent) => {
      if (!triggerMatchRef.current) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target?.closest('[data-slot="trigger-command-menu"]')) return;
      triggerMatchRef.current = null;
      setTriggerMatch(null);
    },
    undefined,
    { capture: true },
  );

  const slashCommands = useMemo<readonly SlashCommandItem[]>(() => {
    if (!editor) return [];
    return buildArticleSlashCommands({
      editor,
      t,
      docTitle,
      bindings,
      onOpenImageDialog,
      onOpenTemplatePicker,
      onOpenChipPicker,
      onInsertBindingChip,
      onDispatchAde,
      onQuickCreateTask,
    });
  }, [
    bindings,
    docTitle,
    editor,
    onDispatchAde,
    onInsertBindingChip,
    onOpenChipPicker,
    onOpenImageDialog,
    onOpenTemplatePicker,
    onQuickCreateTask,
    t,
  ]);

  const docTocEntries = useMemo(() => {
    if (triggerMatch?.kind !== TRIGGER_KINDS.byKey.Blockref) return [];
    return extractArticleDocToc(mode, sourceDraft, editor);
  }, [editor, mode, sourceDraft, triggerMatch?.kind]);

  const activeTriggerItems = useMemo<readonly TriggerCandidate[]>(
    () =>
      computeArticleTriggerItems({
        triggerMatch,
        slashCommands,
        mentionCandidates,
        bindings,
        docId,
        docTitle,
        docTocEntries,
        t,
      }),
    [bindings, docId, docTitle, docTocEntries, mentionCandidates, slashCommands, t, triggerMatch],
  );

  const itemsIdentityKey = useMemo(
    () =>
      triggerMatch
        ? `${triggerMatch.kind}:${triggerMatch.query}:${activeTriggerItems.map((entry) => entry.id).join(",")}`
        : "",
    [activeTriggerItems, triggerMatch],
  );
  const prevItemsIdentityRef = useRef(itemsIdentityKey);
  useEffect(() => {
    if (prevItemsIdentityRef.current === itemsIdentityKey) return;
    prevItemsIdentityRef.current = itemsIdentityKey;
    if (itemsIdentityKey.length > 0 && triggerSelectedIdx >= activeTriggerItems.length) {
      setTriggerSelectedIdx(0);
    }
  }, [activeTriggerItems.length, itemsIdentityKey, setTriggerSelectedIdx, triggerSelectedIdx]);

  const handleSelectTriggerItem = useCallback(
    (index: number): void => {
      if (!editor || !triggerMatch) return;
      const clampedIdx = Math.max(0, Math.min(index, activeTriggerItems.length - 1));
      const item = activeTriggerItems[clampedIdx];
      if (!item) return;

      const clearTrigger = (): void => {
        triggerMatchRef.current = null;
        setTriggerMatch(null);
      };

      const { rangeFrom, rangeTo } = triggerMatch;

      switch (item.triggerKind) {
        case "mention-date":
          replaceRangeWithWikilink(editor, rangeFrom, rangeTo, item.isoDate);
          clearTrigger();
          return;

        case "mention-doc":
        case "wikilink":
          replaceRangeWithWikilink(editor, rangeFrom, rangeTo, item.title);
          clearTrigger();
          return;

        case "blockref":
          replaceRangeWithWikilink(editor, rangeFrom, rangeTo, item.label);
          clearTrigger();
          return;

        case "slash":
          editor.chain().focus().deleteRange({ from: rangeFrom, to: rangeTo }).run();
          item.run();
          clearTrigger();
          return;

        case "mention-agent": {
          const maxPos = editor.state.doc.content.size;
          const safeFrom = Math.min(Math.max(0, rangeFrom), maxPos);
          const safeTo = Math.min(Math.max(safeFrom, rangeTo), maxPos);
          editor
            .chain()
            .focus()
            .deleteRange({ from: safeFrom, to: safeTo })
            .insertContent([
              {
                type: "agentMention",
                attrs: { bindingId: item.bindingId, label: item.label },
              },
              { type: "text", text: " " },
            ])
            .run();
          clearTrigger();
          return;
        }

        case "mention-bind-ade":
          editor.chain().focus().deleteRange({ from: rangeFrom, to: rangeTo }).run();
          clearTrigger();
          if (onBindAdeThread) {
            onBindAdeThread(item.query);
          } else if (onDispatchAde) {
            onDispatchAde({ anchor: { quote: item.query || docTitle } });
          }
          return;

        case "mention-create-doc": {
          if (!onCreateLinkedDocument) {
            replaceRangeWithWikilink(editor, rangeFrom, rangeTo, item.title);
            clearTrigger();
            return;
          }
          if (creatingMentionRef.current) return;
          creatingMentionRef.current = true;
          setCreatingMentionDoc(true);
          void (async () => {
            try {
              const created = await onCreateLinkedDocument({
                title: item.title,
                kind: item.docKind,
              });
              if (created && mountedRef.current && !editor.isDestroyed) {
                replaceRangeWithWikilink(editor, rangeFrom, rangeTo, created.title);
                clearTrigger();
              }
            } finally {
              creatingMentionRef.current = false;
              if (mountedRef.current) {
                setCreatingMentionDoc(false);
              }
            }
          })();
          return;
        }
      }
    },
    [
      activeTriggerItems,
      docTitle,
      editor,
      onBindAdeThread,
      onCreateLinkedDocument,
      onDispatchAde,
      setTriggerMatch,
      triggerMatch,
      triggerMatchRef,
    ],
  );

  useEffect(() => {
    triggerStateRef.current = {
      match: triggerMatch,
      itemsCount: activeTriggerItems.length,
      selectedIdx: triggerSelectedIdx,
      onSelect: handleSelectTriggerItem,
    };
  }, [
    activeTriggerItems.length,
    handleSelectTriggerItem,
    triggerMatch,
    triggerSelectedIdx,
    triggerStateRef,
  ]);

  return {
    creatingMentionDoc,
    activeTriggerItems,
    handleSelectTriggerItem,
  };
}
