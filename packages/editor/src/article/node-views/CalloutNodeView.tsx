"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { NodeViewContent, NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { AltArrowDownIcon } from "@solar-icons/react/linear/alt-arrow-down";
import { CheckIcon } from "@solar-icons/react/linear/check";
import { DangerCircleIcon } from "@solar-icons/react/linear/danger-circle";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { InfoCircleIcon } from "@solar-icons/react/linear/info-circle";
import { LightbulbIcon } from "@solar-icons/react/linear/lightbulb";
import { ShieldWarningIcon } from "@solar-icons/react/linear/shield-warning";
import type React from "react";
import { useState } from "react";
import { cn, GlideHighlight, Popover, PopoverPopup, PopoverTrigger } from "@inkade/ui";
import { useEditorSurface } from "../../core/editor-surface-context.tsx";
import {
  GFM_CALLOUT_SPEC_MAP,
  GFM_CALLOUT_SPECS,
  normalizeCalloutKind,
  type CalloutIconId,
} from "../../markdown/block-specs.ts";

const CALLOUT_ICONS: Readonly<Record<CalloutIconId, React.ReactElement>> = {
  info: <InfoCircleIcon className="size-3.5 text-info-text" />,
  lightbulb: <LightbulbIcon className="size-3.5 text-success-text" />,
  "danger-circle": <DangerCircleIcon className="size-3.5 text-violet-600 dark:text-violet-400" />,
  "danger-triangle": <DangerTriangleIcon className="size-3.5 text-warning-text" />,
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
  const customTitle = String(node.attrs?.title ?? "").trim();
  const headingText = customTitle || t(spec.i18nKey);

  return (
    <NodeViewWrapper className="inkade-callout my-3" data-callout={kind}>
      <div className="mb-1.5 flex items-center justify-between gap-2" contentEditable={false}>
        {readOnly ? (
          <div className={cn("inline-flex items-center gap-1.5 text-xs font-semibold", spec.titleClass)}>
            {CALLOUT_ICONS[spec.iconId]}
            <span>{headingText}</span>
          </div>
        ) : (
          <Popover onOpenChange={setPickerOpen} open={pickerOpen}>
            <PopoverTrigger
              render={
                <button
                  aria-label={t("editor.calloutSwitchKindAria")}
                  className={cn(
                    "group/callout-kind inline-flex cursor-pointer items-center gap-1.5 rounded-md px-1.5 py-0.5 -ml-1.5 text-xs font-semibold transition-colors hover:bg-background/70",
                    spec.titleClass,
                  )}
                  type="button"
                />
              }
            >
              {CALLOUT_ICONS[spec.iconId]}
              <span>{headingText}</span>
              <AltArrowDownIcon className="size-3 opacity-0 transition-opacity group-hover/callout-kind:opacity-75" />
            </PopoverTrigger>
            <PopoverPopup align="start" className="w-44" viewportClassName="p-1">
              <GlideHighlight
                className="flex flex-col gap-0.5"
                highlightClassName="rounded-[var(--radius-menu-item)] bg-accent"
                mode="pointer"
              >
                {GFM_CALLOUT_SPECS.map((option) => (
                  <button
                    className={cn(
                      "relative z-10 flex w-full cursor-pointer items-center justify-between gap-2 rounded-[var(--radius-menu-item)] px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent/60 in-data-[glide-visible=true]:hover:bg-transparent",
                      option.kind === kind
                        ? "bg-accent/70 text-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    data-glide-item
                    key={option.kind}
                    onClick={() => {
                      updateAttributes({ kind: option.kind });
                      setPickerOpen(false);
                    }}
                    type="button"
                  >
                    <span className="inline-flex items-center gap-2">
                      {CALLOUT_ICONS[option.iconId]}
                      <span>{t(option.i18nKey)}</span>
                    </span>
                    {option.kind === kind && <CheckIcon className="size-3 text-primary" />}
                  </button>
                ))}
              </GlideHighlight>
            </PopoverPopup>
          </Popover>
        )}
      </div>
      <NodeViewContent className="[&>p:first-child]:mt-0 [&>p:last-child]:mb-0" />
    </NodeViewWrapper>
  );
}
