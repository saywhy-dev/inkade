import { asSpaceId, PUBLIC_SITE_SOURCE_TYPES, slugifyTitle, type PublicSite, type PublicSiteSourceType, type Space } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Checkbox,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Switch,
} from "@inkade/ui";
import type React from "react";
import { SpacePicker } from "../../features/shell/pickers/SpacePicker.tsx";

export interface GardenFormState {
  readonly sourceType: PublicSiteSourceType;
  readonly sourceId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly slug: string;
  readonly slugTouched: boolean;
  readonly exposedFields: readonly string[];
  readonly enableRss: boolean;
  readonly enabled: boolean;
}

export const EMPTY_GARDEN_FORM: GardenFormState = {
  sourceType: PUBLIC_SITE_SOURCE_TYPES.byKey.Space,
  sourceId: "",
  title: "",
  subtitle: "",
  slug: "",
  slugTouched: false,
  exposedFields: [],
  enableRss: true,
  enabled: true,
};

export function createInitialGardenFormState(params: {
  readonly matchedExistingSite: PublicSite | null;
  readonly presetSource: {
    readonly sourceType: PublicSiteSourceType;
    readonly sourceId: string;
    readonly suggestedTitle?: string | undefined;
  } | null;
  readonly activeSpaces: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly savedViews: ReadonlyArray<{ readonly id: string; readonly name: string }>;
}): GardenFormState {
  const { matchedExistingSite, presetSource, activeSpaces, savedViews } = params;
  if (matchedExistingSite) {
    return {
      sourceType: matchedExistingSite.sourceType,
      sourceId: matchedExistingSite.sourceId,
      title: matchedExistingSite.title,
      subtitle: matchedExistingSite.subtitle,
      slug: matchedExistingSite.slug,
      slugTouched: true,
      exposedFields: [...matchedExistingSite.exposedFields],
      enableRss: matchedExistingSite.enableRss,
      enabled: matchedExistingSite.enabled,
    };
  }
  const sourceType = presetSource?.sourceType ?? "space";
  const sourceId =
    presetSource?.sourceId ??
    (sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space ? activeSpaces[0]?.id ?? "" : savedViews[0]?.id ?? "");
  const defaultTitle =
    presetSource?.suggestedTitle ??
    (sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space
      ? activeSpaces.find((s) => s.id === sourceId)?.name
      : savedViews.find((v) => v.id === sourceId)?.name) ??
    "";
  return {
    sourceType,
    sourceId,
    title: defaultTitle,
    subtitle: "",
    slug: defaultTitle ? slugifyTitle(defaultTitle) : "",
    slugTouched: false,
    exposedFields: [],
    enableRss: true,
    enabled: true,
  };
}

function toggleExposedField(
  exposedFields: readonly string[],
  key: string,
  checked: boolean,
): readonly string[] {
  if (checked) {
    return exposedFields.includes(key) ? exposedFields : [...exposedFields, key];
  }
  return exposedFields.filter((item) => item !== key);
}

function GardenExposedFieldsAndToggles({
  formState,
  availableFields,
  onPatch,
}: {
  readonly formState: GardenFormState;
  readonly availableFields: ReadonlyArray<{ readonly key: string; readonly label: string }>;
  readonly onPatch: (patch: Partial<GardenFormState>) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <div className="flex flex-col gap-2">
        <span className="text-xs font-medium text-foreground">{t("garden.fieldExposedFields")}</span>
        {availableFields.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("garden.fieldExposedFieldsEmpty")}</p>
        ) : (
          <div className="flex flex-wrap gap-2 rounded-lg border bg-muted/20 p-2.5">
            {availableFields.map((field) => (
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs" key={field.key}>
                <Checkbox
                  checked={formState.exposedFields.includes(field.key)}
                  onCheckedChange={(val) =>
                    onPatch({ exposedFields: toggleExposedField(formState.exposedFields, field.key, Boolean(val)) })
                  }
                />
                <span>{field.label}</span>
                <span className="font-mono text-[11px] text-muted-foreground">{field.key}</span>
              </label>
            ))}
          </div>
        )}
      </div>
      <div className="flex flex-col gap-2 rounded-lg border p-3">
        <label className="flex cursor-pointer items-center justify-between gap-3 text-xs">
          <span>{t("garden.fieldEnableRss")}</span>
          <Switch aria-label={t("garden.fieldEnableRss")} checked={formState.enableRss} onCheckedChange={(enableRss) => onPatch({ enableRss })} />
        </label>
        <label className="flex cursor-pointer items-center justify-between gap-3 text-xs">
          <span>{t("garden.fieldEnabled")}</span>
          <Switch aria-label={t("garden.fieldEnabled")} checked={formState.enabled} onCheckedChange={(enabled) => onPatch({ enabled })} />
        </label>
      </div>
    </>
  );
}

export function DigitalGardenFormFields({
  formState,
  matchedExistingSite,
  spaces,
  targetChoices,
  availableFields,
  onPatch,
  onSwitchSourceType,
}: {
  readonly formState: GardenFormState;
  readonly matchedExistingSite: PublicSite | null;
  readonly spaces: readonly Space[];
  readonly targetChoices: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly availableFields: ReadonlyArray<{ readonly key: string; readonly label: string }>;
  readonly onPatch: (patch: Partial<GardenFormState>) => void;
  readonly onSwitchSourceType: (nextType: PublicSiteSourceType) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-foreground">{t("garden.fieldSourceType")}</span>
        <SegmentedControl size="sm">
          <SegmentedControlItem onClick={() => onSwitchSourceType("space")} pressed={formState.sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space}>
            {t("garden.sourceSpace")}
          </SegmentedControlItem>
          <SegmentedControlItem onClick={() => onSwitchSourceType("saved_view")} pressed={formState.sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.SavedView}>
            {t("garden.sourceSavedView")}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-foreground">{t("garden.fieldSourceTarget")}</span>
        {formState.sourceType === PUBLIC_SITE_SOURCE_TYPES.byKey.Space ? (
          <SpacePicker
            onChange={(nextSpaceId) => {
              const chosen = spaces.find((space) => space.id === nextSpaceId);
              onPatch({
                sourceId: nextSpaceId,
                title: chosen && !matchedExistingSite ? chosen.name : formState.title,
                slug:
                  chosen && !matchedExistingSite && !formState.slugTouched
                    ? slugifyTitle(chosen.name)
                    : formState.slug,
                ...(matchedExistingSite || nextSpaceId === formState.sourceId
                  ? {}
                  : { exposedFields: [] }),
              });
            }}
            spaces={spaces}
            value={formState.sourceId ? asSpaceId(formState.sourceId) : null}
          />
        ) : (
          <Select
            onValueChange={(next) => {
              if (!next) return;
              const chosen = targetChoices.find((item) => item.id === next);
              onPatch({
                sourceId: next,
                title: chosen && !matchedExistingSite ? chosen.name : formState.title,
                slug:
                  chosen && !matchedExistingSite && !formState.slugTouched
                    ? slugifyTitle(chosen.name)
                    : formState.slug,
                ...(matchedExistingSite || next === formState.sourceId
                  ? {}
                  : { exposedFields: [] }),
              });
            }}
            value={formState.sourceId}
          >
            <SelectTrigger size="sm">
              <SelectValue placeholder={t("garden.fieldSourceTarget")}>
                {targetChoices.find((item) => item.id === formState.sourceId)?.name ??
                  t("garden.fieldSourceTarget")}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {targetChoices.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-foreground" htmlFor="garden-title">{t("garden.fieldTitle")}</label>
          <Input
            id="garden-title"
            onChange={(e) => {
              const nextVal = e.target.value;
              onPatch({
                title: nextVal,
                slug: !formState.slugTouched && !matchedExistingSite ? slugifyTitle(nextVal) : formState.slug,
              });
            }}
            placeholder={t("garden.fieldTitlePlaceholder")}
            required
            size="sm"
            value={formState.title}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-medium text-foreground" htmlFor="garden-slug">{t("garden.fieldSlug")}</label>
          <Input
            id="garden-slug"
            onChange={(e) => onPatch({ slugTouched: true, slug: e.target.value.toLowerCase() })}
            placeholder={t("garden.fieldSlugPlaceholder")}
            required
            size="sm"
            value={formState.slug}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-xs font-medium text-foreground" htmlFor="garden-subtitle">{t("garden.fieldSubtitle")}</label>
        <Input
          id="garden-subtitle"
          onChange={(e) => onPatch({ subtitle: e.target.value })}
          placeholder={t("garden.fieldSubtitlePlaceholder")}
          size="sm"
          value={formState.subtitle}
        />
      </div>

      <GardenExposedFieldsAndToggles
        availableFields={availableFields}
        formState={formState}
        onPatch={onPatch}
      />
    </>
  );
}
