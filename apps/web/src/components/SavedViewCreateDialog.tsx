import {
  asSpaceId,
  DOCUMENT_KINDS,
  SAVED_VIEW_DISPLAY_MODES,
  stripTagPrefix,
  type DocumentKind,
  type SavedViewDisplayMode,
  type Space,
  PROPERTY_OPTION_COLORS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeMutation } from "@inkade/client-runtime";
import { useLocalFirstSavedViewMutations } from "../features/shared/local-first-saved-view.ts";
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
  TagChipsInput,
} from "@inkade/ui";
import { zodResolver } from "@hookform/resolvers/zod";
import { BookmarkIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { z } from "zod";
import { reconcileSavedViewScalarRules } from "../features/library/hooks/saved-view-filter-reconcile.ts";
import { DraftDiscardCallout, useDraftCloseGuard } from "./quick-capture/quick-capture-surface.tsx";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { isImeReactKeyEvent } from "../lib/shortcuts.ts";
import { SpacePicker } from "../features/shell/pickers/SpacePicker.tsx";
import type { SavedViewDialogDraft } from "../features/shell/workspace-shell-types.ts";
import {
  getDocumentKindOptions,
  getSpaceColorLabels,
  type OptionDescriptor,
} from "./shell/domain-labels.ts";

export interface SavedViewCreateDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaces?: readonly Space[] | undefined;
  readonly existingCount?: number | undefined;
  readonly initialDraft?: SavedViewDialogDraft | null | undefined;
  readonly onSubmitName?: ((name: string) => void | Promise<void>) | undefined;
  readonly pendingOverride?: boolean | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
  readonly namePlaceholder?: string | undefined;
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
  unreadOnly: false, displayMode: SAVED_VIEW_DISPLAY_MODES.byKey.Grid, groupByField: "", color: PROPERTY_OPTION_COLORS.byKey.Indigo,
};

function mergeSavedViewDraftValues(
  initialDraft: SavedViewDialogDraft | null | undefined,
): SavedViewFormValues {
  if (!initialDraft) return DEFAULT_SAVED_VIEW_VALUES;
  return {
    name: "",
    spaceId: initialDraft.spaceId ?? null,
    kind: initialDraft.kind ?? null,
    tag: initialDraft.tag ?? "",
    pinnedOnly: initialDraft.pinnedOnly ?? false,
    unreadOnly: initialDraft.unreadOnly ?? false,
    displayMode: initialDraft.displayMode ?? "grid",
    groupByField: initialDraft.groupByField ?? "",
    color: PROPERTY_OPTION_COLORS.byKey.Indigo,
  };
}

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
      { value: SAVED_VIEW_DISPLAY_MODES.byKey.Grid, label: t("library.savedViewGridOption") },
      { value: SAVED_VIEW_DISPLAY_MODES.byKey.Table, label: t("library.savedViewTableOption") },
      { value: SAVED_VIEW_DISPLAY_MODES.byKey.Board, label: t("library.savedViewBoardOption") },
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
        {svDisplayMode === SAVED_VIEW_DISPLAY_MODES.byKey.Board && (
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
  spaces,
  showAdvancedToggle,
  advancedOpen,
  onToggleAdvanced,
  namePlaceholder,
}: {
  readonly form: UseFormReturn<SavedViewFormValues>;
  readonly svColor: SpaceColorName;
  readonly svDisplayMode: SavedViewDisplayMode;
  readonly spaces: readonly Space[];
  readonly showAdvancedToggle: boolean;
  readonly advancedOpen: boolean;
  readonly onToggleAdvanced: () => void;
  readonly namePlaceholder?: string | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const kindOptions = useMemo(() => getDocumentKindOptions(t, "short"), [t]);
  return (
    <DialogPanel className="flex flex-col gap-3">
      <FormField
        control={form.control}
        name="name"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t("nav.savedViewNameLabel")}</FormLabel>
            <FormControl>
              <Input
                autoFocus
                placeholder={namePlaceholder ?? t("nav.savedViewNamePlaceholder")}
                {...field}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      {showAdvancedToggle ? (
        <div className="flex flex-col gap-3">
          <Button
            aria-expanded={advancedOpen}
            className="w-fit px-1.5 text-xs text-muted-foreground hover:text-foreground"
            data-testid="saved-view-advanced-toggle"
            onClick={onToggleAdvanced}
            size="xs"
            type="button"
            variant="ghost"
          >
            {advancedOpen ? (
              <ChevronDownIcon className="size-3.5" />
            ) : (
              <ChevronRightIcon className="size-3.5" />
            )}
            <span>{t("nav.savedViewAdvancedToggle")}</span>
          </Button>
          {advancedOpen ? (
            <div className="flex flex-col gap-3 rounded-lg border border-border/60 bg-muted/20 p-3">
              <SavedViewColorSwatches
                onSelect={(color) => form.setValue("color", color, { shouldDirty: true })}
                selectedColor={svColor}
              />
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="spaceId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("nav.savedViewSpaceLabel")}</FormLabel>
                      <FormControl>
                        <SpacePicker
                          allowClear
                          className="w-full"
                          clearLabel={t("nav.savedViewAllSpaces")}
                          onChange={(next) => field.onChange(next)}
                          size="sm"
                          spaces={spaces}
                          testId="saved-view-space-picker"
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
                      <TagChipsInput
                        onChange={(nextTags) => {
                          const currentTag = field.value;
                          field.onChange(
                            nextTags.find((tag) => tag !== currentTag) ?? nextTags[0] ?? "",
                          );
                        }}
                        placeholder={t("nav.savedViewTagPlaceholder")}
                        tags={field.value ? [field.value] : []}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <SavedViewDisplayAndFlags form={form} svDisplayMode={svDisplayMode} />
            </div>
          ) : null}
        </div>
      ) : null}
    </DialogPanel>
  );
}

export function SavedViewCreateDialog({
  open,
  onOpenChange,
  spaces = [],
  existingCount = 0,
  initialDraft,
  onSubmitName,
  pendingOverride,
  title,
  description,
  namePlaceholder,
}: SavedViewCreateDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const isNameOnlyMode = Boolean(onSubmitName);
  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, t("validation.required")),
        spaceId: z.string().nullable(),
        kind: z.enum(DOCUMENT_KINDS.values).nullable(),
        tag: z.string(),
        pinnedOnly: z.boolean(),
        unreadOnly: z.boolean(),
        displayMode: z.enum(SAVED_VIEW_DISPLAY_MODES.values),
        groupByField: z.string(),
        color: z.enum(SPACE_COLOR_NAMES),
      }),
    [t],
  );
  const form = useForm<SavedViewFormValues>({
    resolver: zodResolver(schema),
    defaultValues: mergeSavedViewDraftValues(initialDraft),
  });
  const prevOpenRef = useRef(false);
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!justOpened) return;
    form.reset(mergeSavedViewDraftValues(initialDraft));
    setAdvancedOpen(false);
  }, [open, form, initialDraft]);

  const svColor = useWatch({ control: form.control, name: "color" });
  const svDisplayMode = useWatch({ control: form.control, name: "displayMode" });

  const savedViewMutations = useLocalFirstSavedViewMutations();
  const createSavedViewMutation = useInkadeMutation(
    {
      mutationFn: (_client, values: SavedViewFormValues) => {
        const cleanTag = stripTagPrefix(values.tag);
        const cleanGroupBy = values.groupByField.trim();
        const draftRules = reconcileSavedViewScalarRules({
          rules: initialDraft?.filterRules ?? [],
          initial: {
            spaceId: initialDraft?.spaceId ?? null,
            kind: initialDraft?.kind ?? null,
            tag: initialDraft?.tag ?? null,
            pinnedOnly: initialDraft?.pinnedOnly ?? false,
            unreadOnly: initialDraft?.unreadOnly ?? false,
          },
          current: {
            spaceId: values.spaceId,
            kind: values.kind,
            tag: cleanTag,
            pinnedOnly: values.pinnedOnly,
            unreadOnly: values.unreadOnly,
          },
        });
        const draftQuery = initialDraft?.searchText?.trim() ?? "";
        return savedViewMutations.create.mutateAsync({
          name: values.name.trim(),
          icon: "Bookmark",
          color: values.color,
          displayMode: values.displayMode,
          groupByField: values.displayMode === SAVED_VIEW_DISPLAY_MODES.byKey.Board && cleanGroupBy ? cleanGroupBy : null,
          ...(initialDraft?.visibleColumns !== undefined
            ? {
                visibleColumns: initialDraft.visibleColumns
                  ? [...initialDraft.visibleColumns]
                  : null,
              }
            : {}),
          ...(initialDraft?.columnWidths !== undefined
            ? { columnWidths: initialDraft.columnWidths ? { ...initialDraft.columnWidths } : null }
            : {}),
          ...(initialDraft?.sortRules !== undefined
            ? { sortRules: initialDraft.sortRules ? [...initialDraft.sortRules] : null }
            : {}),
          filter: {
            ...(values.spaceId ? { spaceId: asSpaceId(values.spaceId) } : {}),
            ...(values.kind ? { kind: values.kind } : {}),
            ...(cleanTag ? { tag: cleanTag } : {}),
            ...(values.pinnedOnly ? { pinnedOnly: true } : {}),
            ...(values.unreadOnly ? { unreadOnly: true } : {}),
            ...(draftQuery ? { query: draftQuery } : {}),
            ...(draftRules.length > 0 ? { rules: draftRules.map((rule) => ({ ...rule, values: [...rule.values] })) } : {}),
            viewMode: values.displayMode,
          },
          sortOrder: existingCount * 10,
        });
      },
    },
    {
      networkMode: "always",
      onSuccess: (created) => {
        inkadeNotifier.success(t("nav.savedViewCreated"), created.name);
        onOpenChange(false);
      },
      onError: (err) => inkadeNotifier.error(t("nav.savedViewCreateFailed"), err),
    },
  );

  const isPending = pendingOverride ?? createSavedViewMutation.isPending;
  const guard = useDraftCloseGuard(
    open && form.formState.isDirty,
    onOpenChange,
    {
      open,
      persistDraft: false,
      busy: isPending,
      onDiscard: () => {
        form.reset(mergeSavedViewDraftValues(initialDraft));
        setAdvancedOpen(false);
      },
    },
  );

  const handleSubmit = form.handleSubmit((values) => {
    if (isPending) return;
    if (onSubmitName) {
      void Promise.resolve(onSubmitName(values.name.trim()));
      return;
    }
    createSavedViewMutation.mutate(values);
  });

  return (
    <Dialog onOpenChange={guard.handleOpenChange} open={open}>
      <DialogPopup
        className="max-w-md"
        onKeyDownCapture={(event) => {
          if (event.key === "Escape") guard.markEscape();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookmarkIcon className="size-4 text-primary" />
            <span>{title ?? t("nav.newSavedView")}</span>
          </DialogTitle>
          <DialogDescription>{description ?? t("nav.savedViewDialogDesc")}</DialogDescription>
      {!isNameOnlyMode ? (
        <p className="mt-1 text-[11px] text-muted-foreground" data-testid="saved-view-scope-note">
          {t("entities.savedViewScopeNote")}
        </p>
      ) : null}
        </DialogHeader>
        <form
          noValidate
          onKeyDown={(e) => {
            if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
          }}
          onSubmit={(e) => void handleSubmit(e)}
        >
          <Form {...form}>
            <SavedViewFormFields
              advancedOpen={advancedOpen}
              form={form}
              namePlaceholder={namePlaceholder}
              onToggleAdvanced={() => setAdvancedOpen((prev) => !prev)}
              showAdvancedToggle={!isNameOnlyMode}
              spaces={spaces}
              svColor={svColor}
              svDisplayMode={svDisplayMode}
            />
            <DraftDiscardCallout
              className="mx-6"
              guard={guard}
              testId="saved-view-discard-callout"
            />
            <DialogFooter>
              <Button disabled={guard.busy} onClick={() => guard.handleOpenChange(false)} type="button" variant="outline">
                {t("common.cancel")}
              </Button>
              <Button loading={isPending} type="submit">
                {t("common.save")}
              </Button>
            </DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
