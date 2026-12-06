import type { ClipperTemplateTrigger, ClipperTriggerType } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "@inkade/ui/primitives";
import { AddIcon } from "@solar-icons/react/linear/add";
import { TrashBinMinimalisticIcon } from "@solar-icons/react/linear/trash-bin-minimalistic";
import { getTriggerTypeLabel } from "./template-utils.ts";

const TRIGGER_TYPES: ReadonlyArray<ClipperTriggerType> = [
  "url-prefix",
  "glob",
  "regex",
  "schema-type",
];

function isTriggerType(val: string | null): val is ClipperTriggerType {
  return val === "url-prefix" || val === "glob" || val === "regex" || val === "schema-type";
}

export function TemplateTriggersField({
  triggers,
  onChangeTriggers,
}: {
  readonly triggers: readonly ClipperTemplateTrigger[];
  readonly onChangeTriggers: (next: ClipperTemplateTrigger[]) => void;
}) {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          {t("clipper.templateTriggersLabel")}
        </span>
        <Button
          onClick={() => onChangeTriggers([...triggers, { type: "url-prefix", pattern: "" }])}
          size="xs"
          type="button"
          variant="outline"
        >
          <AddIcon className="size-3" />
          <span>{t("clipper.templateAddTriggerBtn")}</span>
        </Button>
      </div>
      {triggers.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          {triggers.map((trigger, idx) => (
            <div className="flex items-center gap-1.5" key={idx}>
              <Select
                onValueChange={(value) => {
                  if (!isTriggerType(value)) return;
                  onChangeTriggers(
                    triggers.map((item, i) => (i === idx ? { ...item, type: value } : item)),
                  );
                }}
                value={trigger.type}
              >
                <SelectTrigger className="w-36 shrink-0" size="sm">
                  <SelectValue>{getTriggerTypeLabel(t, trigger.type)}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {TRIGGER_TYPES.map((typeOption) => (
                    <SelectItem key={typeOption} value={typeOption}>
                      {getTriggerTypeLabel(t, typeOption)}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Input
                className="flex-1 font-mono text-xs"
                onChange={(e) => {
                  const val = e.target.value;
                  onChangeTriggers(
                    triggers.map((item, i) => (i === idx ? { ...item, pattern: val } : item)),
                  );
                }}
                placeholder={t("clipper.triggerPatternPlaceholder")}
                size="sm"
                type="text"
                value={trigger.pattern}
              />
              <Button
                aria-label={t("common.remove")}
                onClick={() => onChangeTriggers(triggers.filter((_item, i) => i !== idx))}
                size="icon-xs"
                type="button"
                variant="outline"
              >
                <TrashBinMinimalisticIcon className="size-3" />
              </Button>
            </div>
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
