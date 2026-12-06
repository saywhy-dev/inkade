"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { EditorPopoverSurface } from "@inkade/ui/composites";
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
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Textarea,
  cn,
} from "@inkade/ui/primitives";
import { EditorContent, useEditor } from "@tiptap/react";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createInkadeBaseExtensions } from "../core/extensions/create-base-extensions.ts";
import { sanitizeSerializedMarkdown, unescapeTemplateMustaches } from "../markdown/code-mask.ts";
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

function normalizeTemplateOutput(raw: string, singleLine: boolean): string {
  const unescaped = unescapeTemplateMustaches(sanitizeSerializedMarkdown(raw));
  return singleLine ? unescaped.replace(/\r?\n/g, " ").trim() : unescaped;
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
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerActiveIdx, setPickerActiveIdx] = useState(0);
  const [activeTriggerRange, setActiveTriggerRange] = useState<{
    readonly from: number;
    readonly to: number;
  } | null>(null);
  const [clickedVar, setClickedVar] = useState<ClickedTemplateVariableEvent | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);

  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastEmittedRef = useRef<string>(value);
  const onChangeRef = useRef(onChange);
  useLayoutEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const variables = useMemo(
    () => getVariablesForPreset(preset, extraVariables),
    [preset, extraVariables],
  );

  const diagnostics = useMemo(() => diagnoseTemplateSyntax(value), [value]);

  const filteredVariables = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    return variables.filter(
      (v) =>
        !q ||
        v.token.toLowerCase().includes(q) ||
        v.labelZh.toLowerCase().includes(q) ||
        v.labelEn.toLowerCase().includes(q),
    );
  }, [variables, pickerQuery]);

  const groupedVariables = useMemo(() => {
    const order: readonly TemplateVariableCategory[] = ["basic", "content", "dynamic", "ai"];
    const groups: Array<{
      readonly category: TemplateVariableCategory;
      readonly items: readonly TemplateVariableSpec[];
    }> = [];
    for (const cat of order) {
      const items = filteredVariables.filter((v) => v.category === cat);
      if (items.length > 0) groups.push({ category: cat, items });
    }
    return groups;
  }, [filteredVariables]);

  const flatVariables = useMemo(
    () => groupedVariables.flatMap((g) => g.items),
    [groupedVariables],
  );

  useEffect(() => {
    setPickerActiveIdx(0);
  }, [pickerQuery, pickerOpen]);

  const extensions = useMemo(
    () => [
      ...createInkadeBaseExtensions({
        preset: singleLine ? "inline" : "composer",
        placeholder,
        extraExtensions: [
          TemplateTokenDecorationExtension.configure({
            variables,
            locale,
            sampleValues,
            onVariableClick: (ev) => {
              if (!disabled) setClickedVar(ev);
            },
          }),
        ],
      }),
    ],
    [singleLine, placeholder, variables, locale, sampleValues, disabled],
  );

  const editor = useEditor({
    extensions,
    content: value,
    contentType: "markdown",
    editable: !disabled,
    editorProps: {
      attributes: {
        ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
        class: cn(
          "inkade-composer-prose outline-none",
          singleLine
            ? "min-h-7 px-2.5 py-1 text-xs leading-5"
            : cn("px-3 py-2 text-xs leading-relaxed", minHeightClassName ?? "min-h-36"),
        ),
      },
      handleKeyDown: (_view, event) => {
        if (event.isComposing || event.keyCode === 229) return false;
        if (singleLine && event.key === "Enter" && !pickerOpen) {
          event.preventDefault();
          return true;
        }
        if (pickerOpen && flatVariables.length > 0) {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setPickerActiveIdx((prev) => (prev + 1) % flatVariables.length);
            return true;
          }
          if (event.key === "ArrowUp") {
            event.preventDefault();
            setPickerActiveIdx((prev) => (prev <= 0 ? flatVariables.length - 1 : prev - 1));
            return true;
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setPickerOpen(false);
            setActiveTriggerRange(null);
            return true;
          }
        }
        return false;
      },
    },
    onUpdate: ({ editor: instance }) => {
      const serialized = normalizeTemplateOutput(instance.getMarkdown(), singleLine);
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
        setActiveTriggerRange({ from: from - triggerLen, to: from });
        setPickerQuery(match[1] ?? "");
        setPickerOpen(true);
      } else if (activeTriggerRange !== null) {
        setActiveTriggerRange(null);
        setPickerOpen(false);
      }
    },
  });

  // Sync external value mutations (e.g. switching template or resetting form) into Tiptap
  useEffect(() => {
    if (!editor) return;
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    editor.commands.setContent(value, { contentType: "markdown", emitUpdate: false });
  }, [editor, value]);

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  const insertSnippet = useCallback(
    (snippet: string) => {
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
        return;
      }

      if (!editor) return;
      if (activeTriggerRange) {
        editor
          .chain()
          .focus()
          .insertContentAt(activeTriggerRange, snippet)
          .run();
      } else {
        editor.chain().focus().insertContent(snippet).run();
      }
      setPickerOpen(false);
      setActiveTriggerRange(null);
      setPickerQuery("");
    },
    [disabled, mode, value, onChange, editor, activeTriggerRange],
  );

  // Allow Enter key while inline trigger menu is open to insert the highlighted variable
  useEffect(() => {
    if (!pickerOpen || mode !== "semantic" || !editor) return;
    const dom = editor.view.dom;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" && flatVariables[pickerActiveIdx]) {
        event.preventDefault();
        event.stopPropagation();
        insertSnippet(flatVariables[pickerActiveIdx].insertText);
      }
    };
    dom.addEventListener("keydown", onKeyDown, true);
    return () => dom.removeEventListener("keydown", onKeyDown, true);
  }, [pickerOpen, mode, editor, flatVariables, pickerActiveIdx, insertSnippet]);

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
    return sampleValues?.[root] ?? variables.find((v) => v.token === root)?.sample;
  }, [clickedVar, sampleValues, variables]);

  return (
    <div
      className={cn(
        "relative flex w-full flex-col rounded-[var(--radius-control)] border border-input bg-background shadow-xs/5 transition-[border-color,box-shadow] duration-[var(--duration-quick)] focus-within:border-[var(--border-focus)] focus-within:ring-2 focus-within:ring-[var(--border-focus)]/20",
        className,
      )}
      data-testid={testId}
    >
      {showToolbar ? (
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border/60 bg-muted/25 px-2 py-1">
          <div className="flex flex-wrap items-center gap-1">
            <Button
              className="h-6 px-1.5 text-[11px]"
              disabled={disabled}
              onClick={() => {
                setActiveTriggerRange(null);
                setPickerQuery("");
                setPickerOpen((prev) => !prev);
              }}
              size="xs"
              type="button"
              variant="outline"
            >
              <CodeIcon className="size-3" />
              <span>{t("templateEditor.insertVariableBtn")}</span>
            </Button>

            {preset === "clipper" ? (
              <Button
                className="h-6 px-1.5 text-[11px]"
                disabled={disabled}
                onClick={() =>
                  insertSnippet(`{{"${t("templateEditor.promptPlaceholder")}"}}`)
                }
                size="xs"
                type="button"
                variant="outline"
              >
                <SparklesIcon className="size-3" />
                <span>{t("templateEditor.insertPromptBtn")}</span>
              </Button>
            ) : null}

            {!singleLine ? (
              <>
                <Button
                  className="h-6 px-1.5 text-[11px]"
                  disabled={disabled}
                  onClick={() => insertSnippet("{% if author %}\n\n{% endif %}")}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <GitBranchIcon className="size-3" />
                  <span>{t("templateEditor.insertIfBtn")}</span>
                </Button>
                <Button
                  className="h-6 px-1.5 text-[11px]"
                  disabled={disabled}
                  onClick={() => insertSnippet("{% for item in highlights %}\n- {{item}}\n{% endfor %}")}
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
            {diagnostics.length > 0 ? (
              <button
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-[11px] font-medium text-[var(--warning-text)]"
                onClick={() => setShowDiagnostics((prev) => !prev)}
                type="button"
              >
                <AlertTriangleIcon className="size-3" />
                <span>{t("templateEditor.syntaxIssueCount", { count: diagnostics.length })}</span>
              </button>
            ) : !singleLine ? (
              <Badge className="gap-1 text-[10.5px]" size="sm" variant="secondary">
                <CheckIcon className="size-2.5 text-[var(--success-text)]" />
                <span>{t("templateEditor.syntaxOkBadge")}</span>
              </Badge>
            ) : null}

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
            "w-full border-0 bg-transparent font-mono text-xs leading-relaxed shadow-none focus-visible:ring-0",
            singleLine ? "min-h-7 px-2.5 py-1" : (minHeightClassName ?? "min-h-36 px-3 py-2"),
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

      {pickerOpen ? (
        <div className="absolute left-2 top-full z-[var(--z-popup)] mt-1">
          <EditorPopoverSurface className="w-80 gap-2 text-xs" density="menu">
            <div className="flex items-center justify-between gap-2 px-1">
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("templateEditor.variableMenuTitle")}
              </span>
            </div>
            <Input
              autoFocus={activeTriggerRange === null}
              onChange={(e) => setPickerQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setPickerOpen(false);
                  setActiveTriggerRange(null);
                  return;
                }
                if (e.key === "ArrowDown" && flatVariables.length > 0) {
                  e.preventDefault();
                  setPickerActiveIdx((prev) => (prev + 1) % flatVariables.length);
                  return;
                }
                if (e.key === "ArrowUp" && flatVariables.length > 0) {
                  e.preventDefault();
                  setPickerActiveIdx((prev) =>
                    prev <= 0 ? flatVariables.length - 1 : prev - 1,
                  );
                  return;
                }
                if (e.key === "Enter" && flatVariables[pickerActiveIdx]) {
                  e.preventDefault();
                  insertSnippet(flatVariables[pickerActiveIdx].insertText);
                }
              }}
              placeholder={t("templateEditor.variableSearchPlaceholder")}
              size="xs"
              value={pickerQuery}
            />
            <div className="flex max-h-56 flex-col gap-1.5 overflow-y-auto">
              {groupedVariables.length === 0 ? (
                <p className="px-2 py-3 text-center text-[11px] text-muted-foreground">
                  {t("templateEditor.variableEmpty")}
                </p>
              ) : (
                groupedVariables.map((group) => (
                  <div className="flex flex-col gap-0.5" key={group.category}>
                    <div className="px-1.5 pt-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                      {categoryLabel(group.category)}
                    </div>
                    {group.items.map((item) => {
                      const idx = flatVariables.indexOf(item);
                      const isActive = idx === pickerActiveIdx;
                      const preview = sampleValues?.[item.token] ?? item.sample;
                      return (
                        <button
                          className={cn(
                            "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors duration-[var(--duration-micro)]",
                            isActive
                              ? "bg-accent text-accent-foreground"
                              : "hover:bg-accent/70 hover:text-accent-foreground",
                          )}
                          key={item.token}
                          onClick={() => insertSnippet(item.insertText)}
                          onMouseDown={(e) => e.preventDefault()}
                          onPointerEnter={() => setPickerActiveIdx(idx)}
                          type="button"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="shrink-0 rounded bg-primary/10 px-1 py-0.5 font-mono text-[10.5px] font-medium text-[var(--info-text)]">
                              {`{{${item.token}}}`}
                            </span>
                            <span className="truncate font-medium">
                              {locale === "zh" ? item.labelZh : item.labelEn}
                            </span>
                          </span>
                          <span className="max-w-24 shrink-0 truncate text-[10.5px] text-muted-foreground">
                            {preview}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </EditorPopoverSurface>
        </div>
      ) : null}

      {clickedVar && mode === "semantic" && editor ? (
        <div className="absolute right-2 top-10 z-[var(--z-popup)]">
          <FilterPipelinePopover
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
        </div>
      ) : null}
    </div>
  );
}
