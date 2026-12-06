import { zodResolver } from "@hookform/resolvers/zod";
import { useInkadeTranslation } from "@inkade/i18n";
import {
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
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
} from "@inkade/ui";
import { KeyMinimalisticIcon } from "@solar-icons/react/linear/key-minimalistic";
import { Login2Icon } from "@solar-icons/react/linear/login-2";
import { UserPlusIcon } from "@solar-icons/react/linear/user-plus";
import { useMutation } from "@tanstack/react-query";
import type React from "react";
import { useMemo } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import {
  getInkadeClient,
  getStoredBearerToken,
  setStoredBearerToken,
  signInWithEmail,
  signUpWithEmail,
} from "../../lib/api.ts";
import { AuthEntrySplitLayout } from "./AuthEntrySplitLayout.tsx";

type SignInTab = "signin" | "signup" | "token";

function createSignInSchema(t: ReturnType<typeof useInkadeTranslation>["t"]) {
  return z
    .object({
      tab: z.enum(["signin", "signup", "token"]),
      name: z.string(),
      email: z.string(),
      password: z.string(),
      token: z.string(),
    })
    .superRefine((vals, ctx) => {
      if (vals.tab === "signin") {
        if (!z.string().trim().email().safeParse(vals.email).success) {
          ctx.addIssue({ code: "custom", path: ["email"], message: t("validation.emailInvalid") });
        }
        if (!vals.password) {
          ctx.addIssue({ code: "custom", path: ["password"], message: t("validation.required") });
        }
        return;
      }
      if (vals.tab === "signup") {
        if (!vals.name.trim()) {
          ctx.addIssue({ code: "custom", path: ["name"], message: t("validation.required") });
        }
        if (!z.string().trim().email().safeParse(vals.email).success) {
          ctx.addIssue({ code: "custom", path: ["email"], message: t("validation.emailInvalid") });
        }
        if (vals.password.length < 8) {
          ctx.addIssue({
            code: "custom",
            path: ["password"],
            message: t("validation.passwordMinLength", { min: 8 }),
          });
        }
        return;
      }
      if (!vals.token.trim()) {
        ctx.addIssue({ code: "custom", path: ["token"], message: t("auth.enterApiToken") });
      }
    });
}

function isSignInTab(value: unknown, allowSignup: boolean): value is SignInTab {
  return value === "signin" || value === "token" || (value === "signup" && allowSignup);
}

export interface SignInViewProps {
  readonly onAuthenticated: () => void;
  readonly compact?: boolean | undefined;
  readonly initialError?: string | null | undefined;
  readonly allowSignup?: boolean | undefined;
}

export function SignInView({
  onAuthenticated,
  compact = false,
  initialError = null,
  allowSignup = true,
}: SignInViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const schema = useMemo(() => createSignInSchema(t), [t]);
  type SignInFormValues = z.infer<typeof schema>;

  const form = useForm<SignInFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      tab: "signin",
      name: "",
      email: "",
      password: "",
      token: getStoredBearerToken() ?? "",
    },
  });

  const tab = useWatch({ control: form.control, name: "tab" });

  const authMutation = useMutation({
    mutationFn: async (values: SignInFormValues) => {
      if (values.tab === "signin") {
        await signInWithEmail(values.email.trim(), values.password);
        return;
      }
      if (values.tab === "signup") {
        await signUpWithEmail(values.name.trim(), values.email.trim(), values.password);
        return;
      }
      const clean = values.token.trim();
      if (!clean) throw new Error(t("auth.enterApiToken"));
      setStoredBearerToken(clean);
      await getInkadeClient().auth.whoami();
    },
    onSuccess: () => {
      onAuthenticated();
    },
    onError: (_err, variables) => {
      if (variables.tab === "token") {
        setStoredBearerToken(null);
      }
    },
  });

  const handleSubmit = form.handleSubmit((values) => {
    authMutation.mutate(values);
  });

  const submitLabels: Readonly<Record<SignInTab, string>> = {
    signin: t("auth.signIn"),
    signup: t("auth.createAccountAndSignIn"),
    token: t("auth.enterWithToken"),
  };

  return (
    <AuthEntrySplitLayout
      card={
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>{t("auth.signInTitle")}</CardTitle>
            <CardDescription>{t("auth.signInDescription")}</CardDescription>
          </CardHeader>
          <CardPanel>
            <Tabs
              className="gap-4"
              onValueChange={(next) => {
                if (!isSignInTab(next, allowSignup)) return;
                form.setValue("tab", next);
                form.clearErrors();
              }}
              value={tab}
            >
              <TabsList className="w-full">
                <TabsTab value="signin">
                  <Login2Icon />
                  {t("auth.tabSignIn")}
                </TabsTab>
                {allowSignup && (
                  <TabsTab value="signup">
                    <UserPlusIcon />
                    {t("auth.tabSignUp")}
                  </TabsTab>
                )}
                <TabsTab value="token">
                  <KeyMinimalisticIcon />
                  {t("auth.tabToken")}
                </TabsTab>
              </TabsList>

              <Form {...form}>
                <form className="flex flex-col gap-4" noValidate onSubmit={(e) => void handleSubmit(e)}>
                  <TabsPanel className="flex flex-col gap-3.5" value="signin">
                    <FormField
                      control={form.control}
                      name="email"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t("auth.email")}</FormLabel>
                          <FormControl>
                            <Input autoFocus placeholder="you@example.com" type="email" {...field} />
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
                          <FormLabel>{t("auth.password")}</FormLabel>
                          <FormControl>
                            <Input placeholder="••••••••" type="password" {...field} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </TabsPanel>

                  {allowSignup && (
                    <TabsPanel className="flex flex-col gap-3.5" value="signup">
                      <FormField
                        control={form.control}
                        name="name"
                        render={({ field }) => (
                          <FormItem>
                            <FormLabel>{t("auth.name")}</FormLabel>
                            <FormControl>
                              <Input placeholder={t("auth.namePlaceholder")} {...field} />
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
                    </TabsPanel>
                  )}

                  <TabsPanel className="flex flex-col gap-3.5" value="token">
                    <FormField
                      control={form.control}
                      name="token"
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{t("auth.bearerToken")}</FormLabel>
                          <FormControl>
                            <Input placeholder="ink_..." type="password" {...field} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </TabsPanel>

                  {(authMutation.error || initialError) && (
                    <p className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-text">
                      {authMutation.error instanceof Error
                        ? authMutation.error.message
                        : initialError ?? t("auth.authFailed")}
                    </p>
                  )}

                  <Button loading={authMutation.isPending} type="submit">
                    {submitLabels[tab]}
                  </Button>
                </form>
              </Form>
            </Tabs>
          </CardPanel>
        </Card>
      }
      compact={compact}
      statusLabel={t("auth.signInStatusChip")}
    />
  );
}
