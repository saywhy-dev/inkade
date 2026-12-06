import {
  DEFAULT_SERVER_URL,
  normalizeBaseUrl,
  todayLocalDateString,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient, useInkadeSpaces } from "@inkade/sdk/react";
import { Badge, Button, Card, CardDescription, CardHeader, CardTitle } from "@inkade/ui";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { PlugCircleIcon } from "@solar-icons/react/linear/plug-circle";
import { ScissorsIcon } from "@solar-icons/react/linear/scissors";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { aggregateTagCounts, useActiveWorkspaceDocuments } from "../components/shell/workspace-documents.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { getApiBaseUrl } from "../lib/api.ts";
import {
  ClipperManualPairCard,
  ClipperPairedSuccessCard,
  ClipperPairForm,
  type ClipperPairFormValues,
  type PairedExtensionResult,
} from "./clipper/ClipperPairCards.tsx";

export interface ClipperPairPageProps {
  readonly nonce?: string | undefined;
  readonly initialServerUrl?: string | undefined;
}

interface ExtensionAckResult {
  readonly ok: boolean;
  readonly error?: string | undefined;
  readonly tokenName?: string | undefined;
  readonly spacesCount?: number | undefined;
}

const RECOMMENDED_CLIPPER_SCOPE: TokenScope = {
  permission: "write",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
};

function waitForExtensionAck(params: {
  readonly targetNonce: string;
  readonly payload: Record<string, unknown>;
  readonly timeoutErrorMessage: string;
  readonly pendingAckCleanupRef: React.MutableRefObject<(() => void) | null>;
}): Promise<ExtensionAckResult> {
  const { targetNonce, payload, timeoutErrorMessage, pendingAckCleanupRef } = params;
  return new Promise((resolve) => {
    pendingAckCleanupRef.current?.();
    let settled = false;
    const cancelOnUnmount = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve({ ok: false });
    };
    const finish = (res: ExtensionAckResult) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      if (pendingAckCleanupRef.current === cancelOnUnmount) {
        pendingAckCleanupRef.current = null;
      }
      resolve(res);
    };
    const timer = window.setTimeout(() => finish({ ok: false, error: timeoutErrorMessage }), 3000);
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;
      if (data.type !== "INKADE_CLIPPER_PAIRING_ACK" || data.nonce !== targetNonce) return;
      finish({
        ok: Boolean(data.ok),
        error: typeof data.error === "string" ? data.error : undefined,
        tokenName: typeof data.tokenName === "string" ? data.tokenName : undefined,
        spacesCount: typeof data.spacesCount === "number" ? data.spacesCount : undefined,
      });
    };

    pendingAckCleanupRef.current = cancelOnUnmount;
    window.addEventListener("message", onMessage);
    const targetOrigin =
      window.location.origin && window.location.origin !== "null" ? window.location.origin : "*";
    window.postMessage(payload, targetOrigin);
  });
}

export function ClipperPairPage({
  nonce,
  initialServerUrl,
}: ClipperPairPageProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const mountedRef = useRef(true);
  const pendingAckCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingAckCleanupRef.current?.();
      pendingAckCleanupRef.current = null;
    };
  }, []);

  const spacesQuery = useInkadeSpaces({ includeArchived: true });
  const { activeDocs } = useActiveWorkspaceDocuments();
  const spaces = spacesQuery.data ?? [];
  const availableTags = useMemo(
    () => aggregateTagCounts(activeDocs).map((item) => item.tag).sort(),
    [activeDocs],
  );

  const schema = useMemo(
    () =>
      z.object({
        tokenName: z.string().trim().min(1, t("validation.required")),
        serverUrl: z
          .string()
          .trim()
          .refine((val) => /^https?:\/\//i.test(val), { message: t("validation.urlInvalid") }),
        scopeMode: z.enum(["recommended", "custom"]),
        denyHardDelete: z.boolean(),
      }),
    [t],
  );

  const form = useForm<ClipperPairFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      tokenName: t("clipper.webPairDefaultTokenName", { date: todayLocalDateString() }),
      serverUrl: normalizeBaseUrl(initialServerUrl || getApiBaseUrl() || DEFAULT_SERVER_URL),
      scopeMode: "recommended",
      denyHardDelete: true,
    },
  });

  const scopeMode = useWatch({ control: form.control, name: "scopeMode" });
  const denyHardDelete = useWatch({ control: form.control, name: "denyHardDelete" });
  const [customScope, setCustomScope] = useState<TokenScope>(RECOMMENDED_CLIPPER_SCOPE);
  const [pairPhase, setPairPhase] = useState<"form" | "verifying" | "paired" | "manual">("form");
  const [pairedResult, setPairedResult] = useState<PairedExtensionResult | null>(null);

  const activeScope: TokenScope = useMemo(
    () =>
      scopeMode === "recommended" ? { ...RECOMMENDED_CLIPPER_SCOPE, denyHardDelete } : customScope,
    [scopeMode, denyHardDelete, customScope],
  );

  const pairMutation = useMutation({
    mutationFn: async (values: ClipperPairFormValues) => {
      const cleanName =
        values.tokenName.trim() ||
        t("clipper.webPairDefaultTokenName", { date: todayLocalDateString() });
      const cleanServer = normalizeBaseUrl(values.serverUrl) || getApiBaseUrl();
      const created = await client.tokens.create({
        name: cleanName,
        scope: {
          permission: activeScope.permission,
          spaceIds: activeScope.spaceIds === "*" ? "*" : [...activeScope.spaceIds],
          includeDescendants: activeScope.includeDescendants,
          denyHardDelete: activeScope.denyHardDelete,
          ...(activeScope.tagAllowlist ? { tagAllowlist: [...activeScope.tagAllowlist] } : {}),
          ...(activeScope.allowedKinds ? { allowedKinds: [...activeScope.allowedKinds] } : {}),
        },
      });
      return { created, cleanServer };
    },
    onSuccess: async ({ created, cleanServer }) => {
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.tokens() });
      if (!nonce) {
        if (!mountedRef.current) return;
        setPairedResult({ rawToken: created.rawToken, tokenName: created.token.name, serverUrl: cleanServer });
        setPairPhase("manual");
        inkadeNotifier.success(t("clipper.webPairTokenCreatedToast"), created.token.name);
        return;
      }
      if (mountedRef.current) setPairPhase("verifying");
      const ack = await waitForExtensionAck({
        targetNonce: nonce,
        payload: {
          type: "INKADE_CLIPPER_PAIRING_RESPONSE",
          nonce,
          serverUrl: cleanServer,
          webAppUrl: window.location.origin,
          token: created.rawToken,
          tokenName: created.token.name,
        },
        timeoutErrorMessage: t("clipper.webPairAckTimeout"),
        pendingAckCleanupRef,
      });
      if (!mountedRef.current) return;
      setPairedResult({
        rawToken: created.rawToken,
        tokenName: ack.tokenName || created.token.name,
        serverUrl: cleanServer,
        spacesCount: ack.spacesCount,
        handshakeError: ack.ok ? undefined : ack.error,
      });
      if (ack.ok) {
        setPairPhase("paired");
        inkadeNotifier.success(t("clipper.webPairSuccessToast"), created.token.name);
      } else {
        setPairPhase("manual");
      }
    },
    onError: (err) => inkadeNotifier.error(t("clipper.webPairFailedToast"), err),
  });

  let submitButtonLabel = t("clipper.webPairGenerateBtn");
  if (pairPhase === "verifying") submitButtonLabel = t("clipper.webPairVerifyingBtn");
  else if (nonce) submitButtonLabel = t("clipper.webPairAuthorizeConnectBtn");

  const renderCardBody = (): React.ReactElement => {
    if (pairPhase === "paired" && pairedResult) {
      return (
        <ClipperPairedSuccessCard
          onBackToWorkspace={() => void navigate({ to: "/daily" })}
          pairedResult={pairedResult}
          spacesCount={spaces.length}
        />
      );
    }
    if (pairPhase === "manual" && pairedResult) {
      return (
        <ClipperManualPairCard
          onBackToWorkspace={() => void navigate({ to: "/daily" })}
          onRegenerate={() => {
            setPairedResult(null);
            setPairPhase("form");
          }}
          pairedResult={pairedResult}
        />
      );
    }
    return (
      <ClipperPairForm
        availableTags={availableTags}
        customScope={customScope}
        form={form}
        loading={pairMutation.isPending || pairPhase === "verifying"}
        onCancel={() => void navigate({ to: "/daily" })}
        onChangeCustomScope={setCustomScope}
        onSubmit={(values) => pairMutation.mutate(values)}
        scopeMode={scopeMode}
        spaces={spaces}
        submitButtonLabel={submitButtonLabel}
      />
    );
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-4 py-8 sm:px-6">
      <div className="flex items-center justify-between gap-2">
        <Button onClick={() => void navigate({ to: "/settings/$section", params: { section: "tokens" } })} size="sm" variant="ghost">
          <ArrowLeftIcon className="size-3.5" />
          <span>{t("clipper.webPairBackToSettings")}</span>
        </Button>
        {nonce ? (
          <Badge size="sm" variant="outline">
            <PlugCircleIcon className="size-3" />
            <span>{t("clipper.webPairBrowserHandshakeBadge")}</span>
          </Badge>
        ) : null}
      </div>

      <Card>
        <CardHeader className="gap-2">
          <div className="flex items-center gap-3">
            <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <ScissorsIcon className="size-4.5" />
            </span>
            <div className="flex flex-col gap-0.5">
              <CardTitle className="text-base">{t("clipper.webPairTitle")}</CardTitle>
              <CardDescription>{t("clipper.webPairSubtitle")}</CardDescription>
            </div>
          </div>
        </CardHeader>
        {renderCardBody()}
      </Card>
    </div>
  );
}
