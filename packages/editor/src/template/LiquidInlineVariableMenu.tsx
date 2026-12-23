"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { cn, GlideHighlight, Kbd } from "@inkade/ui/primitives";
import type React from "react";
import { FloatingTriggerMenu } from "../core/FloatingTriggerMenu.tsx";
import {
  getTemplateCategoryLabelKey,
  type GroupedTemplateVariables,
} from "./liquid-template-editor-helpers.ts";
import type { TemplateVariableSpec } from "./template-catalog.ts";

export interface LiquidInlineVariableMenuProps {
  readonly open: boolean;
  readonly anchorRect: DOMRect | null;
  readonly contextElement: React.RefObject<HTMLElement | null>;
  readonly groupedVariables: readonly GroupedTemplateVariables[];
  readonly flatVariables: readonly TemplateVariableSpec[];
  readonly activeIndex: number;
  readonly sampleValues?: Readonly<Record<string, string>> | undefined;
  readonly onHoverIndex: (index: number) => void;
  readonly onSelectSnippet: (snippet: string) => void;
}

export function LiquidInlineVariableMenu({
  open,
  anchorRect,
  contextElement,
  groupedVariables,
  flatVariables,
  activeIndex,
  sampleValues,
  onHoverIndex,
  onSelectSnippet,
}: LiquidInlineVariableMenuProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <FloatingTriggerMenu
      anchorRect={anchorRect}
      className="w-[23.5rem]"
      contextElement={contextElement}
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
      isEmpty={flatVariables.length === 0}
      listClassName="max-h-[224px] p-0 px-1 py-1"
      open={open}
      portal
      selectedIndex={activeIndex}
    >
      <GlideHighlight
        className="flex flex-col"
        highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
        mode="pointer"
      >
        {groupedVariables.map((group) => (
          <div className="flex flex-col" key={group.category}>
            <div className="flex h-6 shrink-0 items-center px-2 text-[10.5px] font-semibold tracking-wide text-muted-foreground">
              {t(getTemplateCategoryLabelKey(group.category))}
            </div>
            {group.items.map((item) => {
              const idx = flatVariables.indexOf(item);
              const isActive = idx === activeIndex;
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
                  onClick={() => onSelectSnippet(item.insertText)}
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerEnter={() => onHoverIndex(idx)}
                  type="button"
                >
                  <span className="inline-flex min-w-0 items-center">
                    <span className="max-w-full truncate rounded bg-[color-mix(in_srgb,var(--info)_12%,transparent)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--info-text)]">
                      {`{{${item.token}}}`}
                    </span>
                  </span>
                  <span className="truncate font-medium">{t(item.labelKey)}</span>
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
  );
}
