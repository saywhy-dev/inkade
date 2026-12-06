import { zodResolver } from "@hookform/resolvers/zod";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
} from "@inkade/ui";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import { useMutation } from "@tanstack/react-query";
import type React from "react";
import { useMemo } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { getInkadeClient, setStoredBearerToken } from "../../lib/api.ts";
import { AuthEntrySplitLayout } from "./AuthEntrySplitLayout.tsx";

export interface FirstRunSetupViewProps {
  readonly onComplete: () => void;
}

export function FirstRunSetupView({ onComplete }: FirstRunSetupViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const schema = useMemo(
    () =>
      z.object({
        name: z.string().trim().min(1, t("validation.required")),
        email: z.string().trim().email(t("validation.emailInvalid")),
        password: z.string().min(8, t("validation.passwordMinLength", { min: 8 })),
      }),
    [t],
  );

  type SetupFormValues = z.infer<typeof schema>;

  const form = useForm<SetupFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      email: "",
      password: "",
    },
  });

  const setupMutation = useMutation({
    mutationFn: async (values: SetupFormValues) =>
      getInkadeClient().bootstrap.setupOwner({
        name: values.name.trim(),
        email: values.email.trim(),
        password: values.password,
      }),
    onSuccess: () => {
      setStoredBearerToken(null);
      onComplete();
    },
  });

  const handleSubmit = form.handleSubmit((values) => {
    setupMutation.mutate(values);
  });

  return (
    <AuthEntrySplitLayout
      card={
        <Card className="w-full max-w-md">
          <CardHeader>
            <div className="mb-1 flex items-center gap-2">
              <Badge size="sm" variant="secondary">
                <SparklesIcon className="size-3" />
                {t("auth.firstRunBadge")}
              </Badge>
            </div>
            <CardTitle>{t("auth.setupTitle")}</CardTitle>
            <CardDescription>{t("auth.setupDescription")}</CardDescription>
          </CardHeader>
          <CardPanel>
            <Form {...form}>
              <form className="flex flex-col gap-4" noValidate onSubmit={(e) => void handleSubmit(e)}>
                <FormField
                  control={form.control}
                  name="name"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("auth.name")}</FormLabel>
                      <FormControl>
                        <Input autoFocus placeholder={t("auth.namePlaceholder")} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("auth.email")}</FormLabel>
                      <FormControl>
                        <Input placeholder="you@example.com" type="email" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("auth.passwordMin8")}</FormLabel>
                      <FormControl>
                        <Input placeholder="••••••••" type="password" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {setupMutation.error && (
                  <p className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-text">
                    {setupMutation.error instanceof Error
                      ? setupMutation.error.message
                      : t("auth.setupFailed")}
                  </p>
                )}

                <Button loading={setupMutation.isPending} type="submit">
                  {t("auth.createWorkspaceAndEnter")}
                </Button>
              </form>
            </Form>
          </CardPanel>
        </Card>
      }
      statusLabel={t("auth.setupStatusChip")}
    />
  );
}
