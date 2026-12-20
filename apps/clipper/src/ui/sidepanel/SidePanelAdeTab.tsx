import type { EditorWorkspaceDocSummary } from "@inkade/editor/core";
import { LazyRichMarkdownComposer } from "../shared/LazyEditor.tsx";
import { asDocumentId, CORE_ENTITY_TYPES, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  AdePlatformBadge,
  Badge,
  Button,
  Card,
  Checkbox,
  cn,
  Field,
  FieldLabel,
  Kbd,
  Separator,
} from "@inkade/ui/primitives";
import { SendIcon, UndoIcon } from "@inkade/ui/icons";
import { useEffect, useMemo } from "react";
import { HostKindPicker } from "../HostKindPicker.tsx";
import { getAdeHostLabel, getThreadStatusLabel } from "../shared/clipper-ui-helpers.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";

export interface SidePanelAdeTabProps {
  readonly isConfigured: boolean;
  readonly onDispatchAde: () => void;
  readonly onOpenDoc: (documentId: DocumentId) => void;
}

export function SidePanelAdeTab({
  isConfigured,
  onDispatchAde,
  onOpenDoc,
}: SidePanelAdeTabProps) {
  const { t } = useInkadeTranslation();
  const {
    adeKind,
    adePrompt,
    adeUndoPreviousPrompt,
    adeIncludeSelection,
    adeAppendDaily,
    adeSubmitting,
    selection,
    extracted,
    activeTab,
    lookup,
    relatedHits,
    spaces,
    setField,
    patch,
  } = useSidePanelStore();

  const presetPrompts = useMemo<readonly string[]>(
    () => [
      t("clipper.adePresetSummarize"),
      t("clipper.adePresetFactCheck"),
      t("clipper.adePresetArchitecture"),
      t("clipper.adePresetCompare"),
    ],
    [t],
  );

  useEffect(() => {
    if (adeUndoPreviousPrompt === null) return;
    const timer = setTimeout(() => {
      patch({ adeUndoPreviousPrompt: null });
    }, 5000);
    return () => clearTimeout(timer);
  }, [adeUndoPreviousPrompt, patch]);

  const workspaceDocs = useMemo<readonly EditorWorkspaceDocSummary[]>(() => {
    const out: EditorWorkspaceDocSummary[] = [];
    const seen = new Set<string>();
    if (lookup?.document) {
      seen.add(lookup.document.id);
      out.push({
        id: lookup.document.id,
        title: lookup.document.title,
        slug: lookup.document.slug,
        kind: lookup.document.kind,
        excerpt: lookup.document.excerpt,
        spaceId: lookup.document.spaceId,
        tags: lookup.document.tags,
      });
    }
    for (const hit of relatedHits) {
      if (seen.has(hit.documentId)) continue;
      seen.add(hit.documentId);
      out.push({
        id: hit.documentId,
        title: hit.title,
        slug: hit.documentId,
        kind: "clip",
        excerpt: hit.snippet.replace(/<\/?mark>/gi, ""),
      });
    }
    return out;
  }, [lookup?.document, relatedHits]);

  const handleApplyPreset = (preset: string) => {
    const trimmed = adePrompt.trim();
    if (!trimmed || presetPrompts.includes(trimmed)) {
      patch({ adePrompt: preset, adeUndoPreviousPrompt: null });
      return;
    }
    if (trimmed.includes(preset)) return;
    patch({
      adeUndoPreviousPrompt: adePrompt,
      adePrompt: `${trimmed}\n\n${preset}`,
    });
  };

  const adeKindLabel = getAdeHostLabel(t, adeKind);

  return (
    <>
      <Card className="gap-2.5 rounded-lg px-3 py-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-xs font-semibold text-foreground">
            {t("clipper.sidePanelAdeTitle")}
          </h2>
          <AdePlatformBadge kind={adeKind} label={adeKindLabel} size="sm" />
        </div>
        <Field className="w-full min-w-0">
          <FieldLabel className="text-[11.5px] text-muted-foreground" htmlFor="sp-ade-host">
            {t("clipper.sidePanelAdeHostLabel")}
          </FieldLabel>
          <HostKindPicker
            customInputId="sp-ade-custom-host"
            id="sp-ade-host"
            onChange={(val) => setField("adeKind", val)}
            value={adeKind}
          />
        </Field>

        <div className="flex flex-wrap items-center gap-1.5">
          {presetPrompts.map((preset) => {
            const isSelected = adePrompt.trim() === preset;
            return (
              <Button
                aria-pressed={isSelected}
                className={cn(
                  isSelected
                    ? "border-foreground/30 bg-foreground/8 text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
                key={preset}
                onClick={() => handleApplyPreset(preset)}
                size="xs"
                variant="outline"
              >
                <span>{preset}</span>
              </Button>
            );
          })}
        </div>

        {adeUndoPreviousPrompt !== null ? (
          <div className="flex items-center justify-between gap-2 rounded-md border border-border/80 bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground">
            <span className="truncate">{t("clipper.sidePanelAdePresetAppended")}</span>
            <Button
              onClick={() =>
                patch({ adePrompt: adeUndoPreviousPrompt, adeUndoPreviousPrompt: null })
              }
              size="xs"
              variant="outline"
            >
              <UndoIcon className="size-3" />
              <span>{t("clipper.sidePanelAdeUndoPreset")}</span>
            </Button>
          </div>
        ) : null}

        <Field className="w-full min-w-0">
          <FieldLabel className="text-[11.5px] text-muted-foreground" htmlFor="sp-ade-prompt">
            {t("clipper.sidePanelAdePromptLabel")}
          </FieldLabel>
          <LazyRichMarkdownComposer
            ariaLabel={t("clipper.sidePanelAdePromptLabel")}
            id="sp-ade-prompt"
            maxHeightClassName="max-h-40"
            minRows={3}
            onChange={(md) => setField("adePrompt", md)}
            onSubmit={onDispatchAde}
            placeholder={t("clipper.sidePanelAdePromptPlaceholder")}
            preset="compact"
            spaces={spaces}
            testId="sp-ade-prompt"
            value={adePrompt}
            workspaceDocs={workspaceDocs}
          />
        </Field>

        {selection ? (
          <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
            <Checkbox
              checked={adeIncludeSelection}
              onCheckedChange={(checked) => setField("adeIncludeSelection", Boolean(checked))}
            />
            <span>{t("clipper.sidePanelAdeIncludeSelection")}</span>
          </label>
        ) : null}

        <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
          <Checkbox
            checked={adeAppendDaily}
            onCheckedChange={(checked) => setField("adeAppendDaily", Boolean(checked))}
          />
          <span>{t("clipper.appendDailyToggle")}</span>
        </label>

        <Button
          disabled={!isConfigured || adeSubmitting || (!extracted && !activeTab?.url)}
          onClick={onDispatchAde}
          size="sm"
        >
          <SendIcon className="size-3.5" />
          <span>
            {adeSubmitting ? t("clipper.sidePanelAdeDispatching") : t("clipper.sidePanelAdeSubmitBtn")}
          </span>
          {!adeSubmitting ? <Kbd aria-hidden="true">⌘⏎</Kbd> : null}
        </Button>
      </Card>

      <Card className="gap-2.5 rounded-lg px-3 py-3">
        <h2 className="m-0 text-xs font-semibold text-foreground tabular-nums">
          {t("clipper.sidePanelAdeBindingsTitle", {
            count: lookup?.threadBindings.length ?? 0,
          })}
        </h2>
        {lookup && lookup.threadBindings.length > 0 ? (
          lookup.threadBindings.map((binding, index) => (
            <div className="flex flex-col gap-1.5" key={binding.id}>
              {index > 0 ? <Separator /> : null}
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <strong className="truncate text-xs font-medium text-foreground">
                    {binding.title || binding.externalThreadId}
                  </strong>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <AdePlatformBadge
                      kind={binding.adeKind}
                      label={getAdeHostLabel(t, binding.adeKind)}
                      size="sm"
                    />
                    <Badge size="sm" variant="outline">
                      {getThreadStatusLabel(t, binding.status)}
                    </Badge>
                  </div>
                  {binding.lastSummary ? (
                    <p className="m-0 line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                      {binding.lastSummary}
                    </p>
                  ) : null}
                </div>
                {binding.target.entityType === CORE_ENTITY_TYPES.byKey.Document ? (
                  <Button
                    className="h-auto shrink-0 px-1 py-0 text-xs"
                    onClick={() => onOpenDoc(asDocumentId(binding.target.entityId))}
                    size="xs"
                    variant="link"
                  >
                    {t("clipper.openInInkade")}
                  </Button>
                ) : null}
              </div>
            </div>
          ))
        ) : (
          <span className="text-xs text-muted-foreground">{t("clipper.sidePanelAdeNoBindings")}</span>
        )}
      </Card>
    </>
  );
}
