"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui/primitives";
import Placeholder from "@tiptap/extension-placeholder";
import type { Editor, JSONContent } from "@tiptap/react";
import { useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from "react";
import { toDomRect } from "../core/FloatingTriggerMenu.tsx";
import {
  groupTemplateVariables,
  lineDocToText,
  textToLineDoc,
} from "./liquid-template-editor-helpers.ts";
import {
  TemplateTokenDecorationExtension,
  type ClickedTemplateVariableEvent,
} from "./TemplateTokenDecorationExtension.ts";
import {
  diagnoseTemplateSyntax,
  getVariablesForPreset,
  parseVariableExpression,
  type TemplateEditorPreset,
  type TemplateVariableSpec,
} from "./template-catalog.ts";

export interface UseLiquidTemplateEditorParams {
  readonly value: string;
  readonly onChange: (nextValue: string) => void;
  readonly preset: TemplateEditorPreset;
  readonly singleLine: boolean;
  readonly placeholder?: string | undefined;
  readonly extraVariables?: readonly TemplateVariableSpec[] | undefined;
  readonly sampleValues?: Readonly<Record<string, string>> | undefined;
  readonly minHeightClassName?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly disabled: boolean;
}

interface InlineTriggerRange {
  readonly from: number;
  readonly to: number;
}

function handleInlineEditorKeyDown(params: {
  readonly event: KeyboardEvent;
  readonly singleLine: boolean;
  readonly inlineOpen: boolean;
  readonly items: readonly TemplateVariableSpec[];
  readonly activeIdx: number;
  readonly setActiveIdx: (updater: (prev: number) => number) => void;
  readonly insertSnippet: (snippet: string, useInlineRange?: boolean) => void;
  readonly closeInlinePicker: () => void;
}): boolean {
  const { event, singleLine, inlineOpen, items, activeIdx, setActiveIdx, insertSnippet, closeInlinePicker } =
    params;
  if (event.isComposing || event.keyCode === 229) return false;
  if (singleLine && event.key === "Enter" && !inlineOpen) {
    event.preventDefault();
    return true;
  }
  if (!inlineOpen) return false;
  if (event.key === "ArrowDown" && items.length > 0) {
    event.preventDefault();
    setActiveIdx((prev) => (prev + 1) % items.length);
    return true;
  }
  if (event.key === "ArrowUp" && items.length > 0) {
    event.preventDefault();
    setActiveIdx((prev) => (prev <= 0 ? items.length - 1 : prev - 1));
    return true;
  }
  const activeItem = items[activeIdx];
  if (event.key === "Enter" && activeItem) {
    event.preventDefault();
    insertSnippet(activeItem.insertText, true);
    return true;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    closeInlinePicker();
    return true;
  }
  return false;
}

function syncInlineTriggerFromEditor(params: {
  readonly instance: Editor;
  readonly inlineRangeRef: MutableRefObject<InlineTriggerRange | null>;
  readonly inlineOpenRef: MutableRefObject<boolean>;
  readonly setInlineTriggerRange: (range: InlineTriggerRange | null) => void;
  readonly setInlineQuery: (query: string) => void;
  readonly setInlineAnchorRect: (rect: DOMRect | null) => void;
  readonly setInlinePickerOpen: (open: boolean) => void;
  readonly closeInlinePicker: () => void;
}): void {
  const {
    instance,
    inlineRangeRef,
    inlineOpenRef,
    setInlineTriggerRange,
    setInlineQuery,
    setInlineAnchorRect,
    setInlinePickerOpen,
    closeInlinePicker,
  } = params;
  const { from } = instance.state.selection;
  const $from = instance.state.selection.$from;
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
  const match = /\{\{([a-zA-Z0-9_:.-]*)$/.exec(textBefore);
  if (match) {
    setInlineTriggerRange({ from: from - match[0].length, to: from });
    setInlineQuery(match[1] ?? "");
    try {
      setInlineAnchorRect(toDomRect(instance.view.coordsAtPos(from)));
    } catch {
      setInlineAnchorRect(null);
    }
    setInlinePickerOpen(true);
  } else if (inlineRangeRef.current !== null || inlineOpenRef.current) {
    closeInlinePicker();
  }
}

function useLiquidInlinePicker(variables: readonly TemplateVariableSpec[]) {
  const { t } = useInkadeTranslation();
  const [inlinePickerOpen, setInlinePickerOpen] = useState(false);
  const [inlineQuery, setInlineQuery] = useState("");
  const [inlineActiveIdx, setInlineActiveIdx] = useState(0);
  const [inlineAnchorRect, setInlineAnchorRect] = useState<DOMRect | null>(null);
  const [inlineTriggerRange, setInlineTriggerRange] = useState<InlineTriggerRange | null>(null);

  const inlineFilteredVariables = useMemo(() => {
    const q = inlineQuery.trim().toLowerCase();
    return variables.filter(
      (v) => !q || v.token.toLowerCase().includes(q) || t(v.labelKey).toLowerCase().includes(q),
    );
  }, [variables, inlineQuery, t]);

  const inlineGroupedVariables = useMemo(
    () => groupTemplateVariables(inlineFilteredVariables),
    [inlineFilteredVariables],
  );
  const inlineFlatVariables = useMemo(
    () => inlineGroupedVariables.flatMap((g) => g.items),
    [inlineGroupedVariables],
  );

  const inlineOpenRef = useRef(inlinePickerOpen);
  const inlineRangeRef = useRef(inlineTriggerRange);
  const inlineIdxRef = useRef(inlineActiveIdx);
  const inlineFlatRef = useRef(inlineFlatVariables);
  useLayoutEffect(() => {
    inlineOpenRef.current = inlinePickerOpen;
    inlineRangeRef.current = inlineTriggerRange;
    inlineIdxRef.current = inlineActiveIdx;
    inlineFlatRef.current = inlineFlatVariables;
  });

  useEffect(() => {
    setInlineActiveIdx(0);
  }, [inlineQuery, inlinePickerOpen]);

  const closeInlinePicker = useCallback(() => {
    setInlinePickerOpen(false);
    setInlineTriggerRange(null);
    setInlineAnchorRect(null);
    setInlineQuery("");
  }, []);

  return {
    inlinePickerOpen,
    setInlinePickerOpen,
    setInlineQuery,
    inlineActiveIdx,
    setInlineActiveIdx,
    inlineAnchorRect,
    setInlineAnchorRect,
    setInlineTriggerRange,
    inlineGroupedVariables,
    inlineFlatVariables,
    inlineOpenRef,
    inlineRangeRef,
    inlineIdxRef,
    inlineFlatRef,
    closeInlinePicker,
  };
}

function insertSnippetIntoEditor(params: {
  readonly editor: Editor | null;
  readonly snippet: string;
  readonly useInlineRange: boolean;
  readonly inlineRangeRef: MutableRefObject<InlineTriggerRange | null>;
  readonly closeInlinePicker: () => void;
  readonly setToolbarPickerOpen: (open: boolean) => void;
}): void {
  const { editor, snippet, useInlineRange, inlineRangeRef, closeInlinePicker, setToolbarPickerOpen } =
    params;
  if (!editor) return;
  const lines = snippet.split(/\r?\n/);
  const contentToInsert: JSONContent[] | string =
    lines.length > 1
      ? lines.map((line) =>
          line.length > 0
            ? { type: "paragraph", content: [{ type: "text", text: line }] }
            : { type: "paragraph" },
        )
      : snippet;
  const range = useInlineRange ? inlineRangeRef.current : null;
  if (range) editor.chain().focus().insertContentAt(range, contentToInsert).run();
  else editor.chain().focus().insertContent(contentToInsert).run();
  closeInlinePicker();
  setToolbarPickerOpen(false);
}

function buildLiquidEditorExtensions(params: {
  readonly placeholder?: string | undefined;
  readonly variables: readonly TemplateVariableSpec[];
  readonly sampleValues?: Readonly<Record<string, string>> | undefined;
  readonly disabled: boolean;
  readonly onVariableClick: (ev: ClickedTemplateVariableEvent) => void;
}) {
  return [
    StarterKit.configure({
      bold: false,
      italic: false,
      strike: false,
      code: false,
      heading: false,
      blockquote: false,
      bulletList: false,
      orderedList: false,
      horizontalRule: false,
      codeBlock: false,
      listItem: false,
      listKeymap: false,
      link: false,
      underline: false,
      hardBreak: false,
      trailingNode: false,
    }),
    ...(params.placeholder
      ? [
          Placeholder.configure({
            showOnlyCurrent: true,
            includeChildren: false,
            placeholder: params.placeholder,
          }),
        ]
      : []),
    TemplateTokenDecorationExtension.configure({
      variables: params.variables,
      sampleValues: params.sampleValues,
      onVariableClick: (ev) => {
        if (!params.disabled) params.onVariableClick(ev);
      },
    }),
  ];
}

export function useLiquidTemplateEditor({
  value,
  onChange,
  preset,
  singleLine,
  placeholder,
  extraVariables,
  sampleValues,
  minHeightClassName,
  ariaLabel,
  disabled,
}: UseLiquidTemplateEditorParams) {
  const [mode, setMode] = useState<"semantic" | "source">("semantic");
  const [toolbarPickerOpen, setToolbarPickerOpen] = useState(false);
  const [clickedVar, setClickedVar] = useState<ClickedTemplateVariableEvent | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const lastEmittedRef = useRef<string>(value);
  const onChangeRef = useRef(onChange);
  const singleLineRef = useRef(singleLine);
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
    singleLineRef.current = singleLine;
  });

  const variables = useMemo(
    () => getVariablesForPreset(preset, extraVariables),
    [preset, extraVariables],
  );
  const diagnostics = useMemo(() => diagnoseTemplateSyntax(value), [value]);
  const groupedAllVariables = useMemo(() => groupTemplateVariables(variables), [variables]);
  const inline = useLiquidInlinePicker(variables);
  const { closeInlinePicker, inlineOpenRef, inlineRangeRef, inlineIdxRef, inlineFlatRef } = inline;

  const extensions = useMemo(
    () =>
      buildLiquidEditorExtensions({
        placeholder,
        variables,
        sampleValues,
        disabled,
        onVariableClick: setClickedVar,
      }),
    [placeholder, variables, sampleValues, disabled],
  );

  const insertSnippetRef = useRef<(snippet: string, useInlineRange?: boolean) => void>(() => {});
  const editor = useEditor({
    immediatelyRender: false,
    extensions,
    content: textToLineDoc(value, singleLine),
    editable: !disabled,
    editorProps: {
      attributes: {
        ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
        spellcheck: "false",
        class: cn(
          "inkade-composer-prose inkade-tpl-editor outline-none",
          singleLine
            ? "min-h-7 px-2.5 py-1 text-[12.5px] leading-5"
            : cn("px-3 py-2.5", minHeightClassName ?? "min-h-36"),
        ),
      },
      handleKeyDown: (_view, event) =>
        handleInlineEditorKeyDown({
          event,
          singleLine: singleLineRef.current,
          inlineOpen: inlineOpenRef.current,
          items: inlineFlatRef.current,
          activeIdx: inlineIdxRef.current,
          setActiveIdx: inline.setInlineActiveIdx,
          insertSnippet: insertSnippetRef.current,
          closeInlinePicker,
        }),
      handleDOMEvents: {
        blur: () => {
          window.setTimeout(() => {
            if (inlineOpenRef.current) closeInlinePicker();
          }, 120);
          return false;
        },
      },
    },
    onUpdate: ({ editor: instance }) => {
      const serialized = lineDocToText(instance.state.doc, singleLineRef.current);
      if (serialized !== lastEmittedRef.current) {
        lastEmittedRef.current = serialized;
        onChangeRef.current(serialized);
      }
      syncInlineTriggerFromEditor({
        instance,
        inlineRangeRef,
        inlineOpenRef,
        setInlineTriggerRange: inline.setInlineTriggerRange,
        setInlineQuery: inline.setInlineQuery,
        setInlineAnchorRect: inline.setInlineAnchorRect,
        setInlinePickerOpen: inline.setInlinePickerOpen,
        closeInlinePicker,
      });
    },
    onSelectionUpdate: ({ editor: instance }) => {
      if (!inlineOpenRef.current) return;
      const { from } = instance.state.selection;
      const range = inlineRangeRef.current;
      if (!range || from < range.from || from > range.to + 40) closeInlinePicker();
    },
  });

  useEffect(() => {
    if (!editor || value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    editor.commands.setContent(textToLineDoc(value, singleLine), { emitUpdate: false });
  }, [editor, singleLine, value]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  const insertSnippet = useCallback(
    (snippet: string, useInlineRange = false) => {
      if (disabled) return;
      if (mode === "source") {
        const el = sourceTextareaRef.current;
        if (!el) {
          onChange(`${value}${snippet}`);
          return;
        }
        const start = el.selectionStart ?? value.length;
        const end = el.selectionEnd ?? value.length;
        const next = `${value.slice(0, start)}${snippet}${value.slice(end)}`;
        lastEmittedRef.current = next;
        onChange(next);
        window.requestAnimationFrame(() => {
          el.focus();
          const pos = start + snippet.length;
          el.setSelectionRange(pos, pos);
        });
        setToolbarPickerOpen(false);
        return;
      }
      insertSnippetIntoEditor({
        editor,
        snippet,
        useInlineRange,
        inlineRangeRef,
        closeInlinePicker,
        setToolbarPickerOpen,
      });
    },
    [closeInlinePicker, disabled, editor, inlineRangeRef, mode, onChange, value],
  );
  useLayoutEffect(() => {
    insertSnippetRef.current = insertSnippet;
  }, [insertSnippet]);

  const clickedSample = useMemo(() => {
    if (!clickedVar) return undefined;
    const root = parseVariableExpression(clickedVar.inner).root;
    const spec = variables.find((v) => v.token === root);
    return sampleValues?.[root] ?? spec?.sample;
  }, [clickedVar, variables, sampleValues]);

  const handleSourceChange = useCallback(
    (next: string) => {
      lastEmittedRef.current = next;
      onChange(next);
    },
    [onChange],
  );

  return {
    mode,
    setMode,
    toolbarPickerOpen,
    setToolbarPickerOpen,
    inlinePickerOpen: inline.inlinePickerOpen,
    inlineActiveIdx: inline.inlineActiveIdx,
    setInlineActiveIdx: inline.setInlineActiveIdx,
    inlineAnchorRect: inline.inlineAnchorRect,
    inlineGroupedVariables: inline.inlineGroupedVariables,
    inlineFlatVariables: inline.inlineFlatVariables,
    groupedAllVariables,
    diagnostics,
    showDiagnostics,
    setShowDiagnostics,
    clickedVar,
    setClickedVar,
    clickedSample,
    sourceTextareaRef,
    rootRef,
    editor,
    insertSnippet,
    handleSourceChange,
  };
}
