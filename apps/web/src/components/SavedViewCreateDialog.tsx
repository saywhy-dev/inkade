import {
  asSpaceId,
  DOCUMENT_KINDS,
  SAVED_VIEW_DISPLAY_MODES,
  stripTagPrefix,
  type DocumentKind,
  type SavedViewDisplayMode,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeMutation } from "@inkade/sdk/react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  FilterSelect,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SPACE_COLOR_NAMES,
  SPACE_COLOR_PALETTE,
  type SpaceColorName,
  Switch,
} from "@inkade/ui";
import { zodResolver } from "@hookform/resolvers/zod";
import { BookmarkIcon, CheckIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo } from "react";
import { useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { z } from "zod";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import {
  getDocumentKindOptions,
  getSpaceColorLabels,
  type OptionDescriptor,
} from "./shell/domain-labels.ts";

export interface SavedViewCreateDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaces: readonly Space[];
  readonly existingCount: number;
}

interface SavedViewFormValues {
  name: string;
  spaceId: string | null;
  kind: DocumentKind | null;
  tag: string;
  pinnedOnly: boolean;
  unreadOnly: boolean;
  displayMode: SavedViewDisplayMode;
  groupByField: string;
  color: SpaceColorName;
}

const DEFAULT_SAVED_VIEW_VALUES: SavedViewFormValues = {
  name: "", spaceId: null, kind: null, tag: "", pinnedOnly: false,
  unreadOnly: false, displayMode: "grid", groupByField: "", color: "indigo",
};

function SavedViewColorSwatches({
  selectedColor,
  onSelect,
}: {
  readonly selectedColor: SpaceColorName;
  readonly onSelect: (color: SpaceColorName) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const colorLabels = useMemo(() => getSpaceColorLabels(t), [t]);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {SPACE_COLOR_NAMES.map((colorName: SpaceColorName) => {
        const swatch = SPACE_COLOR_PALETTE[colorName];
        const selected = selectedColor === colorName;
        return (
          <button
            aria-label={colorLabels[colorName]}
            aria-pressed={selected}
            className={`inline-flex size-6 cursor-pointer items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${swatch.dotBg} ${
              selected ? "outline-2 outline-offset-2 outline-foreground/75" : ""
            }`}
            key={colorName}
            onClick={() => onSelect(colorName)}
            title={colorLabels[colorName]}
            type="button"
          >
            {selected ? <CheckIcon className="size-3 text-white" /> : null}
          </button>
        );
      })}
    </div>
  );
}

function SavedViewDisplayAndFlags({
  form,
  svDisplayMode,
}: {
  readonly form: UseFormReturn<SavedViewFormValues>;
  readonly svDisplayMode: SavedViewDisplayMode;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const displayModeOptions = useMemo<readonly OptionDescriptor<SavedViewDisplayMode>[]>(
    () => [
      { value: "grid", label: t("library.savedViewGridOption") },
      { value: "table", label: t("library.savedViewTableOption") },
      { value: "board", label: t("library.savedViewBoardOption") },
    ],
    [t],
  );
  const displayModeLabels = useMemo(
    () =>
      Object.fromEntries(displayModeOptions.map((opt) => [opt.value, opt.label])) as Readonly<
        Record<SavedViewDisplayMode, string>
      >,
    [displayModeOptions],
  );

  return (
    <>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormField
          control={form.control}
          name="displayMode"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("library.viewModeLabel")}</FormLabel>
              <Select<SavedViewDisplayMode> onValueChange={(v) => { if (v) field.onChange(v); }} value={field.value}>
                <FormControl>
                  <SelectTrigger>
                    <SelectValue>{displayModeLabels[svDisplayMode]}</SelectValue>
                  </SelectTrigger>
                </FormControl>
                <SelectPopup>
                  {displayModeOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <FormMessage />
            </FormItem>
          )}
        />
        {svDisplayMode === "board" && (
          <FormField
            control={form.control}
            name="groupByField"
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t("board.groupByFieldLabel")}</FormLabel>
                <FormControl>
                  <Input placeholder={t("schema.fieldKeyPlaceholder")} {...field} />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
        )}
      </div>
      <div className="flex flex-col gap-2">
        <FormField
          control={form.control}
          name="pinnedOnly"
          render={({ field }) => (
            <label className="flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 text-sm">
              <span>{t("nav.savedViewPinnedOnly")}</span>
              <Switch checked={field.value} onCheckedChange={field.onChange} />
            </label>
          )}
        />
        <FormField
          control={form.control}
          name="unreadOnly"
          render={({ field }) => (
            <label className="flex cursor-pointer items-center justify-between rounded-lg border px-3 py-2 text-sm">
              <span>{t("nav.savedViewUnreadOnly")}</span>
              <Switch checked={field.value} onCheckedChange={field.onChange} />
            </label>
          )}
        />
      </div>
    </>
  );
}

function SavedViewFormFields({
  form,
  svColor,
  svDisplayMode,
  spaceFilterOptions,
}: {
  readonly form: UseFormReturn<SavedViewFormValues>;
  readonly svColor: SpaceColorName;
  readonly svDisplayMode: SavedViewDisplayMode;
  readonly spaceFilterOptions: readonly { readonly value: SpaceId; readonly label: string }[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const kindOptions = useMemo(() => getDocumentKindOptions(t, "short"), [t]);
  return (
    <DialogPanel className="flex flex-col gap-4">
      <FormField
        control={form.control}
        name="name"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t("nav.savedViewNameLabel")}</FormLabel>
            <FormControl>
              <Input autoFocus placeholder={t("nav.savedViewNamePlaceholder")} {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <SavedViewColorSwatches onSelect={(color) => form.setValue("color", color)} selectedColor={svColor} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <FormField
          control={form.control}
          name="spaceId"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("nav.savedViewSpaceLabel")}</FormLabel>
              <FormControl>
                <FilterSelect<SpaceId>
                  allLabel={t("nav.savedViewAllSpaces")}
                  onValueChange={(next) => field.onChange(next)}
                  options={spaceFilterOptions}
                  value={field.value ? asSpaceId(field.value) : null}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="kind"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("nav.savedViewKindLabel")}</FormLabel>
              <FormControl>
                <FilterSelect<DocumentKind>
                  allLabel={t("nav.savedViewAllKinds")}
                  onValueChange={(next) => field.onChange(next)}
                  options={kindOptions}
                  value={field.value}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </div>
      <FormField
        control={form.control}
        name="tag"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t("nav.savedViewTagLabel")}</FormLabel>
            <FormControl>
              <Input placeholder={t("nav.savedViewTagPlaceholder")} {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <SavedViewDisplayAndFlags form={form} svDisplayMode={svDisplayMode} />
    </DialogPanel>
  );
}

export function SavedViewCreateDialog({
  open,
  onOpenChange,
  spaces,
  existingCount,
}: SavedViewCreateDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, t("validation.required")),
        spaceId: z.string().nullable(),
        kind: z.enum(DOCUMENT_KINDS).nullable(),
        tag: z.string(),
        pinnedOnly: z.boolean(),
        unreadOnly: z.boolean(),
        displayMode: z.enum(SAVED_VIEW_DISPLAY_MODES),
        groupByField: z.string(),
        color: z.enum(SPACE_COLOR_NAMES),
      }),
    [t],
  );
  const form = useForm<SavedViewFormValues>({
    resolver: zodResolver(schema),
    defaultValues: DEFAULT_SAVED_VIEW_VALUES,
  });
  useEffect(() => {
    if (open) form.reset(DEFAULT_SAVED_VIEW_VALUES);
  }, [open, form]);

  const svColor = useWatch({ control: form.control, name: "color" });
  const svDisplayMode = useWatch({ control: form.control, name: "displayMode" });
  const spaceFilterOptions = useMemo(
    () => spaces.filter((s) => s.archivedAt === null).map((s) => ({ value: s.id, label: s.name })),
    [spaces],
  );

  const createSavedViewMutation = useInkadeMutation(
    {
      mutationFn: (client, values: SavedViewFormValues) => {
        const cleanTag = stripTagPrefix(values.tag);
        const cleanGroupBy = values.groupByField.trim();
        return client.savedViews.create({
          name: values.name.trim(),
          icon: "Bookmark",
          color: values.color,
          displayMode: values.displayMode,
          groupByField: values.displayMode === "board" && cleanGroupBy ? cleanGroupBy : null,
          filter: {
            ...(values.spaceId ? { spaceId: asSpaceId(values.spaceId) } : {}),
            ...(values.kind ? { kind: values.kind } : {}),
            ...(cleanTag ? { tag: cleanTag } : {}),
            ...(values.pinnedOnly ? { pinnedOnly: true } : {}),
            ...(values.unreadOnly ? { unreadOnly: true } : {}),
            viewMode: values.displayMode,
          },
          sortOrder: existingCount * 10,
        });
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.savedViewChanged(queryClient),
    },
    {
      onSuccess: (created) => {
        inkadeNotifier.success(t("nav.savedViewCreated"), created.name);
        onOpenChange(false);
      },
      onError: (err) => inkadeNotifier.error(t("nav.savedViewCreateFailed"), err),
    },
  );

  const handleSubmit = form.handleSubmit((values) => {
    if (!createSavedViewMutation.isPending) createSavedViewMutation.mutate(values);
  });

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookmarkIcon className="size-4 text-primary" />
            <span>{t("nav.newSavedView")}</span>
          </DialogTitle>
          <DialogDescription>{t("nav.savedViewDialogDesc")}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={(e) => void handleSubmit(e)}>
          <Form {...form}>
            <SavedViewFormFields
              form={form}
              spaceFilterOptions={spaceFilterOptions}
              svColor={svColor}
              svDisplayMode={svDisplayMode}
            />
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)} type="button" variant="outline">
                {t("common.cancel")}
              </Button>
              <Button loading={createSavedViewMutation.isPending} type="submit">
                {t("common.save")}
              </Button>
            </DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
