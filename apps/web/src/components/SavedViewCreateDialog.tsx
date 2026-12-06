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
import { inkadeQueryKeys } from "@inkade/sdk";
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
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { BookmarkIcon } from "@solar-icons/react/linear/bookmark";
import { CheckIcon } from "@solar-icons/react/linear/check";
import type React from "react";
import { useEffect, useMemo } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { getInkadeClient } from "../lib/api.ts";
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

export function SavedViewCreateDialog({
  open,
  onOpenChange,
  spaces,
  existingCount,
}: SavedViewCreateDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();

  const colorLabels = useMemo(() => getSpaceColorLabels(t), [t]);
  const kindOptions = useMemo(() => getDocumentKindOptions(t, "short"), [t]);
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
  type FormValues = z.infer<typeof schema>;

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      spaceId: null,
      kind: null,
      tag: "",
      pinnedOnly: false,
      unreadOnly: false,
      displayMode: "grid",
      groupByField: "",
      color: "indigo",
    },
  });

  useEffect(() => {
    if (open) {
      form.reset({
        name: "",
        spaceId: null,
        kind: null,
        tag: "",
        pinnedOnly: false,
        unreadOnly: false,
        displayMode: "grid",
        groupByField: "",
        color: "indigo",
      });
    }
  }, [open, form]);

  const svColor = useWatch({ control: form.control, name: "color" });
  const svDisplayMode = useWatch({ control: form.control, name: "displayMode" });

  const spaceFilterOptions = useMemo(
    () => spaces.filter((s) => s.archivedAt === null).map((s) => ({ value: s.id, label: s.name })),
    [spaces],
  );

  const createSavedViewMutation = useMutation({
    mutationFn: async (values: FormValues) => {
      const cleanTag = stripTagPrefix(values.tag);
      const cleanGroupBy = values.groupByField.trim();
      return getInkadeClient().savedViews.create({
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
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.savedViews() });
      inkadeNotifier.success(t("nav.savedViewCreated"), created.name);
      onOpenChange(false);
    },
    onError: (err) => inkadeNotifier.error(t("nav.savedViewCreateFailed"), err),
  });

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

              <div className="flex flex-wrap items-center gap-1.5">
                {SPACE_COLOR_NAMES.map((colorName: SpaceColorName) => {
                  const swatch = SPACE_COLOR_PALETTE[colorName];
                  const selected = svColor === colorName;
                  return (
                    <button
                      aria-label={colorLabels[colorName]}
                      aria-pressed={selected}
                      className={`inline-flex size-6 cursor-pointer items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${swatch.dotBg} ${
                        selected ? "outline-2 outline-offset-2 outline-foreground/75" : ""
                      }`}
                      key={colorName}
                      onClick={() => form.setValue("color", colorName)}
                      title={colorLabels[colorName]}
                      type="button"
                    >
                      {selected ? <CheckIcon className="size-3 text-white" /> : null}
                    </button>
                  );
                })}
              </div>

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

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="displayMode"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("library.viewModeLabel")}</FormLabel>
                      <Select<SavedViewDisplayMode>
                        onValueChange={(v) => {
                          if (v) field.onChange(v);
                        }}
                        value={field.value}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue>{displayModeLabels[svDisplayMode]}</SelectValue>
                          </SelectTrigger>
                        </FormControl>
                        <SelectPopup>
                          {displayModeOptions.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {opt.label}
                            </SelectItem>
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
            </DialogPanel>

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
