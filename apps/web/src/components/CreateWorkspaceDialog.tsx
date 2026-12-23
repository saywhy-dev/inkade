import { zodResolver } from "@hookform/resolvers/zod";
import type { WorkspaceMembershipSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCreateWorkspaceMutation } from "@inkade/client-runtime";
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
  Input,
} from "@inkade/ui";
import { LayersIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { setActiveWorkspaceId } from "../lib/api.ts";
import { isImeReactKeyEvent } from "../lib/shortcuts.ts";
import { DraftDiscardCallout, useDraftCloseGuard } from "./quick-capture/quick-capture-surface.tsx";

export interface CreateWorkspaceDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: ((workspace: WorkspaceMembershipSummary) => void) | undefined;
}

function suggestWorkspaceSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
}

export function CreateWorkspaceDialog({
  open,
  onOpenChange,
  onCreated,
}: CreateWorkspaceDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const slugEditedRef = useRef(false);

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, t("validation.required")).max(120),
        slug: z.string().trim().max(120),
      }),
    [t],
  );
  type FormValues = z.infer<typeof schema>;

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { name: "", slug: "" },
  });
  const watchedName = useWatch({ control: form.control, name: "name" });
  const watchedSlug = useWatch({ control: form.control, name: "slug" });
  const showNonAsciiSlugHint =
    watchedName.trim().length > 0 &&
    suggestWorkspaceSlug(watchedName) === "" &&
    watchedSlug.trim().length === 0;

  useEffect(() => {
    if (open) {
      slugEditedRef.current = false;
      form.reset({ name: "", slug: "" });
    }
  }, [form, open]);

  const createMutation = useCreateWorkspaceMutation({
    onSuccess: (res) => {
      setActiveWorkspaceId(res.workspace.workspaceId);
      inkadeNotifier.success(t("dialogs.workspaceCreatedToast"), res.workspace.name);
      onCreated?.(res.workspace);
      onOpenChange(false);
    },
    onError: (err) => {
      inkadeNotifier.error(t("dialogs.workspaceCreateFailed"), err);
    },
  });

  const guard = useDraftCloseGuard(
    open && form.formState.isDirty,
    onOpenChange,
    {
      open,
      persistDraft: false,
      busy: createMutation.isPending,
      onDiscard: () => {
        slugEditedRef.current = false;
        form.reset({ name: "", slug: "" });
      },
    },
  );

  const handleSubmit = form.handleSubmit((values) => {
    const cleanSlug = values.slug.trim();
    createMutation.mutate({
      name: values.name.trim(),
      ...(cleanSlug ? { slug: cleanSlug } : {}),
    });
  });

  return (
    <Dialog onOpenChange={guard.handleOpenChange} open={open}>
      <DialogPopup
        onKeyDownCapture={(event) => {
          if (event.key === "Escape") guard.markEscape();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <LayersIcon className="size-4 text-primary" />
            <span>{t("dialogs.createWorkspaceTitle")}</span>
          </DialogTitle>
          <DialogDescription>{t("dialogs.createWorkspaceDesc")}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          onKeyDown={(e) => {
            if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
          }}
          onSubmit={(e) => void handleSubmit(e)}
        >
          <Form {...form}>
            <DialogPanel className="flex flex-col gap-4">
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("dialogs.workspaceNameLabel")}</FormLabel>
                    <FormControl>
                      <Input
                        autoFocus
                        placeholder={t("dialogs.workspaceNamePlaceholder")}
                        {...field}
                        onChange={(event) => {
                          field.onChange(event);
                          if (!slugEditedRef.current) {
                            form.setValue("slug", suggestWorkspaceSlug(event.target.value), {
                              shouldValidate: false,
                            });
                          }
                        }}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="slug"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("dialogs.workspaceSlugLabel")}</FormLabel>
                    <FormControl>
                      <Input
                        placeholder={t("dialogs.workspaceSlugPlaceholder")}
                        {...field}
                        onChange={(event) => {
                          slugEditedRef.current = event.target.value.trim().length > 0;
                          field.onChange(event);
                        }}
                      />
                    </FormControl>
                    {showNonAsciiSlugHint ? (
                      <p
                        className="text-xs text-muted-foreground"
                        data-testid="workspace-slug-non-ascii-hint"
                      >
                        {t("dialogs.workspaceSlugNonAsciiHint")}
                      </p>
                    ) : null}
                    <FormMessage />
                  </FormItem>
                )}
              />
            </DialogPanel>

            <DraftDiscardCallout
              className="mx-6"
              guard={guard}
              testId="create-workspace-discard-callout"
            />

            <DialogFooter>
              <Button disabled={guard.busy} onClick={() => guard.handleOpenChange(false)} type="button" variant="outline">
                {t("common.cancel")}
              </Button>
              <Button loading={createMutation.isPending} type="submit">
                {t("common.create")}
              </Button>
            </DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
