"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { EmptyState, InlineCallout } from "@inkade/ui/composites";
import { AlertTriangleIcon, PlusIcon, TrashIcon } from "@inkade/ui/icons";
import {
  Button,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@inkade/ui/primitives";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { TechnicalErrorDetails } from "../core/UserFacingErrorNotice.tsx";
import { LiquidTemplateEditor } from "./LiquidTemplateEditor.tsx";
import type { TemplateEditorPreset, TemplateVariableSpec } from "./template-catalog.ts";
import { CLIPPER_PROPERTY_TYPES, type ClipperPropertyType } from "@inkade/core/pure";

export type TemplatePropertyType = ClipperPropertyType;

export interface TemplatePropertyRow {
  readonly key: string;
  readonly value: string;
  readonly type: TemplatePropertyType;
}

export interface TemplatePropertiesBuilderProps {
  /** Serialized JSON array string (e.g. `[{"key":"author","value":"{{author}}","type":"text"}]`). */
  readonly jsonValue: string;
  readonly onChangeJson: (nextJson: string) => void;
  readonly preset?: TemplateEditorPreset | undefined;
  readonly extraVariables?: readonly TemplateVariableSpec[] | undefined;
  readonly sampleValues?: Readonly<Record<string, string>> | undefined;
  readonly disabled?: boolean | undefined;
}

const PROPERTY_TYPES: readonly TemplatePropertyType[] = CLIPPER_PROPERTY_TYPES.values;

function isValidPropertyType(raw: unknown): raw is TemplatePropertyType {
  return (
    raw === "text" ||
    raw === "number" ||
    raw === "boolean" ||
    raw === "list" ||
    raw === "date"
  );
}

export function parseTemplatePropertiesJson(raw: string): {
  readonly rows: readonly TemplatePropertyRow[];
  readonly errorKind: "none" | "syntax" | "not-array";
  readonly errorMessage?: string | undefined;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { rows: [], errorKind: "none" };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!Array.isArray(parsed)) {
      return { rows: [], errorKind: "not-array" };
    }
    const rows: TemplatePropertyRow[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      rows.push({
        key: typeof obj.key === "string" ? obj.key : "",
        value: typeof obj.value === "string" ? obj.value : "",
        type: isValidPropertyType(obj.type) ? obj.type : "text",
      });
    }
    return { rows, errorKind: "none" };
  } catch (error) {
    // intentional-fallback: best-effort operation failed; return structured fallback result
    return {
      rows: [],
      errorKind: "syntax",
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

export function serializeTemplatePropertiesJson(rows: readonly TemplatePropertyRow[]): string {
  return JSON.stringify(
    rows.map((r) => ({
      key: r.key,
      value: r.value,
      type: r.type,
    })),
    null,
    2,
  );
}

interface TemplatePropertyEntry {
  readonly id: string;
  readonly row: TemplatePropertyRow;
}

export function TemplatePropertiesBuilder({
  jsonValue,
  onChangeJson,
  preset = "clipper",
  extraVariables,
  sampleValues,
  disabled = false,
}: TemplatePropertiesBuilderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [mode, setMode] = useState<"visual" | "json">("visual");
  const parsed = useMemo(() => parseTemplatePropertiesJson(jsonValue), [jsonValue]);
  const nextEntryIdRef = useRef(0);
  const lastCommittedJsonRef = useRef<string | null>(null);
  const [entries, setEntries] = useState<readonly TemplatePropertyEntry[]>(() =>
    parsed.rows.map((row) => {
      nextEntryIdRef.current += 1;
      return { id: `prop_${nextEntryIdRef.current}`, row };
    }),
  );

  const allocEntryId = (): string => {
    nextEntryIdRef.current += 1;
    return `prop_${nextEntryIdRef.current}`;
  };

  useEffect(() => {
    if (parsed.errorKind !== "none") return;
    if (jsonValue === lastCommittedJsonRef.current) return;
    lastCommittedJsonRef.current = null;
    setEntries((prev) =>
      parsed.rows.map((row, idx) => ({
        id: prev[idx]?.id ?? allocEntryId(),
        row,
      })),
    );
  }, [jsonValue, parsed]);

  const commitEntries = (nextEntries: readonly TemplatePropertyEntry[]) => {
    setEntries(nextEntries);
    const nextJson = serializeTemplatePropertiesJson(nextEntries.map((entry) => entry.row));
    lastCommittedJsonRef.current = nextJson;
    onChangeJson(nextJson);
  };

  const typeLabel = (type: TemplatePropertyType): string => {
    switch (type) {
      case CLIPPER_PROPERTY_TYPES.byKey.Text:
        return t("templateEditor.propertyTypeText");
      case CLIPPER_PROPERTY_TYPES.byKey.Number:
        return t("templateEditor.propertyTypeNumber");
      case CLIPPER_PROPERTY_TYPES.byKey.Boolean:
        return t("templateEditor.propertyTypeBoolean");
      case CLIPPER_PROPERTY_TYPES.byKey.List:
        return t("templateEditor.propertyTypeList");
      case CLIPPER_PROPERTY_TYPES.byKey.Date:
        return t("templateEditor.propertyTypeDate");
    }
  };

  const jsonErrorText =
    parsed.errorKind === "syntax"
      ? t("templateEditor.propertyJsonInvalidSummary")
      : parsed.errorKind === "not-array"
        ? t("templateEditor.propertyJsonArrayRequired")
        : null;
  const jsonErrorDetail =
    parsed.errorKind === "syntax" ? (parsed.errorMessage ?? null) : null;

  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <SegmentedControl size="xs">
          <SegmentedControlItem
            onClick={() => setMode("visual")}
            pressed={mode === "visual"}
          >
            {t("templateEditor.propertiesVisualMode")}
          </SegmentedControlItem>
          <SegmentedControlItem
            onClick={() => setMode("json")}
            pressed={mode === "json"}
          >
            {t("templateEditor.propertiesJsonMode")}
          </SegmentedControlItem>
        </SegmentedControl>

        {mode === "visual" ? (
          <Button
            disabled={disabled}
            onClick={() =>
              commitEntries([...entries, { id: allocEntryId(), row: { key: "", value: "", type: CLIPPER_PROPERTY_TYPES.byKey.Text } }])
            }
            size="xs"
            type="button"
            variant="outline"
          >
            <PlusIcon className="size-3" />
            <span>{t("templateEditor.propertyAddBtn")}</span>
          </Button>
        ) : null}
      </div>

      {jsonErrorText ? (
        <InlineCallout
          className="px-2.5 py-1.5 text-[11px]"
          icon={<AlertTriangleIcon />}
          role="alert"
          tone="danger"
        >
          <p>{jsonErrorText}</p>
          <TechnicalErrorDetails detail={jsonErrorDetail} />
        </InlineCallout>
      ) : null}

      {mode === "json" ? (
        <Textarea
          className="min-h-28 font-mono text-xs"
          disabled={disabled}
          onChange={(e) => onChangeJson(e.target.value)}
          size="sm"
          value={jsonValue}
        />
      ) : entries.length === 0 ? (
        <EmptyState
          className="rounded-md bg-muted/20 px-3 py-2.5"
          density="compact"
          description={t("templateEditor.propertyEmptyHint")}
          surface="dashed"
        />
      ) : (
        <div className="@container flex flex-col gap-1.5">
          {entries.map((entry) => {
            const { id, row } = entry;
            return (
              <div
                className="grid grid-cols-[minmax(0,1fr)_88px_28px] items-start gap-1.5 @[28rem]:grid-cols-[minmax(0,1fr)_88px_minmax(0,1.6fr)_28px]"
                key={id}
              >
                <Input
                  disabled={disabled}
                  onChange={(e) => {
                    const key = e.target.value;
                    commitEntries(
                      entries.map((item) => (item.id === id ? { ...item, row: { ...item.row, key } } : item)),
                    );
                  }}
                  placeholder={t("templateEditor.propertyKeyPlaceholder")}
                  size="sm"
                  value={row.key}
                />

                <Select
                  disabled={disabled}
                  onValueChange={(nextType) => {
                    if (isValidPropertyType(nextType)) {
                      commitEntries(
                        entries.map((item) =>
                          item.id === id ? { ...item, row: { ...item.row, type: nextType } } : item,
                        ),
                      );
                    }
                  }}
                  value={row.type}
                >
                  <SelectTrigger className="w-full" size="sm">
                    <SelectValue>{typeLabel(row.type)}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {PROPERTY_TYPES.map((pt) => (
                      <SelectItem key={pt} value={pt}>
                        {typeLabel(pt)}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>

                <div className="order-4 col-span-3 min-w-0 @[28rem]:order-3 @[28rem]:col-span-1">
                  <LiquidTemplateEditor
                    disabled={disabled}
                    extraVariables={extraVariables}
                    onChange={(nextVal) =>
                      commitEntries(
                        entries.map((item) =>
                          item.id === id ? { ...item, row: { ...item.row, value: nextVal } } : item,
                        ),
                      )
                    }
                    placeholder={t("templateEditor.propertyValuePlaceholder")}
                    preset={preset}
                    sampleValues={sampleValues}
                    showModeToggle={false}
                    showToolbar={false}
                    singleLine
                    value={row.value}
                  />
                </div>

                <Button
                  aria-label={t("templateEditor.propertyRemoveAria")}
                  className="order-3 mt-0.5 text-muted-foreground hover:text-[var(--destructive-text)] @[28rem]:order-4"
                  disabled={disabled}
                  onClick={() => commitEntries(entries.filter((item) => item.id !== id))}
                  size="icon-xs"
                  type="button"
                  variant="ghost"
                >
                  <TrashIcon className="size-3.5" />
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
