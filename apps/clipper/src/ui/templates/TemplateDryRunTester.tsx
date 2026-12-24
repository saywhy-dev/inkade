import type { RenderedClipPlan } from "@inkade/clipper-core/templates";
import type { ClipperTemplate } from "@inkade/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { GlobeIcon, SiteBrandIcon } from "@inkade/ui/icons";
import { Badge, Button, FilterChip, GridDisclosure, Input, ScrollArea } from "@inkade/ui/primitives";
import { localizeBuiltinTemplateName } from "../shared/template-display.ts";
import type { SampleUrlChip } from "./template-blueprints.ts";

export interface TemplateDryRunPreview {
  readonly matched: { readonly template: ClipperTemplate | null; readonly autoMatched: boolean } | null;
  readonly plan: RenderedClipPlan | null;
  readonly error: string | null;
}

export interface TemplateDryRunTesterProps {
  readonly open: boolean;
  readonly selectedTemplateId: string;
  readonly testUrl: string;
  readonly sampleChips?: readonly SampleUrlChip[] | undefined;
  readonly preview: TemplateDryRunPreview | null;
  readonly onChangeTestUrl: (url: string) => void;
  readonly onLoadActiveTab: () => void;
}

function formatDryRunPropertyValue(val: unknown): string {
  if (Array.isArray(val)) return val.map((item) => formatDryRunPropertyValue(item)).join(", ");
  if (val === null || val === undefined) return "";
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return String(val);
  }
  return JSON.stringify(val);
}

function formatLocalizedDryRunError(
  rawError: string,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  const posMatch = /line:\s*(\d+)(?:,\s*col:\s*(\d+))?/i.exec(rawError);
  if (posMatch) {
    return t("clipper.templateDryRunSyntaxErrorAtLine", {
      line: posMatch[1]!,
      col: posMatch[2] ?? "1",
    });
  }
  return t("clipper.templateDryRunSyntaxError");
}

export function TemplateDryRunTester({
  open,
  selectedTemplateId,
  testUrl,
  sampleChips = [],
  preview,
  onChangeTestUrl,
  onLoadActiveTab,
}: TemplateDryRunTesterProps) {
  const { t } = useInkadeTranslation();

  const propertyEntries = preview?.plan?.properties
    ? Object.entries(preview.plan.properties)
    : [];

  return (
    <GridDisclosure open={open}>
      <div
        className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/25 p-3.5"
        data-testid="template-dry-run-tester"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground">
            {t("clipper.templateTesterTitle")}
          </span>
          <Button onClick={onLoadActiveTab} size="xs" type="button" variant="outline">
            <GlobeIcon className="size-3" />
            <span>{t("clipper.templateTesterLoadTabBtn")}</span>
          </Button>
        </div>

        <Input
          className="font-mono text-xs"
          onChange={(e) => onChangeTestUrl(e.target.value)}
          placeholder={t("clipper.templateTesterUrlPlaceholder")}
          size="sm"
          type="url"
          value={testUrl}
        />

        {sampleChips.length > 0 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">
              {t("clipper.templateSampleUrlsLabel")}:
            </span>
            {sampleChips.map((chip) => (
              <FilterChip
                active={testUrl === chip.url}
                className="h-6 gap-1 px-2 font-mono text-[10.5px]"
                key={chip.url}
                leading={
                  chip.brand ? <SiteBrandIcon brand={chip.brand} className="size-3" /> : undefined
                }
                onClick={() => onChangeTestUrl(chip.url)}
                shape="rounded"
                size="xs"
                variant="neutral"
              >
                {chip.label}
              </FilterChip>
            ))}
          </div>
        ) : null}

        {preview?.error ? (
          <div
            className="rounded-md border border-destructive-border bg-destructive-subtle px-2.5 py-2 text-xs text-[var(--destructive-text)]"
            data-testid="template-dry-run-error"
            role="alert"
          >
            {formatLocalizedDryRunError(preview.error, t)}
          </div>
        ) : preview?.plan ? (
          <div className="flex flex-col gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <Badge
                size="sm"
                variant={
                  preview.matched?.template?.id === selectedTemplateId ? "default" : "secondary"
                }
              >
                {preview.matched?.template
                  ? t("clipper.templateTesterMatchedLabel", {
                      name: localizeBuiltinTemplateName(preview.matched.template.name, t),
                    })
                  : t("clipper.templateTesterNoMatch")}
              </Badge>
              <span className="font-medium text-foreground">{preview.plan.title}</span>
            </div>

            {preview.plan.tags.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-muted-foreground">
                  {t("clipper.templateTesterTagsLabel")}:
                </span>
                {preview.plan.tags.map((tag) => (
                  <Badge key={tag} size="sm" variant="outline">
                    {`#${tag}`}
                  </Badge>
                ))}
              </div>
            ) : null}

            {propertyEntries.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">
                  {t("clipper.templateTesterPropsLabel")}:
                </span>
                {propertyEntries.map(([key, val]) => (
                  <Badge className="font-mono text-[10.5px]" key={key} size="sm" variant="secondary">
                    {`${key}=${formatDryRunPropertyValue(val)}`}
                  </Badge>
                ))}
              </div>
            ) : null}

            {preview.plan.appendToDaily && preview.plan.dailyLine ? (
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span>{t("clipper.templateTesterDailyLabel")}:</span>
                <code className="rounded bg-muted px-1.5 py-0.5 text-foreground">
                  {preview.plan.dailyLine}
                </code>
              </div>
            ) : null}

            <div className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-muted-foreground">
                {t("clipper.templatePreviewOutputLabel")}
              </span>
              <ScrollArea
                className="h-auto w-full rounded-md border border-border bg-background/70"
                contentClassName="px-3 py-2"
                lockAxis="x"
                maxHeight="22rem"
                overscrollContain
              >
                <InkadeRichText compact markdown={preview.plan.contentMarkdown} />
              </ScrollArea>
            </div>
          </div>
        ) : null}
      </div>
    </GridDisclosure>
  );
}
