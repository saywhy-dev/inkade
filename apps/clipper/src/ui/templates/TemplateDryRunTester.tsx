import type { RenderedClipPlan } from "@inkade/clipper-core/templates";
import type { ClipperTemplate } from "@inkade/core";
import { InkadeRichText } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { GlobeIcon } from "@inkade/ui/icons";
import { Badge, Button, GridDisclosure, Input } from "@inkade/ui/primitives";

export interface TemplateDryRunPreview {
  readonly matched: { readonly template: ClipperTemplate | null; readonly autoMatched: boolean } | null;
  readonly plan: RenderedClipPlan | null;
  readonly error: string | null;
}

export interface TemplateDryRunTesterProps {
  readonly open: boolean;
  readonly selectedTemplateId: string;
  readonly testUrl: string;
  readonly preview: TemplateDryRunPreview | null;
  readonly onChangeTestUrl: (url: string) => void;
  readonly onLoadActiveTab: () => void;
}

export function TemplateDryRunTester({
  open,
  selectedTemplateId,
  testUrl,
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
      <div className="flex flex-col gap-2.5 rounded-md border border-border bg-muted/30 p-3">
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
        {preview?.error ? (
          <span className="text-xs text-[var(--destructive-text)]">{preview.error}</span>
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
                      name: preview.matched.template.name,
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
              <div className="flex flex-col gap-1 rounded-md border border-border/70 bg-background/70 px-2.5 py-1.5">
                <span className="text-[10.5px] font-medium text-muted-foreground">
                  {t("clipper.templateTesterPropsLabel")}
                </span>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {propertyEntries.map(([key, val]) => (
                    <div className="flex items-center gap-1.5 truncate text-[11px]" key={key}>
                      <span className="font-mono text-muted-foreground">{key}:</span>
                      <span className="truncate text-foreground">
                        {typeof val === "string" ? val : JSON.stringify(val)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {preview.plan.dailyLine ? (
              <div className="flex items-center gap-1.5 rounded-md border border-border/70 bg-background/70 px-2.5 py-1 text-[11px]">
                <span className="shrink-0 text-muted-foreground">
                  {t("clipper.templateTesterDailyLabel")}:
                </span>
                <span className="truncate font-mono text-foreground">{preview.plan.dailyLine}</span>
              </div>
            ) : null}

            <div className="max-h-48 overflow-y-auto rounded-md border border-border bg-background p-2.5 [scrollbar-gutter:stable]">
              <InkadeRichText
                compact
                markdown={preview.plan.contentMarkdown}
              />
            </div>
          </div>
        ) : null}
      </div>
    </GridDisclosure>
  );
}
