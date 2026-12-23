"use client";

import { cn, Textarea } from "@inkade/ui/primitives";
import { EditorContent } from "@tiptap/react";
import type React from "react";
import { FilterPipelinePopover } from "./FilterPipelinePopover.tsx";
import { lineDocToText, textToLineDoc } from "./liquid-template-editor-helpers.ts";
import { LiquidInlineVariableMenu } from "./LiquidInlineVariableMenu.tsx";
import { LiquidTemplateToolbar } from "./LiquidTemplateToolbar.tsx";
import type { TemplateEditorPreset, TemplateVariableSpec } from "./template-catalog.ts";
import { useLiquidTemplateEditor } from "./useLiquidTemplateEditor.ts";

export { lineDocToText, textToLineDoc };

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
  const state = useLiquidTemplateEditor({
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
  });

  return (
    <div
      className={cn("relative flex w-full flex-col", className)}
      data-disabled={disabled ? "true" : undefined}
      data-inkade-field="surface"
      data-slot="liquid-template-editor"
      data-testid={testId}
      ref={state.rootRef}
    >
      {showToolbar && !singleLine ? (
        <LiquidTemplateToolbar
          diagnostics={state.diagnostics}
          disabled={disabled}
          groupedAllVariables={state.groupedAllVariables}
          mode={state.mode}
          onChangeMode={state.setMode}
          onInsertSnippet={state.insertSnippet}
          onToggleDiagnostics={() => state.setShowDiagnostics((v) => !v)}
          onToolbarPickerOpenChange={state.setToolbarPickerOpen}
          preset={preset}
          sampleValues={sampleValues}
          showDiagnostics={state.showDiagnostics}
          showModeToggle={showModeToggle}
          toolbarPickerOpen={state.toolbarPickerOpen}
        />
      ) : null}

      {state.mode === "source" ? (
        <Textarea
          aria-label={ariaLabel}
          className={cn(
            "w-full border-0 bg-transparent font-mono text-[12.5px] leading-relaxed shadow-none focus-visible:ring-0",
            singleLine ? "min-h-7 px-2.5 py-1" : (minHeightClassName ?? "min-h-36 px-3 py-2.5"),
          )}
          disabled={disabled}
          onChange={(e) => state.handleSourceChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Tab") {
              e.preventDefault();
              state.insertSnippet("  ");
            }
          }}
          placeholder={placeholder}
          ref={state.sourceTextareaRef}
          unstyled
          value={value}
        />
      ) : (
        <EditorContent editor={state.editor} />
      )}

      <LiquidInlineVariableMenu
        activeIndex={state.inlineActiveIdx}
        anchorRect={state.inlineAnchorRect}
        contextElement={state.rootRef}
        flatVariables={state.inlineFlatVariables}
        groupedVariables={state.inlineGroupedVariables}
        onHoverIndex={state.setInlineActiveIdx}
        onSelectSnippet={(snippet) => state.insertSnippet(snippet, true)}
        open={state.inlinePickerOpen && state.mode === "semantic"}
        sampleValues={sampleValues}
      />

      {state.clickedVar && state.mode === "semantic" && state.editor ? (
        <FilterPipelinePopover
          anchorElement={state.rootRef}
          anchorRect={state.clickedVar.anchorRect}
          innerExpr={state.clickedVar.inner}
          onApply={(nextRaw) => {
            const targetVar = state.clickedVar;
            if (!targetVar) return;
            state.editor
              ?.chain()
              .focus()
              .insertContentAt({ from: targetVar.from, to: targetVar.to }, nextRaw)
              .run();
          }}
          onClose={() => state.setClickedVar(null)}
          sampleValue={state.clickedSample}
        />
      ) : null}
    </div>
  );
}
