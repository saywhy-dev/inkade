import { zodResolver } from "@hookform/resolvers/zod";
import {
  DEFAULT_HOST_KIND,
  type AdeKind,
  type AdeThreadBinding,
  type SelectionAnchor,
  BRIDGE_SESSION_STATUSES,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeBridgeSessions,
  useInkadeDocuments,
  useInkadeMutation,
  useInkadeSpaces,
  useInkadeWhoami,
} from "@inkade/client-runtime";
import { useWorkspaceThreadBindings } from "../../lib/useWorkspaceThreadBindings.ts";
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
import { ExternalLinkIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useCopyToClipboard, useDebounceCallback } from "usehooks-ts";
import {
  AgentComposerPanel,
  type AgentComposerSubmitPayload,
} from "../agents/AgentComposerPanel.tsx";
import {
  buildDispatchAdeFullPrompt,
  buildDispatchAdeSchema,
  buildDispatchComposerDocuments,
  buildDispatchInitialMentionedDocs,
  executeDispatchAde,
  resolveDispatchTargetScopeKeys,
  type DispatchAdeFormValues,
} from "./dispatch-ade/dispatch-ade-helpers.ts";
import { DispatchAdePromptPreview } from "./dispatch-ade/DispatchAdePromptPreview.tsx";
import {
  copyTextWithHostFallback,
  getEmbedHostBridgeAdapter,
  openExternalUrlWithHostFallback,
  resolveThreadDispatchDefaultTitle,
} from "./embed-host-bridge.ts";
import { inkadeNotifier } from "./notifier.ts";
import type { DispatchThreadTarget } from "./workspace-shell-store.ts";

export type DispatchAdeTarget = DispatchThreadTarget;

export interface DispatchAdeDialogProps {
  readonly target: DispatchAdeTarget | null;
  readonly onClose: () => void;
  readonly onDispatched?: ((binding: AdeThreadBinding) => void) | undefined;
}

function useDispatchAdeContext(target: DispatchAdeTarget | null) {
  const enabled = Boolean(target);
  const bindingsQuery = useWorkspaceThreadBindings({}, { enabled });
  const docsQuery = useInkadeDocuments({ limit: 150 }, { enabled });
  const spacesQuery = useInkadeSpaces({ enabled });
  const whoamiQuery = useInkadeWhoami({ enabled });
  const onlineBridgeSessionsQuery = useInkadeBridgeSessions({ status: BRIDGE_SESSION_STATUSES.byKey.Online }, { enabled });

  const onlineBridgeSessions = useMemo(
    () => onlineBridgeSessionsQuery.data ?? [],
    [onlineBridgeSessionsQuery.data],
  );

  const knownHosts = useMemo(() => {
    const hosts: string[] = [];
    for (const binding of bindingsQuery.data ?? []) {
      if (binding.adeKind && !hosts.includes(binding.adeKind)) hosts.push(binding.adeKind);
    }
    for (const session of onlineBridgeSessions) {
      if (session.adeKind && !hosts.includes(session.adeKind)) hosts.push(session.adeKind);
    }
    return hosts;
  }, [bindingsQuery.data, onlineBridgeSessions]);

  const composerDocuments = useMemo(
    () => buildDispatchComposerDocuments(docsQuery.data, target),
    [docsQuery.data, target],
  );
  const initialMentionedDocs = useMemo(
    () => buildDispatchInitialMentionedDocs(composerDocuments, target),
    [composerDocuments, target],
  );
  const docsById = useMemo(
    () => new Map(composerDocuments.map((doc) => [doc.id, doc])),
    [composerDocuments],
  );

  return {
    knownHosts,
    composerDocuments,
    initialMentionedDocs,
    docsById,
    onlineBridgeSessions,
    spaces: spacesQuery.data ?? [],
    scopeSummary: whoamiQuery.data?.effectiveSummary ?? null,
  };
}

interface DispatchAdeFormBodyProps {
  readonly form: ReturnType<typeof useForm<DispatchAdeFormValues>>;
  readonly target: DispatchAdeTarget | null;
  readonly ctx: ReturnType<typeof useDispatchAdeContext>;
  readonly adeKind: AdeKind;
  readonly onAdeKindChange: (kind: AdeKind) => void;
  readonly onDraftChange: (draft: AgentComposerSubmitPayload) => void;
  readonly onSubmit: (payload: AgentComposerSubmitPayload) => Promise<void>;
  readonly submitting: boolean;
  readonly badgeLabel: string;
  readonly promptPreview: string;
  readonly copied: boolean;
  readonly onCopyPrompt: () => void;
}

function DispatchAdeFormBody({
  form,
  target,
  ctx,
  adeKind,
  onAdeKindChange,
  onDraftChange,
  onSubmit,
  submitting,
  badgeLabel,
  promptPreview,
  copied,
  onCopyPrompt,
}: DispatchAdeFormBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <Form {...form}>
      <DialogPanel className="flex flex-col gap-4">
        <FormField
          control={form.control}
          name="title"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("dialogs.threadTitleLabel")}</FormLabel>
              <FormControl>
                <Input {...field} placeholder={t("dialogs.threadTitlePlaceholder")} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <AgentComposerPanel
          availableHosts={ctx.knownHosts}
          documents={ctx.composerDocuments}
          initialMentionedDocs={ctx.initialMentionedDocs}
          key={target ? `${target.target.entityType}:${target.target.entityId}:${target.nodeId ?? "entity"}` : "empty"}
          onAdeKindChange={onAdeKindChange}
          onDraftChange={onDraftChange}
          onSubmit={onSubmit}
          scopeSummary={ctx.scopeSummary}
          selectedAdeKind={adeKind}
          spaces={ctx.spaces}
          submitting={submitting}
        />

        <p className="text-[11px] text-muted-foreground" data-testid="dispatch-copy-boundary-note">
          {t("connect.packExportCopyNotSendNotice")}
        </p>

        <DispatchAdePromptPreview
          badgeLabel={badgeLabel}
          copied={copied}
          onCopyPrompt={onCopyPrompt}
          promptPreview={promptPreview}
        />

        <details className="rounded-lg border border-border/70 bg-muted/15 px-3 py-2" data-slot="dispatch-advanced-deeplink">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
            {t("connect.packExportLegacyDeepLinkToggle")}
          </summary>
          <div className="pt-2">
            <FormField
              control={form.control}
              name="deepLink"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("dialogs.deepLinkLabel")}</FormLabel>
                  <FormControl>
                    <Input {...field} placeholder={t("dialogs.deepLinkPlaceholder")} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>
        </details>
      </DialogPanel>
    </Form>
  );
}

function useDispatchAdeMutation(args: {
  readonly target: DispatchAdeTarget | null;
  readonly getFormValues: () => DispatchAdeFormValues;
  readonly docsById: ReturnType<typeof useDispatchAdeContext>["docsById"];
  readonly onlineBridgeSessions: ReturnType<typeof useDispatchAdeContext>["onlineBridgeSessions"];
  readonly copyTextSafe: (text: string) => Promise<boolean>;
  readonly onDispatched?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onClose: () => void;
}) {
  const { t } = useInkadeTranslation();
  const {
    target,
    getFormValues,
    docsById,
    onlineBridgeSessions,
    copyTextSafe,
    onDispatched,
    onClose,
  } = args;

  return useInkadeMutation(
    {
      mutationFn: async (client, payload: AgentComposerSubmitPayload) => {
        if (!target) throw new Error("No target");
        const formValues = getFormValues();
        const result = await executeDispatchAde(
          {
            target,
            payload,
            docsById,
            title: formValues.title,
            deepLink: formValues.deepLink,
          },
          {
            client,
            embedHost: getEmbedHostBridgeAdapter(),
            onlineBridgeSessions,
            copyText: copyTextSafe,
          },
        );
        if (result.route === "copy" && !result.copied) {
          throw new Error(t("dialogs.contextCopyFailed"));
        }
        return result;
      },
      onSuccessInvalidate: ({ data, queryClient }) => [
        ...inkadeInvalidations.threadBindingChanged(queryClient),
        ...(data?.route === "bridge" ? inkadeInvalidations.wakeChanged(queryClient) : []),
      ],
    },
    {
      onSuccess: (result) => {
        if (result.route === "copy") {
          inkadeNotifier.success(t("dialogs.bindingCreated"), t("dialogs.bindingCreatedDesc"));
          onClose();
          return;
        }
        if (result.route === "embed") {
          inkadeNotifier.success(t("dialogs.dispatchedToHost"), t("dialogs.dispatchedToHostDesc"));
          onClose();
          return;
        }
        inkadeNotifier.success(t("dialogs.dispatchedToBridge"), t("dialogs.dispatchedToBridgeDesc"));
        if (result.binding) onDispatched?.(result.binding);
        onClose();
      },
      onError: (err) => {
        inkadeNotifier.error(t("dialogs.dispatchFailed"), err);
      },
    },
  );
}

export function DispatchAdeDialog({
  target,
  onClose,
  onDispatched,
}: DispatchAdeDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [adeKind, setAdeKind] = useState<AdeKind>(DEFAULT_HOST_KIND);
  const [composerDraft, setComposerDraft] = useState<AgentComposerSubmitPayload | null>(null);
  const [copied, setCopied] = useState(false);
  const [, copyToClipboard] = useCopyToClipboard();
  const resetCopied = useCallback(() => setCopied(false), []);
  const scheduleResetCopied = useDebounceCallback(resetCopied, 1800);

  const schema = useMemo(
    () =>
      buildDispatchAdeSchema({
        required: t("validation.required"),
        urlInvalid: t("validation.urlInvalid"),
      }),
    [t],
  );
  const form = useForm<DispatchAdeFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { title: "", deepLink: "" },
  });
  const { reset: resetDispatchForm } = form;
  const watchedDeepLink = useWatch({ control: form.control, name: "deepLink" });
  const ctx = useDispatchAdeContext(target);

  useEffect(() => {
    if (!target) return;
    resetDispatchForm({ title: resolveThreadDispatchDefaultTitle(target), deepLink: "" });
    setAdeKind(DEFAULT_HOST_KIND);
    setComposerDraft(null);
    setCopied(false);
  }, [target, resetDispatchForm]);

  const effectiveDraft = useMemo<AgentComposerSubmitPayload>(
    () =>
      composerDraft ?? {
        prompt: "",
        mentionedDocIds: ctx.initialMentionedDocs.map((doc) => doc.id),
        templateId: null,
        suggestionMode: true,
        adeKind,
      },
    [composerDraft, ctx.initialMentionedDocs, adeKind],
  );
  const fullPromptPreview = useMemo(
    () =>
      target
        ? buildDispatchAdeFullPrompt({
            target,
            payload: { ...effectiveDraft, adeKind },
            docsById: ctx.docsById,
          })
        : "",
    [target, effectiveDraft, adeKind, ctx.docsById],
  );
  const copyTextSafe = useCallback(
    async (text: string): Promise<boolean> =>
      (await copyTextWithHostFallback(text)) || copyToClipboard(text),
    [copyToClipboard],
  );

  const mutation = useDispatchAdeMutation({
    target,
    getFormValues: form.getValues,
    docsById: ctx.docsById,
    onlineBridgeSessions: ctx.onlineBridgeSessions,
    copyTextSafe,
    onDispatched,
    onClose,
  });

  const handleCopyPrompt = async (): Promise<void> => {
    if (!fullPromptPreview) return;
    try {
      await copyTextSafe(fullPromptPreview);
      setCopied(true);
      inkadeNotifier.success(t("dialogs.bindingCreatedDesc"));
      scheduleResetCopied();
    } catch (err) {
      inkadeNotifier.error(t("common.pleaseRetry"), err);
    }
  };

  const scopeKeys = resolveDispatchTargetScopeKeys(target);

  return (
    <Dialog onOpenChange={(open) => { if (!open) onClose(); }} open={Boolean(target)}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("dialogs.dispatchTitle")}</DialogTitle>
          <DialogDescription>{t(scopeKeys.descriptionKey)}</DialogDescription>
        </DialogHeader>

        <DispatchAdeFormBody
          adeKind={adeKind}
          badgeLabel={t(scopeKeys.badgeKey)}
          copied={copied}
          ctx={ctx}
          form={form}
          onAdeKindChange={setAdeKind}
          onCopyPrompt={() => void handleCopyPrompt()}
          onDraftChange={setComposerDraft}
          onSubmit={async (payload) => {
            if (!(await form.trigger())) return;
            await mutation.mutateAsync(payload);
          }}
          promptPreview={fullPromptPreview}
          submitting={mutation.isPending}
          target={target}
        />

        <DialogFooter>
          <Button onClick={onClose} type="button" variant="outline">
            {t("common.cancel")}
          </Button>
          {watchedDeepLink.trim() && (
            <Button
              onClick={() => openExternalUrlWithHostFallback(watchedDeepLink.trim())}
              type="button"
              variant="outline"
            >
              <ExternalLinkIcon />
              {t("dialogs.openLink")}
            </Button>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export type { SelectionAnchor };
