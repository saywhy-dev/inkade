import {
  asSavedViewId,
  asSpaceId,
  isDocumentSavedView,
  PUBLIC_SITE_SOURCE_TYPES,
  slugifyTitle,
  type PublicSite,
  type PublicSiteScopePreview,
  type PublicSiteSourceType,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreatePublicSiteMutation,
  useInkadePropertySchemas,
  useInkadePublicSitePreview,
  useInkadePublicSites,
  useInkadeSavedViews,
  useInkadeSpaces,
  useUpdatePublicSiteMutation,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  InlineCallout,
} from "@inkade/ui";
import { GlobeIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { isImeReactKeyEvent } from "../lib/shortcuts.ts";
import {
  createInitialGardenFormState,
  DigitalGardenFormFields,
  EMPTY_GARDEN_FORM,
  type GardenFormState,
} from "./digital-garden/DigitalGardenFormFields.tsx";
import {
  buildGardenPublicUrl,
  buildGardenRssUrl,
  DigitalGardenStatusBanner,
} from "./digital-garden/DigitalGardenStatusBanner.tsx";

export { buildGardenPublicUrl, buildGardenRssUrl };

export interface DigitalGardenPresetSource {
  readonly sourceType: PublicSiteSourceType;
  readonly sourceId: string;
  readonly suggestedTitle?: string | undefined;
}

export interface DigitalGardenDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialSite?: PublicSite | null | undefined;
  readonly presetSource?: DigitalGardenPresetSource | null | undefined;
}

function collectGardenAvailableFields(
  schemas: ReturnType<typeof useInkadePropertySchemas>["data"],
  sourceType: PublicSiteSourceType,
  sourceId: string,
): Array<{ readonly key: string; readonly label: string }> {
  const seen = new Set<string>();
  const fields: Array<{ readonly key: string; readonly label: string }> = [];
  for (const schema of schemas ?? []) {
    if (sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space && sourceId && schema.spaceId !== sourceId) continue;
    if (!schema.spaceId) continue;
    for (const field of schema.fields) {
      if (!seen.has(field.key)) {
        seen.add(field.key);
        fields.push({ key: field.key, label: field.label });
      }
    }
  }
  return fields;
}

function GardenScopePreviewCard({
  isPending,
  isError,
  preview,
  onRetry,
  requireConfirm,
  confirmed,
  onConfirmedChange,
}: {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly preview: PublicSiteScopePreview | undefined;
  readonly onRetry: () => void;
  readonly requireConfirm: boolean;
  readonly confirmed: boolean;
  readonly onConfirmedChange: (checked: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const totalCount = preview ? preview.documentCount : 0;
  const attachmentCount = preview ? preview.attachmentCount : 0;
  const sampleDocs = preview ? preview.documents.slice(0, 6) : [];
  const overflowCount = Math.max(0, totalCount - sampleDocs.length);

  let previewContent: React.ReactElement;
  if (isPending) {
    previewContent = <p className="text-xs text-muted-foreground">{t("garden.previewLoading")}</p>;
  } else if (isError) {
    previewContent = (
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-destructive-text">{t("gardenPreview.loadFailed")}</p>
        <Button onClick={onRetry} size="xs" type="button" variant="outline">
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (totalCount === 0) {
    previewContent = <p className="text-xs text-muted-foreground">{t("garden.previewEmptyDocs")}</p>;
  } else {
    previewContent = (
      <ul className="flex flex-col gap-1 text-xs text-foreground/90">
        {sampleDocs.map((doc) => (
          <li className="flex items-center justify-between gap-2 truncate" key={doc.id}>
            <span className="truncate">{doc.title || t("common.untitled")}</span>
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{doc.kind}</span>
          </li>
        ))}
        {overflowCount > 0 ? (
          <li className="text-[11px] text-muted-foreground">
            {t("garden.previewMoreDocs", { count: overflowCount })}
          </li>
        ) : null}
      </ul>
    );
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/20 p-3" data-testid="garden-scope-preview">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">{t("garden.previewTitle")}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant="secondary">
            {t("garden.previewCountSummary", { count: totalCount })}
          </Badge>
          {attachmentCount > 0 ? (
            <Badge size="sm" variant="outline">
              {t("gardenPreview.attachments", { count: attachmentCount })}
            </Badge>
          ) : null}
        </div>
      </div>
      {previewContent}
      <InlineCallout
        icon={<GlobeIcon className="size-3.5" />}
        title={t("garden.previewDynamicWarningTitle")}
        tone="info"
      >
        <span>{t("garden.previewDynamicWarningDesc")}</span>
      </InlineCallout>
      {requireConfirm ? (
        <label className="flex cursor-pointer items-start gap-2 pt-0.5 text-xs text-foreground">
          <Checkbox
            checked={confirmed}
            data-testid="garden-boundary-confirm-checkbox"
            disabled={isPending || isError || !preview}
            onCheckedChange={(val) => onConfirmedChange(Boolean(val))}
          />
          <span>{t("garden.previewBoundaryConfirm", { count: totalCount })}</span>
        </label>
      ) : null}
    </div>
  );
}

export function DigitalGardenDialog({
  open,
  onOpenChange,
  initialSite = null,
  presetSource = null,
}: DigitalGardenDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const spacesQuery = useInkadeSpaces({ enabled: open });
  const savedViewsQuery = useInkadeSavedViews({ enabled: open });
  const schemasQuery = useInkadePropertySchemas({ entityType: CORE_ENTITY_TYPES.byKey.Document }, { enabled: open });
  const sitesQuery = useInkadePublicSites({ enabled: open });

  const activeSpaces = useMemo(
    () => (spacesQuery.data ?? []).filter((s) => s.archivedAt === null),
    [spacesQuery.data],
  );
  const savedViews = useMemo(
    () => (savedViewsQuery.data ?? []).filter(isDocumentSavedView),
    [savedViewsQuery.data],
  );
  const matchedExistingSite = useMemo(() => {
    if (initialSite) return initialSite;
    if (!presetSource) return null;
    return (
      (sitesQuery.data ?? []).find(
        (site) =>
          site.sourceType === presetSource.sourceType &&
          site.sourceId === presetSource.sourceId,
      ) ?? null
    );
  }, [initialSite, presetSource, sitesQuery.data]);

  const [formState, setFormState] = useState<GardenFormState>(EMPTY_GARDEN_FORM);
  const [boundaryConfirmed, setBoundaryConfirmed] = useState(false);
  const lastInitKeyRef = useRef<string | null>(null);
  const initKey = [
    initialSite ? initialSite.id : "",
    matchedExistingSite ? matchedExistingSite.id : "",
    presetSource ? presetSource.sourceType : "",
    presetSource ? presetSource.sourceId : "",
    presetSource && presetSource.suggestedTitle !== undefined ? presetSource.suggestedTitle : "",
  ].join("|");

  useEffect(() => {
    if (!open) {
      lastInitKeyRef.current = null;
      return;
    }
    if (lastInitKeyRef.current !== initKey) {
      lastInitKeyRef.current = initKey;
      setBoundaryConfirmed(false);
      setFormState(
        createInitialGardenFormState({ matchedExistingSite, presetSource, activeSpaces, savedViews }),
      );
      return;
    }
    // Queries may finish after the dialog opens. Backfill only while the form is still pristine
    // so background refetches never overwrite what the user has already typed.
    setFormState((prev) => {
      if (prev.sourceId !== "" || prev.title !== "" || prev.slug !== "" || prev.subtitle !== "") {
        return prev;
      }
      const next = createInitialGardenFormState({
        matchedExistingSite,
        presetSource,
        activeSpaces,
        savedViews,
      });
      if (next.sourceId === "" && next.title === "") return prev;
      return next;
    });
  }, [activeSpaces, initKey, initialSite, matchedExistingSite, open, presetSource, savedViews]);

  const trimmedSourceId = formState.sourceId.trim();
  const previewInput = useMemo(
    () => (trimmedSourceId ? { sourceType: formState.sourceType, sourceId: trimmedSourceId } : null),
    [formState.sourceType, trimmedSourceId],
  );
  const previewQuery = useInkadePublicSitePreview(previewInput, {
    enabled: open && Boolean(previewInput),
  });
  const requireBoundaryConfirm = !matchedExistingSite;

  const availableFields = useMemo(
    () => collectGardenAvailableFields(schemasQuery.data, formState.sourceType, formState.sourceId),
    [formState.sourceId, formState.sourceType, schemasQuery.data],
  );

  const createMutation = useCreatePublicSiteMutation({
    onSuccess: (created) => {
      inkadeNotifier.success(t("garden.savedToast"));
      setFormState((prev) => ({ ...prev, slug: created.slug, slugTouched: true }));
      onOpenChange(false);
    },
    onError: (err) => inkadeNotifier.error(t("garden.saveFailedToast"), err),
  });
  const updateMutation = useUpdatePublicSiteMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("garden.savedToast"));
      onOpenChange(false);
    },
    onError: (err) => inkadeNotifier.error(t("garden.saveFailedToast"), err),
  });

  const handleSwitchSourceType = (nextType: PublicSiteSourceType): void => {
    const first = nextType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space ? activeSpaces[0] : savedViews[0];
    setBoundaryConfirmed(false);
    setFormState((prev) => {
      let nextSlug = prev.slug;
      if (!matchedExistingSite && !prev.slugTouched) {
        nextSlug = first ? slugifyTitle(first.name) : "";
      }
      let nextExposedFields: readonly string[] = [];
      if (matchedExistingSite) nextExposedFields = prev.exposedFields;
      return {
        ...prev,
        sourceType: nextType,
        sourceId: first?.id ?? "",
        title: matchedExistingSite ? prev.title : (first?.name ?? ""),
        slug: nextSlug,
        exposedFields: nextExposedFields,
      };
    });
  };

  const handleSubmit = (event: React.FormEvent): void => {
    event.preventDefault();
    if (!formState.title.trim() || !formState.sourceId.trim()) return;
    if (requireBoundaryConfirm && !boundaryConfirmed) return;
    const payload = {
      title: formState.title.trim(), subtitle: formState.subtitle.trim(),
      slug: (formState.slug.trim() || slugifyTitle(formState.title)).toLowerCase(),
      sourceType: formState.sourceType,
      sourceId: formState.sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space ? asSpaceId(formState.sourceId) : asSavedViewId(formState.sourceId),
      exposedFields: [...formState.exposedFields], enableRss: formState.enableRss, enabled: formState.enabled,
    };
    if (matchedExistingSite) updateMutation.mutate({ siteId: matchedExistingSite.id, input: payload });
    else createMutation.mutate(payload);
  };

  const targetChoices = formState.sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space
    ? activeSpaces.map((s) => ({ id: s.id, name: s.name }))
    : savedViews.map((v) => ({ id: v.id, name: v.name }));

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-lg">
        <form
          onKeyDown={(e) => {
            if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
          }}
          onSubmit={handleSubmit}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><GlobeIcon className="size-4 text-primary" /><span>{t("garden.modalTitle")}</span></DialogTitle>
            <DialogDescription>{t("garden.modalSubtitle")}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-4 py-3">
            {matchedExistingSite ? <DigitalGardenStatusBanner site={matchedExistingSite} /> : null}
            <DigitalGardenFormFields
              availableFields={availableFields}
              formState={formState}
              matchedExistingSite={matchedExistingSite}
              onPatch={(patch) => {
                if (patch.sourceId !== undefined || patch.sourceType !== undefined) {
                  setBoundaryConfirmed(false);
                }
                setFormState((prev) => ({ ...prev, ...patch }));
              }}
              onSwitchSourceType={handleSwitchSourceType}
              spaces={activeSpaces}
              targetChoices={targetChoices}
            />
            <GardenScopePreviewCard
              confirmed={boundaryConfirmed}
              isError={previewQuery.isError}
              isPending={Boolean(previewInput) && previewQuery.isPending}
              onConfirmedChange={setBoundaryConfirmed}
              onRetry={() => {
                void previewQuery.refetch();
              }}
              preview={previewQuery.data}
              requireConfirm={requireBoundaryConfirm}
            />
          </DialogPanel>
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)} type="button" variant="ghost">{t("garden.cancel")}</Button>
            <Button disabled={!formState.title.trim() || !trimmedSourceId || (requireBoundaryConfirm && (!boundaryConfirmed || previewQuery.isPending || previewQuery.isError || !previewQuery.data))} loading={createMutation.isPending || updateMutation.isPending} type="submit">{t("garden.saveSubmit")}</Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
