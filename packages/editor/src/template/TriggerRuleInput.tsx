"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { AlertTriangleIcon, CheckIcon, GlobeIcon, TrashIcon } from "@inkade/ui/icons";
import {
  Badge,
  Button,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui/primitives";
import type React from "react";
import { useMemo } from "react";
import { evaluateTriggerRulePreview } from "./template-catalog.ts";
import { CLIPPER_TRIGGER_TYPES } from "@inkade/core/pure";

export type TriggerRuleType = "url-prefix" | "glob" | "regex" | "schema-type";

export interface TriggerRuleDraft {
  readonly type: TriggerRuleType;
  readonly pattern: string;
}

export interface TriggerRuleRowInputProps {
  readonly value: TriggerRuleDraft;
  readonly onChange: (next: TriggerRuleDraft) => void;
  readonly onRemove: () => void;
  readonly testUrl?: string | undefined;
  readonly schemaTypes?: readonly string[] | undefined;
  readonly placeholder?: string | undefined;
  readonly typeLabels: Readonly<Record<TriggerRuleType, string>>;
  readonly removeAriaLabel: string;
  readonly disabled?: boolean | undefined;
}

function buildPatternFromCurrentUrl(type: TriggerRuleType, rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (type === CLIPPER_TRIGGER_TYPES.byKey.UrlPrefix) return `${parsed.origin}/`;
    if (type === CLIPPER_TRIGGER_TYPES.byKey.Glob) return `${parsed.origin}/*`;
    if (type === CLIPPER_TRIGGER_TYPES.byKey.Regex) {
      const escapedHost = parsed.hostname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return `^https?://${escapedHost}/`;
    }
    return null;
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

export function TriggerRuleRowInput({
  value,
  onChange,
  onRemove,
  testUrl,
  schemaTypes,
  placeholder,
  typeLabels,
  removeAriaLabel,
  disabled = false,
}: TriggerRuleRowInputProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const preview = useMemo(
    () => evaluateTriggerRulePreview(value.type, value.pattern, testUrl, schemaTypes),
    [value.type, value.pattern, testUrl, schemaTypes],
  );

  const canFillCurrentSite = Boolean(testUrl && value.type !== CLIPPER_TRIGGER_TYPES.byKey.SchemaType);

  return (
    <div className="flex flex-col gap-1 rounded-md border border-border/70 bg-muted/20 p-2">
      <div className="flex items-center gap-1.5">
        <Select
          disabled={disabled}
          onValueChange={(nextType) => {
            if (
              nextType === CLIPPER_TRIGGER_TYPES.byKey.UrlPrefix ||
              nextType === CLIPPER_TRIGGER_TYPES.byKey.Glob ||
              nextType === CLIPPER_TRIGGER_TYPES.byKey.Regex ||
              nextType === CLIPPER_TRIGGER_TYPES.byKey.SchemaType
            ) {
              onChange({ ...value, type: nextType });
            }
          }}
          value={value.type}
        >
          <SelectTrigger className="w-32 shrink-0" size="sm">
            <SelectValue>{typeLabels[value.type]}</SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {(["url-prefix", "glob", "regex", "schema-type"] as const).map((kind) => (
              <SelectItem key={kind} value={kind}>
                {typeLabels[kind]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>

        <Input
          className="flex-1 font-mono text-xs"
          disabled={disabled}
          onChange={(e) => onChange({ ...value, pattern: e.target.value })}
          placeholder={placeholder}
          size="sm"
          value={value.pattern}
        />

        {canFillCurrentSite ? (
          <Button
            disabled={disabled}
            onClick={() => {
              if (!testUrl) return;
              const derived = buildPatternFromCurrentUrl(value.type, testUrl);
              if (derived) onChange({ ...value, pattern: derived });
            }}
            size="xs"
            title={t("templateEditor.triggerUseCurrentDomainBtn")}
            type="button"
            variant="outline"
          >
            <GlobeIcon className="size-3" />
            <span className="hidden sm:inline">
              {t("templateEditor.triggerUseCurrentDomainBtn")}
            </span>
          </Button>
        ) : null}

        <Button
          aria-label={removeAriaLabel}
          disabled={disabled}
          onClick={onRemove}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <TrashIcon className="size-3.5 text-muted-foreground hover:text-[var(--destructive-text)]" />
        </Button>
      </div>

      {!preview.valid ? (
        <div className="flex items-center gap-1 text-[11px] text-[var(--destructive-text)]">
          <AlertTriangleIcon className="size-3 shrink-0" />
          <span>{t("templateEditor.triggerInvalidRegex", { error: preview.error ?? "" })}</span>
        </div>
      ) : testUrl && value.pattern.trim() ? (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <Badge size="sm" variant={preview.matched ? "success" : "secondary"}>
            {preview.matched ? <CheckIcon className="size-2.5" /> : null}
            <span>
              {preview.matched
                ? t("templateEditor.triggerMatchedBadge")
                : t("templateEditor.triggerUnmatchedBadge")}
            </span>
          </Badge>
          <span className="truncate font-mono text-[10.5px] text-muted-foreground">
            {t("templateEditor.triggerTestUrlLabel", { url: testUrl })}
          </span>
        </div>
      ) : null}
    </div>
  );
}
