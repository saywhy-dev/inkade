import type { ClipperTemplate } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  resolveSiteBrandsFromTriggers,
  SearchIcon,
  SiteBrandMosaic,
  SparklesIcon,
} from "@inkade/ui/icons";
import {
  Badge,
  Button,
  Card,
  cn,
  Empty,
  EmptyDescription,
  GlideHighlight,
  GridDisclosure,
  Input,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui/primitives";
import { useMemo, useState } from "react";
import {
  BUILTIN_TEMPLATE_IDS,
  TEMPLATE_STARTER_BLUEPRINTS,
  type TemplateStarterBlueprint,
} from "./template-blueprints.ts";

type TemplateFilterMode = "all" | "enabled" | "custom";

export interface TemplateDirectoryProps {
  readonly templates: readonly ClipperTemplate[];
  readonly selectedId: string | undefined;
  readonly isDirty: boolean;
  readonly onSelectTemplate: (templateId: string) => void;
  readonly onCreateFromBlueprint: (blueprint: TemplateStarterBlueprint) => void;
}

export function TemplateDirectory({
  templates,
  selectedId,
  isDirty,
  onSelectTemplate,
  onCreateFromBlueprint,
}: TemplateDirectoryProps) {
  const { t } = useInkadeTranslation();
  const [query, setQuery] = useState("");
  const [filterMode, setFilterMode] = useState<TemplateFilterMode>("all");
  const [blueprintsOpen, setBlueprintsOpen] = useState(false);

  const filteredTemplates = useMemo(() => {
    const q = query.trim().toLowerCase();
    return templates.filter((tpl) => {
      if (filterMode === "enabled" && !tpl.enabled) return false;
      if (filterMode === "custom" && BUILTIN_TEMPLATE_IDS.has(tpl.id)) return false;
      if (!q) return true;
      return (
        tpl.name.toLowerCase().includes(q) ||
        (tpl.description ?? "").toLowerCase().includes(q) ||
        tpl.triggers.some((tr) => tr.pattern.toLowerCase().includes(q))
      );
    });
  }, [filterMode, query, templates]);

  return (
    <aside
      className="flex flex-col gap-3 md:sticky md:top-4"
      data-testid="template-studio-directory"
    >
      <Card className="gap-2.5 rounded-xl border border-border bg-card p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold text-muted-foreground">
            {t("clipper.templateDirectoryCount", { count: templates.length })}
          </span>
        </div>

        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label={t("clipper.templateSearchPlaceholder")}
            className="pl-8 text-xs"
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("clipper.templateSearchPlaceholder")}
            size="sm"
            type="search"
            value={query}
          />
        </div>

        <SegmentedControl className="w-full" size="sm">
          <SegmentedControlItem
            className="flex-1"
            onClick={() => setFilterMode("all")}
            pressed={filterMode === "all"}
          >
            {t("clipper.templateFilterAll")}
          </SegmentedControlItem>
          <SegmentedControlItem
            className="flex-1"
            onClick={() => setFilterMode("enabled")}
            pressed={filterMode === "enabled"}
          >
            {t("clipper.templateFilterEnabled")}
          </SegmentedControlItem>
          <SegmentedControlItem
            className="flex-1"
            onClick={() => setFilterMode("custom")}
            pressed={filterMode === "custom"}
          >
            {t("clipper.templateFilterCustom")}
          </SegmentedControlItem>
        </SegmentedControl>

        {filteredTemplates.length === 0 ? (
          <Empty density="compact" surface="dashed">
            <EmptyDescription>{t("clipper.templateDirectoryEmpty")}</EmptyDescription>
          </Empty>
        ) : (
          <GlideHighlight
            className="flex flex-col gap-1"
            highlightClassName="rounded-lg bg-accent/65"
            mode="pointer"
          >
            {filteredTemplates.map((tpl) => {
              const active = tpl.id === selectedId;
              const brands = resolveSiteBrandsFromTriggers(tpl.triggers, 4);
              const isBuiltin = BUILTIN_TEMPLATE_IDS.has(tpl.id);
              return (
                <Button
                  aria-current={active ? "true" : undefined}
                  className={cn(
                    "relative z-10 h-auto w-full items-start justify-start gap-2.5 p-2.5 text-left font-normal whitespace-normal",
                    active
                      ? "border-primary/45 bg-accent/80 text-foreground hover:bg-accent/80"
                      : "border-transparent bg-transparent text-foreground/90 hover:border-border/60",
                  )}
                  data-glide-item
                  data-template-id={tpl.id}
                  key={tpl.id}
                  onClick={() => onSelectTemplate(tpl.id)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <SiteBrandMosaic
                    brands={brands}
                    fallbackLabel={t("clipper.templateFallbackBadge")}
                    size="sm"
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="truncate text-[12.5px] font-semibold leading-tight text-foreground">
                        {tpl.name}
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        {active && isDirty ? (
                          <span
                            aria-label={t("clipper.unsavedChangesBadge")}
                            className="size-1.5 rounded-full bg-warning"
                            title={t("clipper.unsavedChangesBadge")}
                          />
                        ) : null}
                        <span
                          aria-hidden="true"
                          className={cn(
                            "size-1.5 rounded-full",
                            tpl.enabled ? "bg-success" : "bg-muted-foreground/35",
                          )}
                        />
                      </span>
                    </div>

                    {tpl.description ? (
                      <p className="m-0 line-clamp-1 text-[11px] leading-snug text-muted-foreground">
                        {tpl.description}
                      </p>
                    ) : null}

                    <div className="flex flex-wrap items-center gap-1">
                      <Badge className="h-4 px-1 text-[9.5px] tabular-nums" size="sm" variant="secondary">
                        {`P${tpl.priority}`}
                      </Badge>
                      <Badge className="h-4 px-1 text-[9.5px] font-normal" size="sm" variant="outline">
                        {tpl.triggers.length > 0
                          ? t("clipper.templateTriggerCountBadge", { count: tpl.triggers.length })
                          : t("clipper.templateFallbackBadge")}
                      </Badge>
                      {tpl.appendToDaily ? (
                        <Badge className="h-4 px-1 text-[9.5px] font-normal" size="sm" variant="outline">
                          {t("clipper.templateDailyBadge")}
                        </Badge>
                      ) : null}
                      {!tpl.enabled ? (
                        <Badge className="h-4 px-1 text-[9.5px]" size="sm" variant="outline">
                          {t("clipper.templateDisabledBadge")}
                        </Badge>
                      ) : null}
                      {!isBuiltin ? (
                        <Badge className="h-4 px-1 text-[9.5px]" size="sm" variant="secondary">
                          {t("clipper.templateCustomBadge")}
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                </Button>
              );
            })}
          </GlideHighlight>
        )}
      </Card>

      {/* Collapsible Starter Blueprints */}
      <Card className="gap-2 rounded-xl border border-border bg-card p-3">
        <Button
          className="h-7 w-full justify-between px-1.5 text-xs font-medium text-foreground"
          onClick={() => setBlueprintsOpen((open) => !open)}
          size="xs"
          type="button"
          variant="ghost"
        >
          <span className="inline-flex items-center gap-1.5">
            <SparklesIcon className="size-3.5 text-primary" />
            <span>
              {t("clipper.templateBlueprintsToggle", {
                count: TEMPLATE_STARTER_BLUEPRINTS.length,
              })}
            </span>
          </span>
          {blueprintsOpen ? (
            <ChevronDownIcon className="size-3.5 text-muted-foreground" />
          ) : (
            <ChevronRightIcon className="size-3.5 text-muted-foreground" />
          )}
        </Button>

        <GridDisclosure open={blueprintsOpen}>
          <div className="flex flex-col gap-1.5 pt-1">
            {TEMPLATE_STARTER_BLUEPRINTS.map((bp) => (
              <div
                className="flex items-start justify-between gap-2 rounded-lg border border-border/75 bg-muted/20 p-2"
                key={bp.id}
              >
                <div className="flex min-w-0 items-start gap-2">
                  <SiteBrandMosaic brands={bp.brands} size="sm" />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-xs font-medium text-foreground">
                      {t(bp.nameKey)}
                    </span>
                    <span className="line-clamp-2 text-[10.5px] leading-snug text-muted-foreground">
                      {t(bp.descKey)}
                    </span>
                  </div>
                </div>
                <Button
                  className="shrink-0"
                  onClick={() => onCreateFromBlueprint(bp)}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  <PlusIcon className="size-3" />
                  <span>{t("clipper.templateBlueprintsUseBtn")}</span>
                </Button>
              </div>
            ))}
          </div>
        </GridDisclosure>
      </Card>
    </aside>
  );
}
