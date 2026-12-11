import { zodResolver } from "@hookform/resolvers/zod";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type InkadeClient, type WhoAmIScopeResponse } from "@inkade/sdk";
import { useInkadeMutation } from "@inkade/sdk/react";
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
import { KeyIcon, LoginIcon, UserPlusIcon } from "@inkade/ui/icons";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo } from "react";
import { useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { z } from "zod";
import {
  getInkadeClient,
  getStoredBearerToken,
  setActiveWorkspaceId,
  setStoredBearerToken,
  signInWithEmail,
  signUpWithEmail,
} from "../../lib/api.ts";
import { clearCachedSessionSnapshot } from "../../lib/session-snapshot.ts";
import { invokeRegisteredWebSyncSessionPurge } from "../../lib/sync-session-purge.ts";
import { AuthEntrySplitLayout } from "./AuthEntrySplitLayout.tsx";

type SignInTab = "signin" | "signup" | "token";

interface SignInFormValues {
  tab: SignInTab;
  name: string;
  email: string;
  password: string;
  token: string;
}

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

function SignInTabPanels({
  form,
  allowSignup,
  embedded,
}: {
  readonly form: UseFormReturn<SignInFormValues>;
  readonly allowSignup: boolean;
  readonly embedded: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <TabsPanel className="flex flex-col gap-3.5" value="signin">
        <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("auth.email")}</FormLabel>
              <FormControl>
                <Input autoFocus={!embedded} placeholder="you@example.com" type="email" {...field} />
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
    </>
  );
}

function isSamePrincipal(
  previous: WhoAmIScopeResponse | undefined,
  next: WhoAmIScopeResponse,
): boolean {
  if (!previous) return true;
  return previous.userId === next.userId && previous.workspaceId === next.workspaceId;
}

async function finalizeCrossAccountRelogin(queryClient: QueryClient): Promise<void> {
  await invokeRegisteredWebSyncSessionPurge().catch(() => undefined);
  setActiveWorkspaceId(null);
  clearCachedSessionSnapshot();
  queryClient.clear();
}

async function executeSignInSubmission(params: {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly values: SignInFormValues;
  readonly preserveSessionOnRelogin: boolean;
  readonly enterTokenError: string;
}): Promise<void> {
  const { client, queryClient, values, preserveSessionOnRelogin, enterTokenError } = params;
  const previousWhoami = preserveSessionOnRelogin
    ? queryClient.getQueryData<WhoAmIScopeResponse>(inkadeQueryKeys.whoami())
    : undefined;

  if (values.tab === "signin") {
    if (!preserveSessionOnRelogin) {
      await signInWithEmail(values.email.trim(), values.password);
      return;
    }
    await client.auth.signInEmail({ email: values.email.trim(), password: values.password });
    let activeClient = client;
    if (getStoredBearerToken()) {
      setStoredBearerToken(null);
      activeClient = getInkadeClient();
    }
    const freshWhoami = await activeClient.auth.whoami();
    if (isSamePrincipal(previousWhoami, freshWhoami)) {
      queryClient.setQueryData(inkadeQueryKeys.whoami(), freshWhoami);
    } else {
      await finalizeCrossAccountRelogin(queryClient);
    }
    return;
  }

  if (values.tab === "signup") {
    await signUpWithEmail(values.name.trim(), values.email.trim(), values.password);
    return;
  }

  const clean = values.token.trim();
  if (!clean) throw new Error(enterTokenError);
  setStoredBearerToken(clean);
  const freshWhoami = await getInkadeClient().auth.whoami();
  if (preserveSessionOnRelogin) {
    if (isSamePrincipal(previousWhoami, freshWhoami)) {
      queryClient.setQueryData(inkadeQueryKeys.whoami(), freshWhoami);
    } else {
      await finalizeCrossAccountRelogin(queryClient);
    }
  }
}

export interface SignInViewProps {
  readonly onAuthenticated: () => void | Promise<void>;
  readonly compact?: boolean | undefined;
  readonly embedded?: boolean | undefined;
  readonly preserveSessionOnRelogin?: boolean | undefined;
  readonly initialError?: string | null | undefined;
  readonly allowSignup?: boolean | undefined;
}

export function SignInView({
  onAuthenticated,
  compact = false,
  embedded = false,
  preserveSessionOnRelogin = false,
  initialError = null,
  allowSignup = true,
}: SignInViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const schema = useMemo(() => createSignInSchema(t), [t]);

  const form = useForm<SignInFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { tab: "signin", name: "", email: "", password: "", token: getStoredBearerToken() ?? "" },
  });
  const tab = useWatch({ control: form.control, name: "tab" });

  const authMutation = useInkadeMutation(
    {
      mutationFn: (client, values: SignInFormValues) =>
        executeSignInSubmission({
          client,
          queryClient,
          values,
          preserveSessionOnRelogin,
          enterTokenError: t("auth.enterApiToken"),
        }),
    },
    {
      onSuccess: () => {
        void onAuthenticated();
      },
      onError: (_err, variables) => {
        if (variables.tab === "token") setStoredBearerToken(null);
      },
    },
  );

  const handleSubmit = form.handleSubmit((values) => authMutation.mutate(values));
  const submitLabels: Readonly<Record<SignInTab, string>> = {
    signin: t("auth.signIn"),
    signup: t("auth.createAccountAndSignIn"),
    token: t("auth.enterWithToken"),
  };

  const tabsFormElement = (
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
        <TabsTab value="signin"><LoginIcon />{t("auth.tabSignIn")}</TabsTab>
        {allowSignup && <TabsTab value="signup"><UserPlusIcon />{t("auth.tabSignUp")}</TabsTab>}
        <TabsTab value="token"><KeyIcon />{t("auth.tabToken")}</TabsTab>
      </TabsList>
      <Form {...form}>
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => void handleSubmit(e)}>
          <SignInTabPanels allowSignup={allowSignup} embedded={embedded} form={form} />
          {(authMutation.error || initialError) && (
            <p className="rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-xs text-destructive-text">
              {authMutation.error instanceof Error ? authMutation.error.message : initialError ?? t("auth.authFailed")}
            </p>
          )}
          <Button loading={authMutation.isPending} type="submit">{submitLabels[tab]}</Button>
        </form>
      </Form>
    </Tabs>
  );

  if (embedded && compact) return tabsFormElement;

  const cardElement = (
    <Card className="w-full max-w-md">
      <CardHeader>
        <CardTitle>{t("auth.signInTitle")}</CardTitle>
        <CardDescription>{t("auth.signInDescription")}</CardDescription>
      </CardHeader>
      <CardPanel>{tabsFormElement}</CardPanel>
    </Card>
  );

  if (embedded) return cardElement;
  return <AuthEntrySplitLayout card={cardElement} compact={compact} statusLabel={t("auth.signInStatusChip")} />;
}
