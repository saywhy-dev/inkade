import { zodResolver } from "@hookform/resolvers/zod";
import {
  CORE_ENTITY_TYPES,
  DEFAULT_SERVER_URL,
  normalizeBaseUrl,
  todayLocalDateString,
  type EntityType,
  type TokenScope,
  TOKEN_PERMISSIONS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeMutation, useInkadeSpaces } from "@inkade/client-runtime";
import { Badge, Button, Card, CardDescription, CardHeader, CardTitle } from "@inkade/ui";
import { ArrowLeftIcon, PlugIcon, ScissorsIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { aggregateTagCounts, useActiveWorkspaceDocuments } from "../components/shell/workspace-documents.ts";
import { inkadeNotifier } from "../features/shell/notifier.ts";
import { getApiBaseUrl } from "../lib/api.ts";
import { resolveWebAppBaseUrl } from "../lib/public-urls.ts";
import {
  ClipperManualPairCard,
  ClipperPairedSuccessCard,
  ClipperPairForm,
  type ClipperPairFormValues,
  type PairedExtensionResult,
} from "./clipper/ClipperPairCards.tsx";
import { toMutableTokenScope } from "./settings/tokens/token-scope-utils.ts";

export interface ClipperPairPageProps {
  readonly nonce?: string | undefined;
  readonly initialServerUrl?: string | undefined;
}

interface ExtensionAckResult {
  readonly ok: boolean;
  readonly timedOut?: boolean | undefined;
  readonly error?: string | undefined;
  readonly tokenName?: string | undefined;
  readonly spacesCount?: number | undefined;
}

const CLIPPER_ALLOWED_ENTITY_TYPES: readonly EntityType[] = [
  CORE_ENTITY_TYPES.byKey.Space,
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.OutlineNode,
  CORE_ENTITY_TYPES.byKey.EntityComment,
  CORE_ENTITY_TYPES.byKey.EntityTag,
  CORE_ENTITY_TYPES.byKey.ObjectBlob,
  CORE_ENTITY_TYPES.byKey.AttachmentMeta,
];

const CLIPPER_ALLOWED_ENTITY_TYPE_SET = new Set<string>(CLIPPER_ALLOWED_ENTITY_TYPES);

const RECOMMENDED_CLIPPER_SCOPE: TokenScope = {
  permission: TOKEN_PERMISSIONS.byKey.Write,
  spaceIds: "*",
  includeDescendants: true,
  allowedEntityTypes: [...CLIPPER_ALLOWED_ENTITY_TYPES],
  denyHardDelete: true,
  allowGovernanceMutation: false,
};

/**
 * Enforces the clip-only security ceiling on both recommended and custom pairing scopes:
 * write-only (never admin), hard-delete denied, governance mutation disabled, and entity types
 * strictly bounded to the clipper allowlist.
 */
function clampClipperScope(scope: TokenScope): TokenScope {
  const rawTypes = scope.allowedEntityTypes;
  const boundedTypes =
    rawTypes === undefined || rawTypes.includes("*") || rawTypes.includes("custom:*")
      ? [...CLIPPER_ALLOWED_ENTITY_TYPES]
      : rawTypes.filter((entry) => CLIPPER_ALLOWED_ENTITY_TYPE_SET.has(entry));
  return {
    ...scope,
    permission: TOKEN_PERMISSIONS.byKey.Write,
    denyHardDelete: true,
    allowGovernanceMutation: false,
    allowedEntityTypes: boundedTypes,
  };
}

type ClipperPairPhase = "form" | "verifying" | "paired" | "timeout" | "manual";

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
      if (pendingAckCleanupRef.current === cancelOnUnmount) pendingAckCleanupRef.current = null;
      resolve(res);
    };
    const timer = window.setTimeout(
      () => finish({ ok: false, timedOut: true, error: timeoutErrorMessage }),
      4000,
    );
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

function useClipperPairMutation(params: {
  readonly activeScope: TokenScope;
  readonly nonce: string | undefined;
  readonly mountedRef: React.MutableRefObject<boolean>;
  readonly pendingAckCleanupRef: React.MutableRefObject<(() => void) | null>;
  readonly setPairPhase: React.Dispatch<React.SetStateAction<ClipperPairPhase>>;
  readonly setPairedResult: React.Dispatch<React.SetStateAction<PairedExtensionResult | null>>;
}) {
  const { activeScope, nonce, mountedRef, pendingAckCleanupRef, setPairPhase, setPairedResult } = params;
  const { t } = useInkadeTranslation();

  return useInkadeMutation(
    {
      mutationFn: async (client, values: ClipperPairFormValues) => {
        const cleanName =
          values.tokenName.trim() ||
          t("clipper.webPairDefaultTokenName", { date: todayLocalDateString() });
        const cleanServer = normalizeBaseUrl(values.serverUrl) || getApiBaseUrl();
        const created = await client.tokens.create({
          name: cleanName,
          scope: toMutableTokenScope(activeScope),
        });
        return { created, cleanServer };
      },
      onSuccessInvalidate: ({ queryClient }) => inkadeInvalidations.tokenChanged(queryClient),
    },
    {
      onSuccess: async ({ created, cleanServer }) => {
        if (!nonce) {
          if (!mountedRef.current) return;
          setPairedResult({
            tokenId: created.token.id,
            rawToken: created.rawToken,
            tokenName: created.token.name,
            serverUrl: cleanServer,
          });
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
            webAppUrl: resolveWebAppBaseUrl(),
            token: created.rawToken,
            tokenName: created.token.name,
          },
          timeoutErrorMessage: t("clipper.webPairAckTimeout"),
          pendingAckCleanupRef,
        });
        if (!mountedRef.current) return;
        setPairedResult({
          tokenId: created.token.id,
          rawToken: created.rawToken,
          tokenName: ack.tokenName || created.token.name,
          serverUrl: cleanServer,
          spacesCount: ack.spacesCount,
          handshakeError: ack.ok ? undefined : ack.error,
        });
        if (ack.ok) {
          setPairPhase("paired");
          inkadeNotifier.success(t("clipper.webPairSuccessToast"), created.token.name);
        } else if (ack.timedOut) {
          setPairPhase("timeout");
        } else {
          setPairPhase("manual");
        }
      },
      onError: (err) => inkadeNotifier.error(t("clipper.webPairFailedToast"), err),
    },
  );
}

function createClipperPairSchema(t: ReturnType<typeof useInkadeTranslation>["t"]) {
  return z.object({
    tokenName: z.string().trim().min(1, t("validation.required")),
    serverUrl: z
      .string()
      .trim()
      .refine((val) => /^https?:\/\//i.test(val), { message: t("validation.urlInvalid") }),
    scopeMode: z.enum(["recommended", "custom"]),
    denyHardDelete: z.boolean(),
  });
}

interface ClipperPairCardBodyProps {
  readonly pairPhase: ClipperPairPhase;
  readonly pairedResult: PairedExtensionResult | null;
  readonly spaces: ReturnType<typeof useInkadeSpaces>["data"];
  readonly availableTags: readonly string[];
  readonly customScope: TokenScope;
  readonly form: ReturnType<typeof useForm<ClipperPairFormValues>>;
  readonly loading: boolean;
  readonly scopeMode: "recommended" | "custom";
  readonly submitButtonLabel: string;
  readonly onBackToWorkspace: () => void;
  readonly onRegenerate: () => void;
  readonly onRetryHandshake: () => void;
  readonly onChangeCustomScope: (scope: TokenScope) => void;
  readonly onSubmit: (values: ClipperPairFormValues) => void;
}

function ClipperPairCardBody({
  pairPhase,
  pairedResult,
  spaces,
  availableTags,
  customScope,
  form,
  loading,
  scopeMode,
  submitButtonLabel,
  onBackToWorkspace,
  onRegenerate,
  onRetryHandshake,
  onChangeCustomScope,
  onSubmit,
}: ClipperPairCardBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const resolvedSpaces = spaces ?? [];
  if (pairPhase === "paired" && pairedResult) {
    return (
      <ClipperPairedSuccessCard
        onBackToWorkspace={onBackToWorkspace}
        pairedResult={pairedResult}
        spacesCount={resolvedSpaces.length}
      />
    );
  }
  if ((pairPhase === "manual" || pairPhase === "timeout") && pairedResult) {
    return (
      <div className="flex flex-col gap-2">
        {pairPhase === "timeout" ? (
          <div className="mx-6 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs">
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <strong className="font-semibold text-foreground">
                {t("clipper.webPairPhaseTimeout")}
              </strong>
              <span className="text-muted-foreground">{t("clipper.webPairPhaseTimeoutDesc")}</span>
            </div>
            <Button onClick={onRetryHandshake} size="sm" type="button" variant="outline">
              <PlugIcon className="size-3.5" />
              <span>{t("clipper.webPairRetryHandshakeBtn")}</span>
            </Button>
          </div>
        ) : null}
        <ClipperManualPairCard
          onBackToWorkspace={onBackToWorkspace}
          onRegenerate={onRegenerate}
          pairedResult={pairedResult}
        />
      </div>
    );
  }
  return (
    <ClipperPairForm
      allowedEntityTypes={CLIPPER_ALLOWED_ENTITY_TYPES}
      availableTags={availableTags}
      customScope={customScope}
      form={form}
      loading={loading}
      onCancel={onBackToWorkspace}
      onChangeCustomScope={onChangeCustomScope}
      onSubmit={onSubmit}
      scopeMode={scopeMode}
      spaces={resolvedSpaces}
      submitButtonLabel={submitButtonLabel}
    />
  );
}

function resolvePairPhaseLabel(
  pairPhase: ClipperPairPhase,
  pairedResult: PairedExtensionResult | null,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (pairPhase === "verifying") return t("clipper.webPairPhaseCreatedVerifying");
  if (pairPhase === "paired") return t("clipper.webPairPhasePaired");
  if (pairPhase === "timeout") return t("clipper.webPairPhaseTimeout");
  if (pairPhase === "manual" && pairedResult?.handshakeError) {
    return t("clipper.webPairPhaseError");
  }
  return t("clipper.webPairPhaseForm");
}

function resolvePairPhaseVariant(
  pairPhase: ClipperPairPhase,
): "success" | "warning" | "secondary" {
  if (pairPhase === "paired") return "success";
  if (pairPhase === "timeout") return "warning";
  return "secondary";
}

export function ClipperPairPage({
  nonce,
  initialServerUrl,
}: ClipperPairPageProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const client = useInkadeClient();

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

  const schema = useMemo(() => createClipperPairSchema(t), [t]);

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
  const [customScope, setCustomScope] = useState<TokenScope>(RECOMMENDED_CLIPPER_SCOPE);
  const [pairPhase, setPairPhase] = useState<ClipperPairPhase>("form");
  const [pairedResult, setPairedResult] = useState<PairedExtensionResult | null>(null);

  const handleChangeCustomScope = (next: TokenScope): void => {
    setCustomScope(clampClipperScope(next));
  };

  const activeScope: TokenScope = useMemo(
    () =>
      scopeMode === "recommended"
        ? RECOMMENDED_CLIPPER_SCOPE
        : clampClipperScope(customScope),
    [scopeMode, customScope],
  );

  const pairMutation = useClipperPairMutation({
    activeScope,
    nonce,
    mountedRef,
    pendingAckCleanupRef,
    setPairPhase,
    setPairedResult,
  });

  let submitButtonLabel = t("clipper.webPairGenerateBtn");
  if (pairPhase === "verifying") submitButtonLabel = t("clipper.webPairVerifyingBtn");
  else if (nonce) submitButtonLabel = t("clipper.webPairAuthorizeConnectBtn");

  const phaseLabel = resolvePairPhaseLabel(pairPhase, pairedResult, t);

  const backToWorkspace = () => void navigate({ to: "/daily" });

  const handleRetryHandshake = async (): Promise<void> => {
    if (!nonce || !pairedResult) return;
    setPairPhase("verifying");
    try {
      const ack = await waitForExtensionAck({
        targetNonce: nonce,
        payload: {
          type: "INKADE_CLIPPER_PAIRING_RESPONSE",
          nonce,
          serverUrl: pairedResult.serverUrl,
          webAppUrl: resolveWebAppBaseUrl(),
          token: pairedResult.rawToken,
          tokenName: pairedResult.tokenName,
        },
        timeoutErrorMessage: t("clipper.webPairAckTimeout"),
        pendingAckCleanupRef,
      });
      if (!mountedRef.current) return;
      setPairedResult({
        ...pairedResult,
        tokenName: ack.tokenName || pairedResult.tokenName,
        spacesCount: ack.spacesCount ?? pairedResult.spacesCount,
        handshakeError: ack.ok ? undefined : ack.error,
      });
      if (ack.ok) {
        setPairPhase("paired");
        inkadeNotifier.success(t("clipper.webPairSuccessToast"), pairedResult.tokenName);
      } else if (ack.timedOut) {
        setPairPhase("timeout");
      } else {
        setPairPhase("manual");
      }
    } catch (err) {
      if (mountedRef.current) setPairPhase("timeout");
      inkadeNotifier.error(t("clipper.webPairFailedToast"), err);
    }
  };

  const handleRegenerate = async (): Promise<void> => {
    if (pairedResult?.tokenId) {
      try {
        await client.tokens.revoke(pairedResult.tokenId);
      } catch (err) {
        inkadeNotifier.error(t("clipper.webPairRevokeOldTokenFailed"), err);
        return;
      }
    }
    setPairedResult(null);
    setPairPhase("form");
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
            <PlugIcon className="size-3" />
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
          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
            <Badge size="sm" variant={resolvePairPhaseVariant(pairPhase)}>
              {phaseLabel}
            </Badge>
            <span className="text-[11px] text-muted-foreground">{t("clipper.webPairScopedNote")}</span>
          </div>
        </CardHeader>
        <ClipperPairCardBody
          availableTags={availableTags}
          customScope={customScope}
          form={form}
          loading={pairMutation.isPending || pairPhase === "verifying"}
          onBackToWorkspace={backToWorkspace}
          onChangeCustomScope={handleChangeCustomScope}
          onRegenerate={() => void handleRegenerate()}
          onRetryHandshake={() => void handleRetryHandshake()}
          onSubmit={(values) => pairMutation.mutate(values)}
          pairPhase={pairPhase}
          pairedResult={pairedResult}
          scopeMode={scopeMode}
          spaces={spaces}
          submitButtonLabel={submitButtonLabel}
        />
      </Card>
    </div>
  );
}
