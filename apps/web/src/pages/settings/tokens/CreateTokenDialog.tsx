import { zodResolver } from "@hookform/resolvers/zod";
import {
  type ExecutionMode,
  quietModeToScopePatch,
  type Space,
  type TokenScope,
  deriveQuietGovernanceSummary,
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
  Separator,
} from "@inkade/ui";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { AutonomyDial } from "../../../features/agents/AutonomyDial.tsx";
import { ScopeTreePicker } from "../../../features/agents/ScopeTreePicker.tsx";
import { DEFAULT_TOKEN_SCOPE } from "./token-scope-utils.ts";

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
    if (open) {
      form.reset({ tokenName: "" });
      setTokenScope(DEFAULT_TOKEN_SCOPE);
    }
  }, [form, open]);

  const summary = useMemo(() => deriveQuietGovernanceSummary(tokenScope), [tokenScope]);

  const handleSubmit = form.handleSubmit((values) => {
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
                  setTokenScope((prev) => ({ ...prev, ...quietModeToScopePatch(mode) }))
                }
                summary={summary}
                value={summary.mode}
                variant="embedded"
              />
              <Separator />
              <ScopeTreePicker
                availableTags={availableTags}
                onChange={setTokenScope}
                spaces={spaces}
                value={tokenScope}
                variant="embedded"
              />
            </DialogPanel>
            <DialogFooter>
              <Button onClick={() => onOpenChange(false)} type="button" variant="outline">
                {t("common.cancel")}
              </Button>
              <Button loading={pending} type="submit">
                {t("settings.generateToken")}
              </Button>
            </DialogFooter>
          </Form>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
