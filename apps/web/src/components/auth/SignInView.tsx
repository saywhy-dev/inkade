import { zodResolver } from "@hookform/resolvers/zod";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  createInkadeClient,
  inkadeQueryKeys,
  type InkadeClient,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import type { SessionIdentity } from "@inkade/client-runtime/controllers";
import { useInkadeMutation } from "@inkade/client-runtime";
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
  inkadeNotifier,
  InlineCallout,
  Input,
  resolveUserFacingError,
  Tabs,
  TabsList,
  TabsPanel,
  TabsTab,
} from "@inkade/ui";
import { ChevronDownIcon, KeyIcon, LoginIcon, UserPlusIcon } from "@inkade/ui/icons";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { useForm, useWatch, type UseFormReturn } from "react-hook-form";
import { z } from "zod";
import {
  getInkadeClient,
  getStoredBearerToken,
  setActiveWorkspaceId,
  setStoredBearerToken,
  signInWithEmail,
  signUpWithEmail,
  switchStoredBearerToken,
} from "../../lib/api.ts";
import { clearCachedSessionSnapshot, computeSessionPrincipalHint } from "../../lib/session-snapshot.ts";
import {
  guardIdentitySwitchBeforeRelogin,
  IdentitySwitchBlockedError,
  type IdentitySwitchPurgeResult,
} from "../../lib/session-exit-auth.ts";
import { resolveCurrentWebSessionIdentity } from "../../lib/sync-runtime/web-session-fence.ts";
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
                <Input autoComplete="new-password" placeholder="ink_..." type="password" {...field} />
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
  previousOwnerKey?: string,
): boolean {
  if (previous) {
    return previous.userId === next.userId && previous.workspaceId === next.workspaceId;
  }
  // When the whoami query cache is cold, compare the non-secret hint carried by the old owner
  // identity so a cookie-owner swap is still detected instead of failing open.
  if (previousOwnerKey?.startsWith("cookie:")) {
    return previousOwnerKey === `cookie:${computeSessionPrincipalHint(next)}`;
  }
  if (previousOwnerKey?.startsWith("local:")) {
    return previousOwnerKey === `local:${next.workspaceId}`;
  }
  return true;
}

function finalizeCrossAccountRelogin(queryClient: QueryClient): void {
  // Credential ownership was already switched/quarantined by the identity-switch path before
  // reaching here; clearing the UI caches must never wipe the new account's fresh credentials.
  setActiveWorkspaceId(null);
  clearCachedSessionSnapshot();
  queryClient.clear();
}

/**
 * Captures the pre-relogin owner before sign-in or /whoami can rotate the session hint cookie.
 * Falls back to the cached whoami principal when no browser identity signal is present yet.
 */
function resolveReloginPreviousIdentity(
  previousWhoami: WhoAmIScopeResponse | undefined,
): SessionIdentity {
  const resolved = resolveCurrentWebSessionIdentity();
  if (!previousWhoami || resolved.accountId !== "local-session") return resolved;
  const hint = computeSessionPrincipalHint(previousWhoami);
  const accountId = previousWhoami.userId ?? previousWhoami.tokenId ?? resolved.accountId;
  return {
    endpoint: resolved.endpoint,
    accountId,
    sessionId: `cookie:${hint}`,
    workspaceId: previousWhoami.workspaceId,
    ownerKey: `cookie:${hint}`,
  };
}

async function executeSignInSubmission(params: {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly values: SignInFormValues;
  readonly preserveSessionOnRelogin: boolean;
  readonly enterTokenError: string;
}): Promise<IdentitySwitchPurgeResult> {
  const { client, queryClient, values, preserveSessionOnRelogin, enterTokenError } = params;
  const previousWhoami = preserveSessionOnRelogin
    ? queryClient.getQueryData<WhoAmIScopeResponse>(inkadeQueryKeys.whoami())
    : undefined;
  const preserveIdentity = preserveSessionOnRelogin
    ? resolveReloginPreviousIdentity(previousWhoami)
    : undefined;

  if (values.tab === "signin") {
    if (!preserveSessionOnRelogin) {
      return signInWithEmail(values.email.trim(), values.password);
    }
    const previousIdentity = preserveIdentity ?? resolveReloginPreviousIdentity(previousWhoami);
    await client.auth.signInEmail({ email: values.email.trim(), password: values.password });
    // Query the cookie-authenticated identity WITHOUT clearing the previous bearer credential
    // first, so an identity switch still has the old owner key for draft quarantine.
    const cookieClient = createInkadeClient({
      ...client.getConnectionConfig(),
      token: undefined,
    });
    const freshWhoami = await cookieClient.auth.whoami();
    if (isSamePrincipal(previousWhoami, freshWhoami, previousIdentity.ownerKey)) {
      if (getStoredBearerToken()) {
        await switchStoredBearerToken(null);
      }
      queryClient.setQueryData(inkadeQueryKeys.whoami(), freshWhoami);
      return { quarantinedDraftCount: 0 };
    }
    const result = await guardIdentitySwitchBeforeRelogin(previousIdentity);
    await switchStoredBearerToken(null);
    finalizeCrossAccountRelogin(queryClient);
    return result;
  }

  if (values.tab === "signup") {
    return signUpWithEmail(values.name.trim(), values.email.trim(), values.password);
  }

  const clean = values.token.trim();
  if (!clean) throw new Error(enterTokenError);
  const result = await switchStoredBearerToken(clean);
  const freshWhoami = await getInkadeClient().auth.whoami();
  if (preserveSessionOnRelogin) {
    if (isSamePrincipal(previousWhoami, freshWhoami, preserveIdentity?.ownerKey)) {
      queryClient.setQueryData(inkadeQueryKeys.whoami(), freshWhoami);
    } else {
      finalizeCrossAccountRelogin(queryClient);
    }
  }
  return result;
}

export interface SignInViewProps {
  readonly onAuthenticated: () => void | Promise<void>;
  readonly compact?: boolean | undefined;
  readonly embedded?: boolean | undefined;
  readonly preserveSessionOnRelogin?: boolean | undefined;
  readonly initialError?: unknown;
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
  const [tokenPanelOpen, setTokenPanelOpen] = useState(false);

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
      onSuccess: (result) => {
        if (result.quarantinedDraftCount > 0) {
          inkadeNotifier.info(
            t("sync.identitySwitchQuarantineTitle"),
            t("sync.identitySwitchQuarantineDesc"),
          );
        }
        void onAuthenticated();
      },
      onError: (_err, variables) => {
        if (variables.tab === "token" && getStoredBearerToken() === variables.token.trim()) {
          setStoredBearerToken(null);
        }
      },
    },
  );

  const handleSubmit = form.handleSubmit((values) => authMutation.mutate(values));
  const submitLabels: Readonly<Record<SignInTab, string>> = {
    signin: t("auth.signIn"),
    signup: t("auth.createAccountAndSignIn"),
    token: t("auth.enterWithToken"),
  };

  const selectTab = (next: SignInTab): void => {
    form.setValue("tab", next);
    form.clearErrors();
    authMutation.reset();
    setTokenPanelOpen(next === "token");
  };

  const tabsFormElement = (
    <Tabs
      className="gap-4"
      onValueChange={(next) => {
        if (!isSignInTab(next, allowSignup)) return;
        selectTab(next);
      }}
      value={tab}
    >
      {allowSignup ? (
        <TabsList className="w-full">
          <TabsTab value="signin"><LoginIcon />{t("auth.tabSignIn")}</TabsTab>
          <TabsTab value="signup"><UserPlusIcon />{t("auth.tabSignUp")}</TabsTab>
        </TabsList>
      ) : null}
      <Form {...form}>
        <form className="flex flex-col gap-4" noValidate onSubmit={(e) => void handleSubmit(e)}>
          {tab === "token" ? (
            <div className="flex flex-col gap-3" data-testid="auth-token-panel">
              <p className="text-xs text-muted-foreground">{t("auth.tokenSignInDesc")}</p>
              <FormField
                control={form.control}
                name="token"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("auth.bearerToken")}</FormLabel>
                    <FormControl>
                      <Input autoComplete="new-password" autoFocus={!embedded} placeholder="ink_..." type="password" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
          ) : (
            <SignInTabPanels allowSignup={allowSignup} embedded={embedded} form={form} />
          )}
          {authMutation.error instanceof IdentitySwitchBlockedError ? (
            <InlineCallout
              actions={
                <Button
                  onClick={() => authMutation.reset()}
                  size="xs"
                  variant="ghost"
                >
                  {t("sync.identitySwitchBlockedCancel")}
                </Button>
              }
              role="alert"
              title={t("sync.identitySwitchBlockedTitle")}
              tone="danger"
            >
              <span className="flex flex-col gap-0.5">
                <span>{t("sync.identitySwitchBlockedDesc")}</span>
                <span>{t("sync.identitySwitchQuarantineFailed")}</span>
              </span>
            </InlineCallout>
          ) : authMutation.error ? (() => {
            const resolved = resolveUserFacingError(authMutation.error);
            return (
              <InlineCallout role="alert" tone="danger">
                <div className="flex flex-col gap-1">
                  <span>{resolved.description}</span>
                  {resolved.technicalDetail ? (
                    <details className="text-[11px] opacity-85">
                      <summary className="cursor-pointer select-none">{t("common.errorTechnicalDetails")}</summary>
                      <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono">
                        {resolved.technicalDetail}
                      </pre>
                    </details>
                  ) : null}
                </div>
              </InlineCallout>
            );
          })() : initialError != null && initialError !== "" ? (() => {
            const resolved = resolveUserFacingError(initialError, {
              fallbackDescription: t("auth.authFailed"),
            });
            return (
              <InlineCallout role="alert" tone="danger">
                <div className="flex flex-col gap-1">
                  <span>{resolved.description}</span>
                  {resolved.technicalDetail ? (
                    <details className="text-[11px] opacity-85">
                      <summary className="cursor-pointer select-none">{t("common.errorTechnicalDetails")}</summary>
                      <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono">
                        {resolved.technicalDetail}
                      </pre>
                    </details>
                  ) : null}
                </div>
              </InlineCallout>
            );
          })() : null}
          <Button loading={authMutation.isPending} type="submit">{submitLabels[tab]}</Button>
          <div className="border-t border-[var(--inkade-divider)] pt-2.5">
            <Button
              aria-expanded={tokenPanelOpen || tab === "token"}
              className="w-full justify-between text-xs text-muted-foreground hover:text-foreground"
              data-testid="auth-other-methods-toggle"
              onClick={() => selectTab(tab === "token" ? "signin" : "token")}
              size="xs"
              type="button"
              variant="ghost"
            >
              <span className="inline-flex items-center gap-1.5">
                {tab === "token" ? <LoginIcon className="size-3.5" /> : <KeyIcon className="size-3.5" />}
                <span>{tab === "token" ? t("auth.tabSignIn") : t("auth.otherSignInMethods")}</span>
              </span>
              <ChevronDownIcon className={tab === "token" ? "size-3.5 rotate-180" : "size-3.5"} />
            </Button>
          </div>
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
