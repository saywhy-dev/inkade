import { zodResolver } from "@hookform/resolvers/zod";
import {
  type ExecutionMode,
  quietModeToScopePatch,
  type Space,
  TOKEN_PERMISSIONS,
  type TokenScope,
  deriveQuietGovernanceSummary,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Checkbox,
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
  Separator,
} from "@inkade/ui";
import { ShieldWarningIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { AutonomyDial } from "../../../features/agents/AutonomyDial.tsx";
import { ScopeTreePicker } from "../../../features/agents/ScopeTreePicker.tsx";
import { DEFAULT_TOKEN_SCOPE, getScopeConfirmationTransition } from "./token-scope-utils.ts";

export interface CreateTokenDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly spaces: readonly Space[];
  readonly availableTags: readonly string[];
  readonly pending: boolean;
  readonly onCreate: (payload: { readonly name: string; readonly scope: TokenScope }) => void;
}

export function CreateTokenDialog({
  open,
  onOpenChange,
  spaces,
  availableTags,
  pending,
  onCreate,
}: CreateTokenDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [tokenScope, setTokenScope] = useState<TokenScope>(DEFAULT_TOKEN_SCOPE);
  const [allWorkspaceConfirmed, setAllWorkspaceConfirmed] = useState(false);
  const wasOpenRef = useRef(false);

  const schema = useMemo(
    () =>
      z.object({
        tokenName: z.string().trim().min(1, t("validation.required")),
      }),
    [t],
  );
  type FormValues = z.infer<typeof schema>;

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { tokenName: "" },
  });

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      form.reset({ tokenName: "" });
      setTokenScope(DEFAULT_TOKEN_SCOPE);
      setAllWorkspaceConfirmed(false);
    }
    wasOpenRef.current = open;
  }, [form, open]);

  const summary = useMemo(() => deriveQuietGovernanceSummary(tokenScope), [tokenScope]);
  const isSpaceSelectionEmpty =
    Array.isArray(tokenScope.spaceIds) && tokenScope.spaceIds.length === 0;
  const requiresAllWorkspaceConfirm =
    tokenScope.spaceIds === "*" && tokenScope.permission !== TOKEN_PERMISSIONS.byKey.Read;
  const submitBlocked =
    isSpaceSelectionEmpty || (requiresAllWorkspaceConfirm && !allWorkspaceConfirmed);

  const applyScopeUpdate = (next: TokenScope): void => {
    const transition = getScopeConfirmationTransition(next, false);
    if (!transition.requiresConfirmation) {
      setAllWorkspaceConfirmed(false);
    }
    setTokenScope(next);
  };

  const handleSubmit = form.handleSubmit((values) => {
    if (submitBlocked) return;
    onCreate({ name: values.tokenName.trim(), scope: tokenScope });
  });

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("settings.createTokenDialogTitle")}</DialogTitle>
          <DialogDescription>{t("settings.createTokenDialogDesc")}</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={(e) => void handleSubmit(e)}>
          <Form {...form}>
            <DialogPanel className="flex flex-col gap-4">
              <FormField
                control={form.control}
                name="tokenName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("settings.tokenNameLabel")}</FormLabel>
                    <FormControl>
                      <Input autoFocus placeholder={t("settings.tokenNamePlaceholder")} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <AutonomyDial
                onChange={(mode: ExecutionMode) =>
                  applyScopeUpdate({ ...tokenScope, ...quietModeToScopePatch(mode) })
                }
                summary={summary}
                value={summary.mode}
                variant="embedded"
              />
              <Separator />
              <ScopeTreePicker
                availableTags={availableTags}
                onChange={applyScopeUpdate}
                spaces={spaces}
                value={tokenScope}
                variant="embedded"
              />
              {isSpaceSelectionEmpty ? (
                <InlineCallout
                  icon={<ShieldWarningIcon />}
                  testId="create-token-empty-space-warning"
                  tone="warning"
                >
                  {t("settings.emptySpaceBlockedWarning")}
                </InlineCallout>
              ) : null}
              {requiresAllWorkspaceConfirm ? (
                <div className="flex flex-col gap-2 rounded-lg border border-warning-border bg-warning-subtle/60 p-3">
                  <p className="text-xs text-warning-text">{t("settings.allWorkspaceWriteWarning")}</p>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                    <Checkbox
                      checked={allWorkspaceConfirmed}
                      data-testid="create-token-all-workspace-confirm"
                      onCheckedChange={(checked) => setAllWorkspaceConfirmed(Boolean(checked))}
                    />
                    <span>{t("settings.allWorkspaceConfirmCheckbox")}</span>
                  </label>
                </div>
              ) : null}
              <p className="text-[11px] text-muted-foreground">{t("settings.tokenSaveRetainedHint")}</p>
            </DialogPanel>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)} type="button" variant="outline">
                {t("common.cancel")}
              </Button>
              <Button disabled={submitBlocked} loading={pending} type="submit">
                {t("settings.generateToken")}
              </Button>
            </DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
