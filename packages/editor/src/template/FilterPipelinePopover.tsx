"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { EditorPopoverSurface } from "@inkade/ui/composites";
import { CloseIcon, PlusIcon, SlidersHorizontalIcon } from "@inkade/ui/icons";
import { Button, Input } from "@inkade/ui/primitives";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  INKADE_TEMPLATE_FILTERS,
  parseVariableExpression,
  serializeVariableExpression,
  type ParsedTemplateFilterStep,
} from "./template-catalog.ts";

export interface FilterPipelinePopoverProps {
  readonly innerExpr: string;
  readonly sampleValue?: string | undefined;
  readonly locale: "zh" | "en";
  readonly onApply: (nextRawToken: string) => void;
  readonly onClose: () => void;
}

export function FilterPipelinePopover({
  innerExpr,
  sampleValue,
  locale,
  onApply,
  onClose,
}: FilterPipelinePopoverProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const parsedInitial = useMemo(() => parseVariableExpression(innerExpr), [innerExpr]);
  const [rootVar, setRootVar] = useState(parsedInitial.root);
  const [steps, setSteps] = useState<readonly ParsedTemplateFilterStep[]>(parsedInitial.filters);
  const [filterSearch, setFilterSearch] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setRootVar(parsedInitial.root);
    setSteps(parsedInitial.filters);
  }, [parsedInitial]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (containerRef.current && target && !containerRef.current.contains(target)) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [onClose]);

  const filteredCatalog = useMemo(() => {
    const q = filterSearch.trim().toLowerCase();
    return INKADE_TEMPLATE_FILTERS.filter(
      (f) =>
        !q ||
        f.name.toLowerCase().includes(q) ||
        f.descZh.toLowerCase().includes(q) ||
        f.descEn.toLowerCase().includes(q),
    ).slice(0, 8);
  }, [filterSearch]);

  const serialized = serializeVariableExpression({ root: rootVar, filters: steps });

  return (
    <div ref={containerRef}>
      <EditorPopoverSurface className="w-80 gap-2.5 text-xs" density="panel">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
            <SlidersHorizontalIcon className="size-3.5 shrink-0 text-primary" />
            <span className="truncate">{t("templateEditor.filterPopoverTitle")}</span>
          </div>
          <Button
            aria-label={t("common.close")}
            onClick={onClose}
            size="icon-xs"
            type="button"
            variant="ghost"
          >
            <CloseIcon className="size-3" />
          </Button>
        </div>

        <div className="rounded-md border border-border/75 bg-muted/40 px-2 py-1.5 font-mono text-[11px] text-foreground break-all">
          {serialized || `{{${rootVar}}}`}
        </div>

        {sampleValue ? (
          <div className="flex items-center justify-between gap-2 rounded-md bg-muted/25 px-2 py-1 text-[11px] text-muted-foreground">
            <span className="shrink-0">{t("templateEditor.previewValueLabel")}</span>
            <span className="truncate font-medium text-foreground">{sampleValue}</span>
          </div>
        ) : null}

        <div className="flex flex-col gap-1.5">
          {steps.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              {t("templateEditor.filterEmptyHint")}
            </p>
          ) : (
            steps.map((step, index) => (
              <div className="flex items-center gap-1.5" key={`${step.name}-${index}`}>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
                  {`| ${step.name}`}
                </span>
                <Input
                  className="h-6 flex-1 font-mono text-[11px]"
                  onChange={(e) => {
                    const nextArgs = e.target.value;
                    setSteps((prev) =>
                      prev.map((item, idx) =>
                        idx === index ? { ...item, args: nextArgs } : item,
                      ),
                    );
                  }}
                  placeholder={t("templateEditor.filterArgPlaceholder")}
                  size="xs"
                  value={step.args}
                />
                <Button
                  aria-label={t("templateEditor.filterRemoveAria", { name: step.name })}
                  onClick={() => setSteps((prev) => prev.filter((_, idx) => idx !== index))}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <CloseIcon className="size-3" />
                </Button>
              </div>
            ))
          )}
        </div>

        <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
          <Input
            onChange={(e) => setFilterSearch(e.target.value)}
            placeholder={t("templateEditor.filterAddPlaceholder")}
            size="xs"
            value={filterSearch}
          />
          <div className="flex flex-wrap gap-1">
            {filteredCatalog.map((spec) => (
              <Button
                className="h-5 px-1.5 text-[11px]"
                key={spec.name}
                onClick={() =>
                  setSteps((prev) => [
                    ...prev,
                    { name: spec.name, args: spec.hasArg ? (spec.defaultArg ?? "") : "" },
                  ])
                }
                size="xs"
                title={locale === "zh" ? spec.descZh : spec.descEn}
                type="button"
                variant="outline"
              >
                <PlusIcon className="size-2.5" />
                <span className="font-mono">{spec.name}</span>
              </Button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-end gap-1.5 border-t border-border/60 pt-2">
          <Button onClick={onClose} size="xs" type="button" variant="ghost">
            {t("common.cancel")}
          </Button>
          <Button
            onClick={() => {
              if (serialized) onApply(serialized);
              onClose();
            }}
            size="xs"
            type="button"
          >
            {t("templateEditor.filterApplyBtn")}
          </Button>
        </div>
      </EditorPopoverSurface>
    </div>
  );
}
