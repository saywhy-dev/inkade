import type { EditorWorkspaceDocSummary } from "@inkade/editor/core";
import { LazyRichMarkdownComposer } from "../shared/LazyEditor.tsx";
import {
  ADE_THREAD_STATUSES,
  asDocumentId,
  CORE_ENTITY_TYPES,
  type DocumentId,
  type ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { InlineCallout, KbdChordGroup } from "@inkade/ui/composites";
import {
  AdePlatformBadge,
  Badge,
  Button,
  Card,
  Checkbox,
  cn,
  Field,
  FieldLabel,
  Separator,
} from "@inkade/ui/primitives";
import { CopyIcon, SendIcon, StopIcon, UndoIcon } from "@inkade/ui/icons";
import { useEffect, useMemo } from "react";
import { HostKindPicker } from "../HostKindPicker.tsx";
import { getAdeHostLabel, getThreadStatusLabel } from "../shared/clipper-ui-helpers.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { DOCUMENT_KINDS } from "@inkade/core/pure";

export interface SidePanelAdeTabProps {
  readonly isConfigured: boolean;
  readonly includeFullPage?: boolean | undefined;
  readonly onIncludeFullPageChange?: ((checked: boolean) => void) | undefined;
  readonly onCopyContext?: (() => void) | undefined;
  readonly onCancelBinding?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly cancelingBindingId?: ThreadBindingId | null | undefined;
  readonly onDispatchAde: () => void;
  readonly onOpenDoc: (documentId: DocumentId) => void;
}

const ACTIVE_BINDING_STATUSES = new Set<string>([
  ADE_THREAD_STATUSES.byKey.Queued,
  ADE_THREAD_STATUSES.byKey.Running,
  ADE_THREAD_STATUSES.byKey.WaitingInput,
]);

export function SidePanelAdeTab({
  isConfigured,
  includeFullPage = false,
  onIncludeFullPageChange,
  onCopyContext,
  onCancelBinding,
  cancelingBindingId = null,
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
    connectionStatus,
    selection,
    extracted,
    activeTab,
    lookup,
    relatedHits,
    spaces,
    setField,
    patch,
  } = useSidePanelStore();

  const isOffline =
    connectionStatus === "error" || (typeof navigator !== "undefined" && navigator.onLine === false);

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
        // Search endpoints omit `slug`; use documentId only as a stable fallback when absent.
        slug: hit.slug ?? hit.documentId,
        kind: DOCUMENT_KINDS.byKey.Clip,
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
  const quoteText = adeIncludeSelection && selection?.quote ? selection.quote.trim() : "";
  let sendBtnLabel = t("clipper.sidePanelAdeSubmitBtn");
  if (adeSubmitting) {
    sendBtnLabel = t("clipper.sidePanelAdeDispatching");
  } else if (isOffline) {
    sendBtnLabel = t("clipper.sidePanelAdeQueueOnOfflineBtn");
  }

  return (
    <div className="flex flex-col gap-2.5">
      {isOffline ? (
        <InlineCallout
          actions={
            onCopyContext ? (
              <Button onClick={onCopyContext} size="xs" type="button" variant="outline">
                <CopyIcon className="size-3" />
                <span>{t("clipper.sidePanelCopyContextBtn")}</span>
              </Button>
            ) : undefined
          }
          tone="warning"
        >
          {t("clipper.sidePanelHandoffOfflineNotice")}
        </InlineCallout>
      ) : null}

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

        {extracted && onIncludeFullPageChange ? (
          <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
            <Checkbox
              checked={includeFullPage}
              onCheckedChange={(checked) => onIncludeFullPageChange(Boolean(checked))}
            />
            <span>{t("clipper.sidePanelHandoffIncludeFullPage")}</span>
          </label>
        ) : null}

        <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
          <Checkbox
            checked={adeAppendDaily}
            onCheckedChange={(checked) => setField("adeAppendDaily", Boolean(checked))}
          />
          <span>{t("clipper.appendDailyToggle")}</span>
        </label>

        {/* Explicit scope preview before outbound confirm */}
        <div
          className="flex flex-col gap-1.5 rounded-md border border-border/80 bg-muted/35 p-2.5 text-[11px]"
          data-testid="sidepanel-handoff-scope-preview"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-muted-foreground">
              {t("clipper.sidePanelHandoffScopePreviewTitle")}
            </span>
            <Badge size="sm" variant={includeFullPage ? "warning" : "outline"}>
              {includeFullPage && extracted?.markdown
                ? t("clipper.sidePanelHandoffFullPageIncluded", {
                    count: extracted.markdown.length,
                  })
                : t("clipper.sidePanelHandoffFullPageExcluded")}
            </Badge>
          </div>
          {quoteText ? (
            <blockquote className="m-0 line-clamp-3 border-l-2 border-primary/40 pl-2 text-foreground">
              {quoteText}
            </blockquote>
          ) : (
            <span className="text-muted-foreground">{t("clipper.sidePanelHandoffNoSelection")}</span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            className="flex-1"
            data-testid="sidepanel-handoff-send-btn"
            disabled={!isConfigured || adeSubmitting || (!extracted && !activeTab?.url)}
            onClick={onDispatchAde}
            size="sm"
          >
            <SendIcon className="size-3.5" />
            <span>{sendBtnLabel}</span>
            {!adeSubmitting ? <KbdChordGroup chord="⌘+⏎" size="sm" /> : null}
          </Button>
          {onCopyContext ? (
            <Button
              aria-label={t("clipper.sidePanelCopyContextBtn")}
              onClick={onCopyContext}
              size="sm"
              title={t("clipper.sidePanelCopyContextBtn")}
              type="button"
              variant="outline"
            >
              <CopyIcon className="size-3.5" />
            </Button>
          ) : null}
        </div>
      </Card>

      <Card className="gap-2.5 rounded-lg px-3 py-3">
        <h2 className="m-0 text-xs font-semibold text-foreground tabular-nums">
          {t("clipper.sidePanelAdeBindingsTitle", {
            count: lookup?.threadBindings.length ?? 0,
          })}
        </h2>
        {lookup && lookup.threadBindings.length > 0 ? (
          lookup.threadBindings.map((binding, index) => {
            const canStop = Boolean(onCancelBinding) && ACTIVE_BINDING_STATUSES.has(binding.status);
            return (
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
                  <div className="flex shrink-0 flex-col items-end gap-1">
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
                    {canStop ? (
                      <Button
                        disabled={cancelingBindingId === binding.id}
                        onClick={() => onCancelBinding?.(binding.id)}
                        size="xs"
                        type="button"
                        variant="destructive-outline"
                      >
                        <StopIcon className="size-3" />
                        <span>{t("clipper.sidePanelBindingStopBtn")}</span>
                      </Button>
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })
        ) : (
          <span className="text-xs text-muted-foreground">{t("clipper.sidePanelAdeNoBindings")}</span>
        )}
      </Card>
    </div>
  );
}
