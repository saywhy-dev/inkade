import type { RenderedClipPlan } from "@inkade/clipper-core/templates";
import { parseArticleSnapshotDocument, type ExtractedArticle } from "@inkade/clipper-core/utils";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  ScrollArea,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
} from "@inkade/ui/primitives";
import React, { useEffect, useState } from "react";
import { commentsToTemplateHighlights } from "../../shared/comment-helpers.ts";
import { LazyInkadeRichText, LazyRichMarkdownComposer } from "../shared/LazyEditor.tsx";
import { usePopupStore } from "../stores/popup-store.ts";
import type { PopupClipViewModel } from "./derivePopupClipViewModel.ts";

/**
 * Personal note / rendered preview / body edit tabs, including the live Liquid template plan.
 * Only mounted once the details disclosure is expanded, so the fast path stays a single screen.
 */
export function PopupClipBodyTabs({
  vm,
  extracted,
  onMarkEdited,
  onClipPage,
}: {
  readonly vm: PopupClipViewModel;
  readonly extracted: ExtractedArticle;
  readonly onMarkEdited: () => void;
  readonly onClipPage: (action: "create-new" | "update-body" | "update-meta") => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const {
    selection,
    selectionMarkdown,
    existingLookup,
    activeContentTab,
    personalNote,
    bodyOverride,
    bodyEditedManually,
    setField,
    patch,
  } = usePopupStore();

  const [liveTemplatePlan, setLiveTemplatePlan] = useState<RenderedClipPlan | null>(null);

  useEffect(() => {
    const template = vm.selectedTemplate;
    if (!template) {
      setLiveTemplatePlan(null);
      return;
    }
    let cancelled = false;
    void import("@inkade/clipper-core/templates")
      .then(({ renderClipTemplate }) => {
        if (cancelled) return;
        try {
          setLiveTemplatePlan(
            renderClipTemplate(template, {
              article: extracted,
              doc: parseArticleSnapshotDocument(extracted.htmlSnapshot),
              highlights: commentsToTemplateHighlights(existingLookup?.comments),
              selection: selection ?? undefined,
              selectionMarkdown,
            }),
          );
        } catch {
          setLiveTemplatePlan(null);
        }
      })
      .catch(() => {
        if (!cancelled) setLiveTemplatePlan(null);
      });
    return () => {
      cancelled = true;
    };
  }, [existingLookup?.comments, extracted, selection, selectionMarkdown, vm.selectedTemplate]);

  const renderedPreviewMarkdown = liveTemplatePlan?.contentMarkdown ?? extracted.markdown;
  const effectiveBodyValue = bodyEditedManually ? bodyOverride : renderedPreviewMarkdown;
  const defaultSubmitAction = existingLookup?.found ? "update-body" : "create-new";
  const renderedPropsEntries = liveTemplatePlan?.properties
    ? Object.entries(liveTemplatePlan.properties)
    : [];

  return (
    <div className="min-w-0" data-testid="clip-body-tabs">
      <Tabs
        className="gap-1.5"
        onValueChange={(val: unknown) => {
          if (val === "note" || val === "preview" || val === "edit") {
            setField("activeContentTab", val);
          }
        }}
        value={activeContentTab}
      >
        <TabsList className="w-full" size="sm" variant="default">
          <TabsTab className="flex-1 text-[11.5px]" value="note">
            {t("clipper.popupNoteTab")}
          </TabsTab>
          <TabsTab className="flex-1 text-[11.5px]" value="preview">
            {t("clipper.popupPreviewTab")}
          </TabsTab>
          <TabsTab className="flex-1 text-[11.5px]" value="edit">
            {t("clipper.popupBodyEditTab")}
          </TabsTab>
        </TabsList>

        <TabsPanel value="note">
          <LazyRichMarkdownComposer
            ariaLabel={t("clipper.popupNoteTab")}
            maxHeightClassName="max-h-32"
            minRows={2}
            onChange={(md) => {
              onMarkEdited();
              setField("personalNote", md);
            }}
            onSubmit={() => onClipPage(defaultSubmitAction)}
            placeholder={t("clipper.popupPersonalNotePlaceholder")}
            preset="compact"
            value={personalNote}
          />
        </TabsPanel>

        <TabsPanel value="preview">
          <div className="flex flex-col gap-1.5 rounded-md border border-border/80 bg-muted/25 p-2">
            {vm.selectedTemplate ? (
              <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                <span className="truncate">
                  {t("clipper.popupInsertTemplatePreviewHint", {
                    name: vm.selectedTemplate.name,
                  })}
                </span>
              </div>
            ) : null}
            {renderedPropsEntries.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1">
                <span className="text-[10.5px] text-muted-foreground">
                  {t("clipper.templateTesterPropsLabel")}:
                </span>
                {renderedPropsEntries.slice(0, 6).map(([k, v]) => {
                  const displayVal =
                    typeof v === "string" || typeof v === "number" || typeof v === "boolean"
                      ? String(v)
                      : JSON.stringify(v ?? "");
                  return (
                    <Badge key={k} size="sm" variant="secondary">
                      {`${k}: ${displayVal}`}
                    </Badge>
                  );
                })}
              </div>
            ) : null}
            <ScrollArea className="h-auto w-full" lockAxis="x" maxHeight="10rem" overscrollContain>
              <LazyInkadeRichText compact markdown={renderedPreviewMarkdown.slice(0, 8000)} />
            </ScrollArea>
          </div>
        </TabsPanel>

        <TabsPanel value="edit">
          <LazyRichMarkdownComposer
            ariaLabel={t("clipper.popupBodyEditTab")}
            maxHeightClassName="max-h-44"
            minRows={4}
            onChange={(md) => {
              onMarkEdited();
              patch({ bodyEditedManually: true, bodyOverride: md });
            }}
            onSubmit={() => onClipPage(defaultSubmitAction)}
            placeholder={t("clipper.popupBodyEditPlaceholder")}
            preset="compact"
            value={effectiveBodyValue}
          />
        </TabsPanel>
      </Tabs>
    </div>
  );
}
