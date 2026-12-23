"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { AlertTriangleIcon, CheckIcon, CodeIcon, GitBranchIcon, SparklesIcon } from "@inkade/ui/icons";
import { InlineCallout } from "@inkade/ui/composites";
import {
  Badge,
  Button,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui/primitives";
import type React from "react";
import {
  getTemplateCategoryLabelKey,
  type GroupedTemplateVariables,
} from "./liquid-template-editor-helpers.ts";
import type { TemplateEditorPreset, TemplateSyntaxDiagnostic } from "./template-catalog.ts";

export interface LiquidTemplateToolbarProps {
  readonly preset: TemplateEditorPreset;
  readonly disabled: boolean;
  readonly showModeToggle: boolean;
  readonly mode: "semantic" | "source";
  readonly onChangeMode: (mode: "semantic" | "source") => void;
  readonly toolbarPickerOpen: boolean;
  readonly onToolbarPickerOpenChange: (open: boolean) => void;
  readonly groupedAllVariables: readonly GroupedTemplateVariables[];
  readonly sampleValues?: Readonly<Record<string, string>> | undefined;
  readonly onInsertSnippet: (snippet: string, useInlineRange?: boolean) => void;
  readonly diagnostics: readonly TemplateSyntaxDiagnostic[];
  readonly showDiagnostics: boolean;
  readonly onToggleDiagnostics: () => void;
}

export function LiquidTemplateToolbar({
  preset,
  disabled,
  showModeToggle,
  mode,
  onChangeMode,
  toolbarPickerOpen,
  onToolbarPickerOpenChange,
  groupedAllVariables,
  sampleValues,
  onInsertSnippet,
  diagnostics,
  showDiagnostics,
  onToggleDiagnostics,
}: LiquidTemplateToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const renderDiagnostic = (diag: TemplateSyntaxDiagnostic): string => {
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

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[var(--inkade-divider)] bg-muted/20 px-2 py-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <Popover onOpenChange={onToolbarPickerOpenChange} open={toolbarPickerOpen}>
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
                    <CommandGroup
                      heading={t(getTemplateCategoryLabelKey(group.category))}
                      key={group.category}
                    >
                      {group.items.map((item) => {
                        const preview = sampleValues?.[item.token] ?? item.sample;
                        const label = t(item.labelKey);
                        return (
                          <CommandItem
                            key={item.token}
                            onSelect={() => onInsertSnippet(item.insertText, false)}
                            value={`${item.token} ${label}`}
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
                onClick={() => onInsertSnippet(`{{"${t("templateEditor.promptPlaceholder")}"}}`)}
                size="xs"
                type="button"
                variant="ghost"
              >
                <SparklesIcon className="size-3" />
                <span>{t("templateEditor.insertPromptBtn")}</span>
              </Button>
              <Button
                disabled={disabled}
                onClick={() => onInsertSnippet("{% if author %}\n> Author: {{author}}\n{% endif %}")}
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
                  onInsertSnippet("{% for item in highlights %}\n- {{item}}\n{% endfor %}")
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
              onClick={onToggleDiagnostics}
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
                onClick={() => onChangeMode("semantic")}
                pressed={mode === "semantic"}
              >
                {t("templateEditor.modeSemantic")}
              </SegmentedControlItem>
              <SegmentedControlItem
                onClick={() => onChangeMode("source")}
                pressed={mode === "source"}
              >
                {t("templateEditor.modeSource")}
              </SegmentedControlItem>
            </SegmentedControl>
          ) : null}
        </div>
      </div>

      {showDiagnostics && diagnostics.length > 0 ? (
        <InlineCallout
          className="rounded-none border-x-0 border-t-0 px-2.5 py-1.5"
          role="alert"
          tone="warning"
        >
          <div className="flex flex-col gap-0.5">
            {diagnostics.map((diag, idx) => (
              <div className="flex items-center gap-1.5" key={`${diag.code}-${idx}`}>
                <AlertTriangleIcon className="size-3 shrink-0" />
                <span>{renderDiagnostic(diag)}</span>
              </div>
            ))}
          </div>
        </InlineCallout>
      ) : null}
    </>
  );
}
