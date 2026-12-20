import {
  asSavedViewId,
  asSpaceId,
  isDocumentSavedView,
  PUBLIC_SITE_SOURCE_TYPES,
  slugifyTitle,
  type PublicSite,
  type PublicSiteSourceType,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useCreatePublicSiteMutation,
  useInkadePropertySchemas,
  useInkadePublicSites,
  useInkadeSavedViews,
  useInkadeSpaces,
  useUpdatePublicSiteMutation,
} from "@inkade/sdk/react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@inkade/ui";
import { GlobeIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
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

export function DigitalGardenDialog({
  open,
  onOpenChange,
  initialSite = null,
  presetSource = null,
}: DigitalGardenDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const spacesQuery = useInkadeSpaces({ enabled: open });
  const savedViewsQuery = useInkadeSavedViews({ enabled: open });
  const schemasQuery = useInkadePropertySchemas({ entityType: "document" }, { enabled: open });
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

  useEffect(() => {
    if (!open) return;
    setFormState(
      createInitialGardenFormState({ matchedExistingSite, presetSource, activeSpaces, savedViews }),
    );
  }, [activeSpaces, matchedExistingSite, open, presetSource, savedViews]);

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
    setFormState((prev) => ({
      ...prev,
      sourceType: nextType,
      sourceId: first?.id ?? "",
      title: !matchedExistingSite && !prev.title && first ? first.name : prev.title,
    }));
  };

  const handleSubmit = (event: React.FormEvent): void => {
    event.preventDefault();
    if (!formState.title.trim() || !formState.sourceId.trim()) return;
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
            <DigitalGardenFormFields availableFields={availableFields} formState={formState} matchedExistingSite={matchedExistingSite} onPatch={(patch) => setFormState((prev) => ({ ...prev, ...patch }))} onSwitchSourceType={handleSwitchSourceType} spaces={activeSpaces} targetChoices={targetChoices} />
          </DialogPanel>
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)} type="button" variant="ghost">{t("garden.cancel")}</Button>
            <Button disabled={!formState.title.trim() || !formState.sourceId.trim()} loading={createMutation.isPending || updateMutation.isPending} type="submit">{t("garden.saveSubmit")}</Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
