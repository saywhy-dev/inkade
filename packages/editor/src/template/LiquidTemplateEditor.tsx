"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import {
  AlertTriangleIcon,
  CheckIcon,
  CodeIcon,
  GitBranchIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import {
  Badge,
  Button,
  cn,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  GlideHighlight,
  Kbd,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
  Textarea,
} from "@inkade/ui/primitives";
import Placeholder from "@tiptap/extension-placeholder";
import type { JSONContent } from "@tiptap/react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FloatingTriggerMenu, toDomRect } from "../core/FloatingTriggerMenu.tsx";
import { FilterPipelinePopover } from "./FilterPipelinePopover.tsx";
import {
  TemplateTokenDecorationExtension,
  type ClickedTemplateVariableEvent,
} from "./TemplateTokenDecorationExtension.ts";
import {
  diagnoseTemplateSyntax,
  getVariablesForPreset,
  parseVariableExpression,
  type TemplateEditorPreset,
  type TemplateVariableCategory,
  type TemplateVariableSpec,
} from "./template-catalog.ts";

export interface LiquidTemplateEditorProps {
  readonly value: string;
  readonly onChange: (nextValue: string) => void;
  readonly preset?: TemplateEditorPreset | undefined;
  readonly singleLine?: boolean | undefined;
  readonly placeholder?: string | undefined;
  readonly extraVariables?: readonly TemplateVariableSpec[] | undefined;
  readonly sampleValues?: Readonly<Record<string, string>> | undefined;
  readonly showModeToggle?: boolean | undefined;
  readonly showToolbar?: boolean | undefined;
  readonly minHeightClassName?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly testId?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
}

/** Lossless plain-line conversion: every `\n` maps 1:1 to a ProseMirror paragraph node. */
export function textToLineDoc(raw: string, singleLine: boolean): JSONContent {
  const normalized = singleLine ? raw.replace(/\r?\n/g, " ") : raw;
  const lines = normalized.split(/\r?\n/);
  return {
    type: "doc",
    content: lines.map((line) =>
      line.length > 0
        ? { type: "paragraph", content: [{ type: "text", text: line }] }
        : { type: "paragraph" },
    ),
  };
}

/** Lossless serialization back to raw Liquid + Markdown text. */
export function lineDocToText(doc: ProseMirrorNode, singleLine: boolean): string {
  const lines: string[] = [];
  doc.forEach((node) => {
    lines.push(node.textContent);
  });
  const joined = lines.join("\n");
  return singleLine ? joined.replace(/\r?\n/g, " ") : joined;
}

export function LiquidTemplateEditor({
  value,
  onChange,
  preset = "clipper",
  singleLine = false,
  placeholder,
  extraVariables,
  sampleValues,
  showModeToggle = !singleLine,
  showToolbar = true,
  minHeightClassName,
  ariaLabel,
  testId,
  disabled = false,
  className,
}: LiquidTemplateEditorProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale: "zh" | "en" = i18n.language.toLowerCase().startsWith("en") ? "en" : "zh";
  const [mode, setMode] = useState<"semantic" | "source">("semantic");
  const [toolbarPickerOpen, setToolbarPickerOpen] = useState(false);

  // Inline `{{` trigger menu state (ref-mirrored to prevent stale closures inside useEditor)
  const [inlinePickerOpen, setInlinePickerOpen] = useState(false);
  const [inlineQuery, setInlineQuery] = useState("");
  const [inlineActiveIdx, setInlineActiveIdx] = useState(0);
  const [inlineAnchorRect, setInlineAnchorRect] = useState<DOMRect | null>(null);
  const [inlineTriggerRange, setInlineTriggerRange] = useState<{
    readonly from: number;
    readonly to: number;
  } | null>(null);

  const [clickedVar, setClickedVar] = useState<ClickedTemplateVariableEvent | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastEmittedRef = useRef<string>(value);
  const onChangeRef = useRef(onChange);
  const singleLineRef = useRef(singleLine);
  const inlineOpenRef = useRef(inlinePickerOpen);
  const inlineRangeRef = useRef(inlineTriggerRange);
  const inlineIdxRef = useRef(inlineActiveIdx);

  useLayoutEffect(() => {
    onChangeRef.current = onChange;
    singleLineRef.current = singleLine;
    inlineOpenRef.current = inlinePickerOpen;
    inlineRangeRef.current = inlineTriggerRange;
    inlineIdxRef.current = inlineActiveIdx;
  });

  const variables = useMemo(
    () => getVariablesForPreset(preset, extraVariables),
    [preset, extraVariables],
  );

  const diagnostics = useMemo(() => diagnoseTemplateSyntax(value), [value]);

  const inlineFilteredVariables = useMemo(() => {
    const q = inlineQuery.trim().toLowerCase();
    return variables.filter(
      (v) =>
        !q ||
        v.token.toLowerCase().includes(q) ||
        v.labelZh.toLowerCase().includes(q) ||
        v.labelEn.toLowerCase().includes(q),
    );
  }, [variables, inlineQuery]);

  const groupedAllVariables = useMemo(() => {
    const order: readonly TemplateVariableCategory[] = ["basic", "content", "dynamic", "ai"];
    return order
      .map((cat) => ({
        category: cat,
        items: variables.filter((v) => v.category === cat),
      }))
      .filter((g) => g.items.length > 0);
  }, [variables]);

  const inlineGroupedVariables = useMemo(() => {
    const order: readonly TemplateVariableCategory[] = ["basic", "content", "dynamic", "ai"];
    return order
      .map((cat) => ({
        category: cat,
        items: inlineFilteredVariables.filter((v) => v.category === cat),
      }))
      .filter((g) => g.items.length > 0);
  }, [inlineFilteredVariables]);

  const inlineFlatVariables = useMemo(
    () => inlineGroupedVariables.flatMap((g) => g.items),
    [inlineGroupedVariables],
  );
  const inlineFlatRef = useRef(inlineFlatVariables);
  useLayoutEffect(() => {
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

  const extensions = useMemo(
    () => [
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
      ...(placeholder
        ? [
            Placeholder.configure({
              showOnlyCurrent: true,
              includeChildren: false,
              placeholder,
            }),
          ]
        : []),
      TemplateTokenDecorationExtension.configure({
        variables,
        locale,
        sampleValues,
        onVariableClick: (ev) => {
          if (!disabled) setClickedVar(ev);
        },
      }),
    ],
    [placeholder, variables, locale, sampleValues, disabled],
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
      handleKeyDown: (_view, event) => {
        if (event.isComposing || event.keyCode === 229) return false;
        if (singleLineRef.current && event.key === "Enter" && !inlineOpenRef.current) {
          event.preventDefault();
          return true;
        }
        if (inlineOpenRef.current) {
          const items = inlineFlatRef.current;
          if (event.key === "ArrowDown" && items.length > 0) {
            event.preventDefault();
            setInlineActiveIdx((prev) => (prev + 1) % items.length);
            return true;
          }
          if (event.key === "ArrowUp" && items.length > 0) {
            event.preventDefault();
            setInlineActiveIdx((prev) => (prev <= 0 ? items.length - 1 : prev - 1));
            return true;
          }
          if (event.key === "Enter" && items[inlineIdxRef.current]) {
            event.preventDefault();
            insertSnippetRef.current(items[inlineIdxRef.current]!.insertText, true);
            return true;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            closeInlinePicker();
            return true;
          }
        }
        return false;
      },
      handleDOMEvents: {
        blur: () => {
          // Delay slightly so mousedown->click on FloatingTriggerMenu items executes before closing
          window.setTimeout(() => {
            if (inlineOpenRef.current) {
              closeInlinePicker();
            }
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

      // Detect inline `{{query` trigger right before cursor
      const { from } = instance.state.selection;
      const $from = instance.state.selection.$from;
      const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
      const match = /\{\{([a-zA-Z0-9_:.-]*)$/.exec(textBefore);
      if (match) {
        const triggerLen = match[0].length;
        setInlineTriggerRange({ from: from - triggerLen, to: from });
        setInlineQuery(match[1] ?? "");
        try {
          const coords = instance.view.coordsAtPos(from);
          setInlineAnchorRect(toDomRect(coords));
        } catch {
          setInlineAnchorRect(null);
        }
        setInlinePickerOpen(true);
      } else if (inlineRangeRef.current !== null || inlineOpenRef.current) {
        closeInlinePicker();
      }
    },
    onSelectionUpdate: ({ editor: instance }) => {
      if (!inlineOpenRef.current) return;
      const { from } = instance.state.selection;
      const range = inlineRangeRef.current;
      if (!range || from < range.from || from > range.to + 40) {
        closeInlinePicker();
      }
    },
  });

  // Sync external value mutations (e.g. switching template or resetting form) into Tiptap losslessly
  useEffect(() => {
    if (!editor) return;
    if (value === lastEmittedRef.current) return;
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
      if (range) {
        editor.chain().focus().insertContentAt(range, contentToInsert).run();
      } else {
        editor.chain().focus().insertContent(contentToInsert).run();
      }
      closeInlinePicker();
      setToolbarPickerOpen(false);
    },
    [closeInlinePicker, disabled, editor, mode, onChange, value],
  );

  useLayoutEffect(() => {
    insertSnippetRef.current = insertSnippet;
  }, [insertSnippet]);

  const categoryLabel = (category: TemplateVariableCategory): string => {
    switch (category) {
      case "basic":
        return t("templateEditor.categoryBasic");
      case "content":
        return t("templateEditor.categoryContent");
      case "dynamic":
        return t("templateEditor.categoryDynamic");
      case "ai":
        return t("templateEditor.categoryAi");
    }
  };

  const formatDiagnostic = (diag: (typeof diagnostics)[number]): string => {
    switch (diag.code) {
      case "unclosed-mustache":
        return t("templateEditor.unclosedMustacheError");
      case "unclosed-tag":
        return t("templateEditor.unclosedTagError");
      case "unbalanced-block":
        return t("templateEditor.unbalancedBlockError", { block: diag.detail ?? "" });
      case "unknown-filter":
        return t("templateEditor.unknownFilterWarning", { name: diag.detail ?? "" });
    }
  };

  const clickedSample = useMemo(() => {
    if (!clickedVar) return undefined;
    const root = parseVariableExpression(clickedVar.inner).root;
    const spec = variables.find((v) => v.token === root);
    return sampleValues?.[root] ?? spec?.sample;
  }, [clickedVar, variables, sampleValues]);

  return (
    <div
      className={cn(
        "relative flex w-full flex-col rounded-[var(--radius-control)] border border-input bg-card transition-[border-color,box-shadow] duration-[var(--duration-quick)]",
        "hover:border-[color-mix(in_oklab,var(--input)_72%,var(--foreground)_28%)] focus-within:border-[color-mix(in_oklab,var(--primary)_72%,var(--foreground)_28%)] focus-within:ring-1 focus-within:ring-[color-mix(in_oklab,var(--primary)_26%,transparent)]",
        disabled && "opacity-60",
        className,
      )}
      data-slot="liquid-template-editor"
      data-testid={testId}
    >
      {showToolbar && !singleLine ? (
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--inkade-divider)] bg-muted/20 px-2 py-1.5">
          <div className="flex flex-wrap items-center gap-1">
            <Popover onOpenChange={setToolbarPickerOpen} open={toolbarPickerOpen}>
              <PopoverTrigger
                render={
                  <Button
                    aria-label={t("templateEditor.insertVariableBtn")}
                    disabled={disabled}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    <CodeIcon className="size-3" />
                    <span>{t("templateEditor.insertVariableBtn")}</span>
                  </Button>
                }
              />
              <PopoverPopup align="start" className="w-[23.5rem] p-0" sideOffset={6}>
                <Command className="bg-transparent">
                  <CommandInput placeholder={t("templateEditor.variableSearchPlaceholder")} />
                  <CommandList className="max-h-64">
                    <CommandEmpty>{t("templateEditor.variableEmpty")}</CommandEmpty>
                    {groupedAllVariables.map((group) => (
                      <CommandGroup heading={categoryLabel(group.category)} key={group.category}>
                        {group.items.map((item) => {
                          const preview = sampleValues?.[item.token] ?? item.sample;
                          const label = locale === "zh" ? item.labelZh : item.labelEn;
                          return (
                            <CommandItem
                              key={item.token}
                              onSelect={() => insertSnippet(item.insertText, false)}
                              value={`${item.token} ${item.labelZh} ${item.labelEn}`}
                            >
                              <div className="grid w-full min-w-0 grid-cols-[9rem_minmax(0,1fr)_auto] items-center gap-2">
                                <span className="inline-flex min-w-0 items-center">
                                  <span className="max-w-full truncate rounded bg-[color-mix(in_srgb,var(--info)_12%,transparent)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--info-text)]">
                                    {`{{${item.token}}}`}
                                  </span>
                                </span>
                                <span className="truncate text-xs font-medium">{label}</span>
                                <span className="max-w-20 shrink-0 truncate text-right text-[11px] text-muted-foreground">
                                  {preview}
                                </span>
                              </div>
                            </CommandItem>
                          );
                        })}
                      </CommandGroup>
                    ))}
                  </CommandList>
                </Command>
              </PopoverPopup>
            </Popover>

            {preset === "clipper" ? (
              <>
                <Button
                  disabled={disabled}
                  onClick={() => insertSnippet(`{{"${t("templateEditor.promptPlaceholder")}"}}`)}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <SparklesIcon className="size-3" />
                  <span>{t("templateEditor.insertPromptBtn")}</span>
                </Button>
                <Button
                  disabled={disabled}
                  onClick={() => insertSnippet("{% if author %}\n> Author: {{author}}\n{% endif %}")}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <GitBranchIcon className="size-3" />
                  <span>{t("templateEditor.insertIfBtn")}</span>
                </Button>
                <Button
                  disabled={disabled}
                  onClick={() =>
                    insertSnippet("{% for item in highlights %}\n- {{item}}\n{% endfor %}")
                  }
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <span>{t("templateEditor.insertForBtn")}</span>
                </Button>
              </>
            ) : null}
          </div>

          <div className="flex items-center gap-1.5">
            {diagnostics.length === 0 ? (
              <Badge className="gap-1 text-[10.5px]" size="sm" variant="secondary">
                <CheckIcon className="size-2.5 text-[var(--success-text)]" />
                <span>{t("templateEditor.syntaxOkBadge")}</span>
              </Badge>
            ) : (
              <Button
                className="h-5 gap-1 px-1.5 text-[10.5px] text-[var(--warning-text)]"
                onClick={() => setShowDiagnostics((v) => !v)}
                size="xs"
                type="button"
                variant="outline"
              >
                <AlertTriangleIcon className="size-3" />
                <span>{t("templateEditor.syntaxIssueCount", { count: diagnostics.length })}</span>
              </Button>
            )}

            {showModeToggle ? (
              <SegmentedControl size="sm">
                <SegmentedControlItem
                  onClick={() => setMode("semantic")}
                  pressed={mode === "semantic"}
                >
                  {t("templateEditor.modeSemantic")}
                </SegmentedControlItem>
                <SegmentedControlItem
                  onClick={() => setMode("source")}
                  pressed={mode === "source"}
                >
                  {t("templateEditor.modeSource")}
                </SegmentedControlItem>
              </SegmentedControl>
            ) : null}
          </div>
        </div>
      ) : null}

      {showDiagnostics && diagnostics.length > 0 ? (
        <div className="flex flex-col gap-0.5 border-b border-warning/25 bg-warning/8 px-2.5 py-1.5 text-[11px] text-[var(--warning-text)]">
          {diagnostics.map((diag, idx) => (
            <div className="flex items-center gap-1.5" key={`${diag.code}-${idx}`}>
              <AlertTriangleIcon className="size-3 shrink-0" />
              <span>{formatDiagnostic(diag)}</span>
            </div>
          ))}
        </div>
      ) : null}

      {mode === "source" ? (
        <Textarea
          aria-label={ariaLabel}
          className={cn(
            "w-full border-0 bg-transparent font-mono text-[12.5px] leading-relaxed shadow-none focus-visible:ring-0",
            singleLine ? "min-h-7 px-2.5 py-1" : (minHeightClassName ?? "min-h-36 px-3 py-2.5"),
          )}
          disabled={disabled}
          onChange={(e) => {
            const next = e.target.value;
            lastEmittedRef.current = next;
            onChange(next);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Tab") {
              e.preventDefault();
              insertSnippet("  ");
            }
          }}
          placeholder={placeholder}
          ref={sourceTextareaRef}
          unstyled
          value={value}
        />
      ) : (
        <EditorContent editor={editor} />
      )}

      <FloatingTriggerMenu
        anchorRect={inlineAnchorRect}
        className="w-[23.5rem]"
        emptyState={
          <div className="px-2.5 py-3 text-center text-xs text-muted-foreground">
            {t("templateEditor.variableEmpty")}
          </div>
        }
        footer={
          <div className="flex items-center justify-between border-t border-border/60 bg-muted/20 px-2.5 py-1 text-[10.5px] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd>
              <Kbd>⏎</Kbd>
            </span>
            <Kbd>Esc</Kbd>
          </div>
        }
        header={
          <div className="flex items-center justify-between border-b border-border/60 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground">
            <span>{t("templateEditor.variableMenuTitle")}</span>
            <Kbd>{"{{"}</Kbd>
          </div>
        }
        isEmpty={inlineFlatVariables.length === 0}
        listClassName="max-h-[224px] p-0 px-1 py-1"
        open={inlinePickerOpen && mode === "semantic"}
        portal
        selectedIndex={inlineActiveIdx}
      >
        <GlideHighlight
          className="flex flex-col"
          highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
          mode="pointer"
        >
          {inlineGroupedVariables.map((group) => (
            <div className="flex flex-col" key={group.category}>
              <div className="flex h-6 shrink-0 items-center px-2 text-[10.5px] font-semibold tracking-wide text-muted-foreground">
                {categoryLabel(group.category)}
              </div>
              {group.items.map((item) => {
                const idx = inlineFlatVariables.indexOf(item);
                const isActive = idx === inlineActiveIdx;
                const preview = sampleValues?.[item.token] ?? item.sample;
                return (
                  <button
                    className={cn(
                      "relative z-10 grid h-7 w-full shrink-0 cursor-pointer grid-cols-[9rem_minmax(0,1fr)_auto] items-center gap-2 rounded-[var(--radius-menu-item)] px-2 text-left text-xs transition-colors duration-[var(--duration-micro)]",
                      isActive
                        ? "bg-accent text-accent-foreground"
                        : "text-foreground hover:bg-accent/60 hover:text-accent-foreground",
                    )}
                    data-active={isActive ? "true" : undefined}
                    data-glide-item
                    key={item.token}
                    onClick={() => insertSnippet(item.insertText, true)}
                    onMouseDown={(e) => e.preventDefault()}
                    onPointerEnter={() => setInlineActiveIdx(idx)}
                    type="button"
                  >
                    <span className="inline-flex min-w-0 items-center">
                      <span className="max-w-full truncate rounded bg-[color-mix(in_srgb,var(--info)_12%,transparent)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--info-text)]">
                        {`{{${item.token}}}`}
                      </span>
                    </span>
                    <span className="truncate font-medium">
                      {locale === "zh" ? item.labelZh : item.labelEn}
                    </span>
                    <span className="max-w-20 shrink-0 truncate text-right text-[11px] text-muted-foreground">
                      {preview}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </GlideHighlight>
      </FloatingTriggerMenu>

      {clickedVar && mode === "semantic" && editor ? (
        <FilterPipelinePopover
          anchorRect={clickedVar.anchorRect}
          innerExpr={clickedVar.inner}
          locale={locale}
          onApply={(nextRaw) => {
            editor
              .chain()
              .focus()
              .insertContentAt({ from: clickedVar.from, to: clickedVar.to }, nextRaw)
              .run();
          }}
          onClose={() => setClickedVar(null)}
          sampleValue={clickedSample}
        />
      ) : null}
    </div>
  );
}
