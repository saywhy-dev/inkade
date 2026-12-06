import { zodResolver } from "@hookform/resolvers/zod";
import {
  asSpaceId,
  PROJECT_SCOPE_RULE_MATCH_TYPES,
  type ProjectScopeRule,
  type ProjectScopeRuleMatchType,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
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
  OptionalSelect,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo } from "react";
import { useForm, useWatch } from "react-hook-form";
import {
  createScopeRuleSchema,
  type RuleFormSubmitPayload,
  type ScopeRuleFormValues,
  toRuleSubmitPayload,
  toScopeRuleFormValues,
} from "./rule-form-schema.ts";
import { SpacePermissionChecklist } from "./SpacePermissionChecklist.tsx";

export type { RuleFormSubmitPayload } from "./rule-form-schema.ts";

export interface ScopeRuleFormDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingRule: ProjectScopeRule | null;
  readonly activeSpaces: readonly Space[];
  readonly pending: boolean;
  readonly onSubmit: (payload: RuleFormSubmitPayload) => void;
}

export function ScopeRuleFormDialog({
  open,
  onOpenChange,
  editingRule,
  activeSpaces,
  pending,
  onSubmit,
}: ScopeRuleFormDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const matchTypeLabels: Readonly<Record<ProjectScopeRuleMatchType, string>> = {
    repo_name: t("settings.matchTypeRepoName"),
    git_remote: t("settings.matchTypeGitRemote"),
    path_glob: t("settings.matchTypePathGlob"),
  };

  const ruleSchema = useMemo(() => createScopeRuleSchema(t), [t]);
  const form = useForm<ScopeRuleFormValues>({
    resolver: zodResolver(ruleSchema),
    defaultValues: toScopeRuleFormValues(null),
  });

  useEffect(() => {
    if (open) form.reset(toScopeRuleFormValues(editingRule));
  }, [editingRule, form, open]);

  const watchedMatchType = useWatch({ control: form.control, name: "matchType" });
  const spaceOptions = useMemo(
    () => activeSpaces.map((s) => ({ value: s.id, label: s.name })),
    [activeSpaces],
  );
  const handleSubmit = form.handleSubmit((values) => onSubmit(toRuleSubmitPayload(values)));

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {editingRule ? t("settings.editRuleTitle") : t("settings.createRuleTitle")}
          </DialogTitle>
          <DialogDescription>{t("settings.ruleDialogDesc")}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={(e) => void handleSubmit(e)}>
          <Form {...form}>
            <DialogPanel className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <FormField
                  control={form.control}
                  name="matchType"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("settings.matchTypeLabel")}</FormLabel>
                      <Select onValueChange={(val) => field.onChange(val ?? "repo_name")} value={field.value}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue>{matchTypeLabels[watchedMatchType]}</SelectValue>
                          </SelectTrigger>
                        </FormControl>
                        <SelectPopup>
                          {PROJECT_SCOPE_RULE_MATCH_TYPES.map((mt) => (
                            <SelectItem key={mt} value={mt}>{matchTypeLabels[mt]}</SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="pattern"
                  render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>{t("settings.patternLabel")}</FormLabel>
                      <FormControl>
                        <Input placeholder={t("settings.patternPlaceholder")} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="writableIds"
                  render={({ field }) => (
                    <SpacePermissionChecklist
                      label={t("settings.writableSpaces")}
                      onChange={field.onChange}
                      selectedIds={field.value}
                      spaces={activeSpaces}
                    />
                  )}
                />

                <FormField
                  control={form.control}
                  name="readonlyIds"
                  render={({ field }) => (
                    <SpacePermissionChecklist
                      label={t("settings.readonlySpaces")}
                      onChange={field.onChange}
                      selectedIds={field.value}
                      spaces={activeSpaces}
                    />
                  )}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <FormField
                  control={form.control}
                  name="defaultInboxId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("settings.defaultInboxSpace")}</FormLabel>
                      <OptionalSelect<SpaceId>
                        emptyLabel={t("common.unspecified")}
                        onValueChange={(val) => field.onChange(val)}
                        options={spaceOptions}
                        value={field.value ? asSpaceId(field.value) : null}
                      />
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="defaultResearchId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("settings.defaultResearchSpace")}</FormLabel>
                      <OptionalSelect<SpaceId>
                        emptyLabel={t("common.unspecified")}
                        onValueChange={(val) => field.onChange(val)}
                        options={spaceOptions}
                        value={field.value ? asSpaceId(field.value) : null}
                      />
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="priority"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("settings.priorityLabel")}</FormLabel>
                      <FormControl>
                        <Input type="number" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="instructions"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("settings.extraInstructionsLabel")}</FormLabel>
                    <FormControl>
                      <Textarea className="min-h-20" placeholder={t("settings.extraInstructionsPlaceholder")} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </DialogPanel>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)} type="button" variant="outline">
                {t("common.cancel")}
              </Button>
              <Button loading={pending} type="submit">
                {t("settings.saveRule")}
              </Button>
            </DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
