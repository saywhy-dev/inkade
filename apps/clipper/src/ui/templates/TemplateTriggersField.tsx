import type { ClipperTemplateTrigger } from "@inkade/core";
import { TriggerRuleRowInput, type TriggerRuleType } from "@inkade/editor/template";
import { useInkadeTranslation } from "@inkade/i18n";
import { PlusIcon } from "@inkade/ui/icons";
import { Button } from "@inkade/ui/primitives";
import { useState } from "react";
import { getTriggerTypeLabel } from "./template-utils.ts";
import { CLIPPER_TRIGGER_TYPES } from "@inkade/core/pure";

interface TriggerRowIdState {
  readonly ids: readonly number[];
  readonly nextId: number;
}

function allocateTriggerRowIds(count: number, startId: number): TriggerRowIdState {
  const ids = Array.from({ length: count }, (_, idx) => startId + idx);
  return { ids, nextId: startId + count };
}

export function TemplateTriggersField({
  triggers,
  testUrl,
  schemaTypes,
  onChangeTriggers,
}: {
  readonly triggers: readonly ClipperTemplateTrigger[];
  readonly testUrl?: string | undefined;
  readonly schemaTypes?: readonly string[] | undefined;
  readonly onChangeTriggers: (next: ClipperTemplateTrigger[]) => void;
}) {
  const { t } = useInkadeTranslation();
  const [rowIdState, setRowIdState] = useState<TriggerRowIdState>(() =>
    allocateTriggerRowIds(triggers.length, 1),
  );

  // Align row IDs synchronously when triggers grow/shrink externally (e.g. template reset or
  // external hydration) so keys remain monotonic and never embed mutable trigger.pattern/type.
  if (rowIdState.ids.length < triggers.length) {
    const needed = triggers.length - rowIdState.ids.length;
    const extra = Array.from({ length: needed }, (_, idx) => rowIdState.nextId + idx);
    setRowIdState({
      ids: [...rowIdState.ids, ...extra],
      nextId: rowIdState.nextId + needed,
    });
  } else if (rowIdState.ids.length > triggers.length) {
    setRowIdState({
      ids: rowIdState.ids.slice(0, triggers.length),
      nextId: rowIdState.nextId,
    });
  }

  const handleAddTrigger = () => {
    setRowIdState((prev) => {
      const aligned = prev.ids.slice(0, triggers.length);
      let nextId = prev.nextId;
      while (aligned.length < triggers.length) {
        aligned.push(nextId);
        nextId += 1;
      }
      aligned.push(nextId);
      return { ids: aligned, nextId: nextId + 1 };
    });
    onChangeTriggers([...triggers, { type: CLIPPER_TRIGGER_TYPES.byKey.UrlPrefix, pattern: "" }]);
  };

  const handleUpdateTrigger = (idx: number, nextRule: ClipperTemplateTrigger) => {
    onChangeTriggers(triggers.map((item, i) => (i === idx ? nextRule : item)));
  };

  const handleRemoveTrigger = (idx: number) => {
    setRowIdState((prev) => {
      const aligned = prev.ids.slice(0, triggers.length);
      let nextId = prev.nextId;
      while (aligned.length < triggers.length) {
        aligned.push(nextId);
        nextId += 1;
      }
      return {
        ids: aligned.filter((_id, i) => i !== idx),
        nextId,
      };
    });
    onChangeTriggers(triggers.filter((_item, i) => i !== idx));
  };

  const getRowKey = (idx: number): string => {
    const stableId =
      idx < rowIdState.ids.length
        ? rowIdState.ids[idx]
        : rowIdState.nextId + (idx - rowIdState.ids.length);
    return `trg_${stableId}`;
  };

  const typeLabels: Readonly<Record<TriggerRuleType, string>> = {
    "url-prefix": getTriggerTypeLabel(t, "url-prefix"),
    glob: getTriggerTypeLabel(t, "glob"),
    regex: getTriggerTypeLabel(t, "regex"),
    "schema-type": getTriggerTypeLabel(t, "schema-type"),
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("clipper.templateTriggersLabel")}
        </span>
        <Button
          onClick={handleAddTrigger}
          size="xs"
          type="button"
          variant="outline"
        >
          <PlusIcon className="size-3" />
          <span>{t("clipper.templateAddTriggerBtn")}</span>
        </Button>
      </div>
      {triggers.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {triggers.map((trigger, idx) => (
            <TriggerRuleRowInput
              key={getRowKey(idx)}
              onChange={(nextRule) => handleUpdateTrigger(idx, nextRule)}
              onRemove={() => handleRemoveTrigger(idx)}
              placeholder={t("clipper.triggerPatternPlaceholder")}
              removeAriaLabel={t("common.remove")}
              schemaTypes={schemaTypes}
              testUrl={testUrl}
              typeLabels={typeLabels}
              value={trigger}
            />
          ))}
        </div>
      ) : (
        <span className="text-[11px] text-muted-foreground">
          {t("clipper.templateNoTriggersHint")}
        </span>
      )}
    </div>
  );
}
