"use client";

import { GFM_CALLOUT_SPEC_MAP, GFM_CALLOUT_SPECS, normalizeCalloutKind } from "@inkade/core/pure";
import type { CalloutIconId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import {
  AlertCircleIcon,
  AlertTriangleIcon,
  ChevronDownIcon,
  InfoCircleIcon,
  LightbulbIcon,
  ShieldWarningIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { cn, Popover, PopoverPopup, PopoverTrigger, SelectPopoverList } from "@inkade/ui";
import { useEditorSurface } from "../../core/editor-surface-context.tsx";

const CALLOUT_ICONS: Readonly<Record<CalloutIconId, React.ReactElement>> = {
  info: <InfoCircleIcon className="size-3.5 text-info-text" />,
  lightbulb: <LightbulbIcon className="size-3.5 text-success-text" />,
  "danger-circle": <AlertCircleIcon className="size-3.5 text-brand-subtle-foreground" />,
  "danger-triangle": <AlertTriangleIcon className="size-3.5 text-warning-text" />,
  "shield-warning": <ShieldWarningIcon className="size-3.5 text-destructive-text" />,
};

export function CalloutNodeView({
  node,
  updateAttributes,
}: ReactNodeViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { readOnly } = useEditorSurface();
  const [pickerOpen, setPickerOpen] = useState(false);
  const kind = normalizeCalloutKind(node.attrs?.kind);
  const spec = GFM_CALLOUT_SPEC_MAP[kind];
  const titleClass = kind === "important" ? "text-brand-subtle-foreground" : spec.titleClass;
  const customTitle = String(node.attrs?.title ?? "").trim();
  const headingText = customTitle || t(spec.i18nKey);

  return (
    <NodeViewWrapper className="inkade-callout my-3" data-callout={kind} data-type="inkade-callout">
      <div className="mb-1.5 flex items-center justify-between gap-2" contentEditable={false}>
        {readOnly ? (
          <div className={cn("inline-flex items-center gap-1.5 text-xs font-semibold", titleClass)}>
            {CALLOUT_ICONS[spec.iconId]}
            <span>{headingText}</span>
          </div>
        ) : (
          <Popover onOpenChange={setPickerOpen} open={pickerOpen}>
            <PopoverTrigger
              render={
                <button
                  className={cn(
                    "group/callout-kind inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 -ml-1.5 text-xs font-semibold transition-colors hover:bg-background/70",
                    titleClass,
                  )}
                  type="button"
                />
              }
            >
              {CALLOUT_ICONS[spec.iconId]}
              <span>{headingText}</span>
              <span className="sr-only">{t("editor.calloutSwitchKindAria")}</span>
              <ChevronDownIcon className="size-3 opacity-0 transition-opacity group-hover/callout-kind:opacity-75 group-focus-visible/callout-kind:opacity-75 pointer-coarse:opacity-75 [@media(hover:none)]:opacity-75" />
            </PopoverTrigger>
            <PopoverPopup align="start" className="w-44 p-1" density="flush">
              <SelectPopoverList
                onSelect={(opt) => {
                  updateAttributes({ kind: opt.value });
                  setPickerOpen(false);
                }}
                options={GFM_CALLOUT_SPECS.map((option) => ({
                  value: option.kind,
                  label: t(option.i18nKey),
                  leading: CALLOUT_ICONS[option.iconId],
                }))}
                scrollable={false}
                selectedValue={kind}
              />
            </PopoverPopup>
          </Popover>
        )}
      </div>
      <NodeViewContent className="[&>p:first-child]:mt-0 [&>p:last-child]:mb-0" />
    </NodeViewWrapper>
  );
}
