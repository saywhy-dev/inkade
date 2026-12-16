import type { ClipperTemplateTrigger } from "@inkade/core";
import { TriggerRuleRowInput, type TriggerRuleType } from "@inkade/editor/template";
import { useInkadeTranslation } from "@inkade/i18n";
import { PlusIcon } from "@inkade/ui/icons";
import { Button } from "@inkade/ui/primitives";
import { getTriggerTypeLabel } from "./template-utils.ts";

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
          onClick={() => onChangeTriggers([...triggers, { type: "url-prefix", pattern: "" }])}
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
              key={idx}
              onChange={(nextRule) =>
                onChangeTriggers(triggers.map((item, i) => (i === idx ? nextRule : item)))
              }
              onRemove={() => onChangeTriggers(triggers.filter((_item, i) => i !== idx))}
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
