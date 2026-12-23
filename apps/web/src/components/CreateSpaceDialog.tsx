import { asSpaceId, DOCUMENT_KINDS, type Space, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useLocalFirstSpaceMutations } from "@inkade/client-runtime";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  InlineCallout,
  Input,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SpaceIcon,
  SpaceIconPicker,
} from "@inkade/ui";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { z } from "zod";
import { SpacePicker } from "../features/shell/pickers/SpacePicker.tsx";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { DraftDiscardCallout, useDraftCloseGuard } from "./quick-capture/quick-capture-surface.tsx";
import {
  getDocumentKindLabels,
  getDocumentKindOptions,
  getSpaceColorLabels,
} from "./shell/domain-labels.ts";
import { isImeReactKeyEvent } from "../lib/shortcuts.ts";

export interface CreateSpaceDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaces: readonly Space[];
  readonly editingSpace?: Space | null | undefined;
  readonly defaultParentId?: SpaceId | null | undefined;
}

interface SpaceFormValues {
  name: string;
  parentId: string | null;
  defaultKind: (typeof DOCUMENT_KINDS.values)[number];
  icon: string;
  color: string;
}

function CreateSpaceFormFields({
  form,
  watchedIcon,
  watchedColor,
  watchedDefaultKind,
  watchedParentId,
  editingSpace,
  spaces,
  excludedParentIds,
}: {
  readonly form: UseFormReturn<SpaceFormValues>;
  readonly watchedIcon: string;
  readonly watchedColor: string;
  readonly watchedDefaultKind: SpaceFormValues["defaultKind"];
  readonly watchedParentId: string | null;
  readonly editingSpace: Space | null;
  readonly spaces: readonly Space[];
  readonly excludedParentIds: readonly SpaceId[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const kindOptionLabels = useMemo(() => getDocumentKindLabels(t, "detailed"), [t]);
  const kindOptions = useMemo(() => getDocumentKindOptions(t, "detailed"), [t]);
  const colorLabels = useMemo(() => getSpaceColorLabels(t), [t]);
  const isParentChanged = Boolean(editingSpace && watchedParentId !== editingSpace.parentId);

  return (
    <DialogPanel className="flex flex-col gap-4">
      <FormField
        control={form.control}
        name="name"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t("dialogs.spaceNameLabel")}</FormLabel>
            <FormControl>
              <Input autoFocus placeholder={t("dialogs.spaceNamePlaceholder")} {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <SpaceIconPicker
        color={watchedColor}
        colorLabel={t("dialogs.spaceColorLabel")}
        colorLabels={colorLabels}
        icon={watchedIcon}
        iconLabel={t("dialogs.spaceIconLabel")}
        onColorChange={(next) => form.setValue("color", next, { shouldDirty: true })}
        onIconChange={(next) => form.setValue("icon", next, { shouldDirty: true })}
      />
      <FormField
        control={form.control}
        name="parentId"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t("dialogs.parentSpaceLabel")}</FormLabel>
            <FormControl>
              <SpacePicker
                allowClear
                className="w-full"
                clearLabel={t("dialogs.noParentSpace")}
                excludeSpaceIds={excludedParentIds}
                onChange={(val) => field.onChange(val)}
                size="sm"
                spaces={spaces}
                testId="create-space-parent-picker"
                value={field.value ? asSpaceId(field.value) : null}
              />
            </FormControl>
            <FormMessage />
            {isParentChanged ? (
              <InlineCallout
                className="mt-1.5 text-xs"
                data-testid="space-change-parent-hint"
                tone="warning"
              >
                {t("entities.spaceChangeParentHint")}
              </InlineCallout>
            ) : null}
          </FormItem>
        )}
      />
      <FormField
        control={form.control}
        name="defaultKind"
        render={({ field }) => (
          <FormItem>
            <FormLabel>{t("dialogs.defaultKindLabel")}</FormLabel>
            <Select onValueChange={(val) => field.onChange(val ?? "article")} value={field.value}>
              <FormControl>
                <SelectTrigger>
                  <SelectValue>{kindOptionLabels[watchedDefaultKind]}</SelectValue>
                </SelectTrigger>
              </FormControl>
              <SelectPopup>
                {kindOptions.map((opt) => (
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
    </DialogPanel>
  );
}

export function CreateSpaceDialog({
  open,
  onOpenChange,
  spaces,
  editingSpace = null,
  defaultParentId = null,
}: CreateSpaceDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const { upsert } = useLocalFirstSpaceMutations();

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, t("validation.required")),
        parentId: z.string().nullable(),
        defaultKind: z.enum(DOCUMENT_KINDS.values),
        icon: z.string(),
        color: z.string(),
      }),
    [t],
  );

  const form = useForm<SpaceFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: "", parentId: defaultParentId, defaultKind: DOCUMENT_KINDS.byKey.Article, icon: "Folder", color: "indigo" },
  });

  const watchedIcon = useWatch({ control: form.control, name: "icon" });
  const watchedColor = useWatch({ control: form.control, name: "color" });
  const watchedDefaultKind = useWatch({ control: form.control, name: "defaultKind" });
  const watchedParentId = useWatch({ control: form.control, name: "parentId" });
  const resetSpaceForm = useCallback(() => {
    form.reset(
      editingSpace
        ? {
            name: editingSpace.name,
            parentId: editingSpace.parentId,
            defaultKind: editingSpace.defaultKind ?? "article",
            icon: editingSpace.icon ?? "Folder",
            color: editingSpace.color ?? "indigo",
          }
        : { name: "", parentId: defaultParentId, defaultKind: DOCUMENT_KINDS.byKey.Article, icon: "Folder", color: "indigo" },
    );
  }, [defaultParentId, editingSpace, form]);

  const guard = useDraftCloseGuard(open && form.formState.isDirty, onOpenChange, {
    open,
    persistDraft: false,
    busy: upsert.isPending,
    onDiscard: resetSpaceForm,
  });

  const prevOpenRef = useRef(false);
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (justOpened) resetSpaceForm();
  }, [open, resetSpaceForm]);

  const excludedParentIds = useMemo<readonly SpaceId[]>(() => {
    if (!editingSpace) return [];
    const childrenByParent = new Map<SpaceId, SpaceId[]>();
    for (const s of spaces) {
      if (!s.parentId) continue;
      const list = childrenByParent.get(s.parentId);
      if (list) list.push(s.id);
      else childrenByParent.set(s.parentId, [s.id]);
    }
    const excluded = new Set<SpaceId>([editingSpace.id]);
    const queue: SpaceId[] = [editingSpace.id];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const childId of childrenByParent.get(current) ?? []) {
        if (!excluded.has(childId)) {
          excluded.add(childId);
          queue.push(childId);
        }
      }
    }
    return [...excluded];
  }, [editingSpace, spaces]);

  const handleSubmit = form.handleSubmit(async (values) => {
    const resolvedParent = values.parentId ? asSpaceId(values.parentId) : null;
    const resolvedIcon = values.icon.trim() || null;
    const resolvedColor = values.color.trim() || null;
    try {
      const { space } = await upsert.mutateAsync({
        ...(editingSpace ? { spaceId: editingSpace.id } : {}),
        input: {
          name: values.name.trim(),
          parentId: resolvedParent,
          defaultKind: values.defaultKind,
          icon: resolvedIcon,
          color: resolvedColor,
        },
      });
      await Promise.all(inkadeInvalidations.spaceChanged(queryClient, space.id));
      inkadeNotifier.success(editingSpace ? t("dialogs.spaceUpdated") : t("dialogs.spaceCreated"), space.name);
      onOpenChange(false);
    } catch (err) {
      inkadeNotifier.error(editingSpace ? t("dialogs.spaceUpdateFailed") : t("dialogs.spaceCreateFailed"), err);
    }
  });

  return (
    <Dialog onOpenChange={guard.handleOpenChange} open={open}>
      <DialogPopup
        onKeyDownCapture={(event) => {
          if (event.key === "Escape") guard.markEscape();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2.5">
            <SpaceIcon color={watchedColor} icon={watchedIcon} size="sm" withChip />
            <span>{editingSpace ? t("dialogs.editSpaceTitle") : t("dialogs.createSpaceTitle")}</span>
          </DialogTitle>
          <DialogDescription>{t("dialogs.createSpaceDesc")}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          onKeyDown={(e) => {
            if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
          }}
          onSubmit={(e) => void handleSubmit(e)}
        >
          <Form {...form}>
            <CreateSpaceFormFields
              editingSpace={editingSpace}
              excludedParentIds={excludedParentIds}
              form={form}
              spaces={spaces}
              watchedColor={watchedColor}
              watchedDefaultKind={watchedDefaultKind}
              watchedIcon={watchedIcon}
              watchedParentId={watchedParentId}
            />
            <DraftDiscardCallout
              className="mx-6"
              guard={guard}
              testId="create-space-discard-callout"
            />
            <DialogFooter>
              <Button disabled={guard.busy} onClick={() => guard.handleOpenChange(false)} type="button" variant="outline">
                {t("common.cancel")}
              </Button>
              <Button className="active:scale-[0.985] transition-[transform,colors]" loading={upsert.isPending} type="submit">
                {editingSpace ? t("common.save") : t("common.create")}
              </Button>
            </DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
