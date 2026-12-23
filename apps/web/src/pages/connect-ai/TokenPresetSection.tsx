import {
  CONNECT_PRESET_IDS,
  CONNECT_PRESET_TEMPLATES,
  type ConnectHostKind,
  type ConnectPresetId,
  type ConnectPresetTemplate,
  type CreateApiTokenInput,
  type Space,
  type SpaceId,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCreateTokenMutation } from "@inkade/client-runtime";
import {
  Badge,
  Button,
  Checkbox,
  ConfirmActionDialog,
  CopyButton,
  HostBrandIcon,
  InlineCallout,
  MonoPreviewBlock,
  SettingRow,
  SettingsGroup,
  cn,
} from "@inkade/ui";
import { CheckCircleIcon, InfoCircleIcon, ShieldCheckIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { TokenRevealDialog } from "../settings/tokens/TokenRevealDialog.tsx";
import {
  ConnectHostSelector,
  TokenPresetCustomizePanel,
} from "./TokenPresetCustomizePanel.tsx";
import {
  DEFAULT_CONNECT_SERVER_ALIAS,
  PRESET_TOKEN_SPACE_SELECTION_REQUIRED,
} from "./connect-ai-constants.ts";

export interface TokenPresetSectionProps {
  readonly hostKinds: readonly ConnectHostKind[];
  readonly hostLabelMap: Readonly<Record<ConnectHostKind, string>>;
  readonly selectedHost: ConnectHostKind;
  readonly onSelectHost: (host: ConnectHostKind) => void;
  readonly serverAlias: string;
  readonly onServerAliasChange: (alias: string) => void;
  readonly snippetText: string;
  readonly spaces: readonly Space[];
  readonly isAdmin: boolean;
  readonly issuedSecret: string;
  readonly manualToken: string;
  readonly configCopied?: boolean | undefined;
  readonly hasHandshakeOnline?: boolean | undefined;
  readonly hasVerifiedWrite?: boolean | undefined;
  readonly onConfigCopied?: (() => void) | undefined;
  readonly onConfigCopiedChange?: ((copied: boolean) => void) | undefined;
  readonly onIssuedSecretChange: (secret: string) => void;
  readonly onManualTokenChange: (token: string) => void;
  readonly onUnconfirmedSecretChange?: ((hasUnconfirmed: boolean) => void) | undefined;
}

function resolvePresetDefaultSpaceIds(
  tmpl: Pick<ConnectPresetTemplate, "defaultSpaceSlugs"> | undefined,
  spaces: readonly Space[],
): readonly SpaceId[] {
  if (!tmpl || tmpl.defaultSpaceSlugs === "*") return [];
  const targetSlugs = new Set(tmpl.defaultSpaceSlugs);
  return spaces.filter((space) => targetSlugs.has(space.slug)).map((space) => space.id);
}

export function buildPresetTokenInput(
  tmpl: ConnectPresetTemplate,
  presetSpaceIds: readonly SpaceId[],
  options?: { readonly allowFullWorkspace?: boolean | undefined },
): CreateApiTokenInput {
  let resolvedSpaceIds: "*" | SpaceId[];
  if (options?.allowFullWorkspace) {
    resolvedSpaceIds = "*";
  } else if (presetSpaceIds.length > 0) {
    resolvedSpaceIds = [...presetSpaceIds];
  } else if (tmpl.defaultSpaceSlugs === "*" && !tmpl.requiresSpaceSelection) {
    resolvedSpaceIds = "*";
  } else {
    throw new Error(PRESET_TOKEN_SPACE_SELECTION_REQUIRED);
  }
  const scope: TokenScope = { ...tmpl.scopeTemplate, spaceIds: resolvedSpaceIds, denyHardDelete: true };
  return {
    name: `${tmpl.defaultTokenName} (${formatTimestamp(new Date().toISOString(), { variant: "month-day" })})`,
    scope,
  };
}

function TokenPresetGrid({
  selectedPresetId,
  onSelectPreset,
}: {
  readonly selectedPresetId: ConnectPresetId | null;
  readonly onSelectPreset: (presetId: ConnectPresetId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const presetCopyMap: Readonly<
    Record<ConnectPresetId, { readonly title: string; readonly desc: string; readonly badge: string }>
  > = {
    daily_partner: {
      title: t("connect.presets.daily_partner.title"),
      desc: t("connect.presets.daily_partner.desc"),
      badge: t("connect.presets.daily_partner.badge"),
    },
    research_assistant: {
      title: t("connect.presets.research_assistant.title"),
      desc: t("connect.presets.research_assistant.desc"),
      badge: t("connect.presets.research_assistant.badge"),
    },
    silent_triage: {
      title: t("connect.presets.silent_triage.title"),
      desc: t("connect.presets.silent_triage.desc"),
      badge: t("connect.presets.silent_triage.badge"),
    },
    readonly_oracle: {
      title: t("connect.presets.readonly_oracle.title"),
      desc: t("connect.presets.readonly_oracle.desc"),
      badge: t("connect.presets.readonly_oracle.badge"),
    },
  };

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-testid="connect-preset-grid">
      {CONNECT_PRESET_TEMPLATES.map((preset) => {
        const active = selectedPresetId === preset.id;
        return (
          <button
            aria-pressed={active}
            className={cn(
              "flex cursor-pointer flex-col items-start justify-between gap-2.5 rounded-xl border p-3.5 text-left transition-[border-color,background-color,box-shadow] duration-[var(--duration-micro)]",
              active
                ? "border-primary bg-primary/[0.06] ring-1 ring-primary/25"
                : "border-border/80 bg-background/70 hover:border-foreground/20 hover:bg-background",
            )}
            key={preset.id}
            onClick={() => onSelectPreset(preset.id)}
            type="button"
          >
            <div className="flex w-full flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-foreground">
                  {presetCopyMap[preset.id].title}
                </span>
                {active ? <CheckCircleIcon className="size-3.5 shrink-0 text-primary" /> : null}
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {presetCopyMap[preset.id].desc}
              </p>
            </div>
            <span
              className={cn(
                "font-mono text-[11px]",
                active ? "font-medium text-primary" : "text-muted-foreground",
              )}
            >
              {presetCopyMap[preset.id].badge}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ConnectionProgressStrip({
  configGenerated,
  configCopied,
  handshakeOnline,
  writeVerified,
}: {
  readonly configGenerated: boolean;
  readonly configCopied: boolean;
  readonly handshakeOnline: boolean;
  readonly writeVerified: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const steps = [
    { id: "config_generated", label: t("connect.connectionStateGenerated"), done: configGenerated },
    { id: "config_copied", label: t("connect.connectionStateCopied"), done: configCopied },
    { id: "handshake_online", label: t("connect.connectionStateHandshake"), done: handshakeOnline },
    { id: "write_verified", label: t("connect.connectionStateWriteVerified"), done: writeVerified },
  ] as const;

  return (
    <div
      className="flex flex-col gap-2 rounded-xl border border-border/70 bg-muted/25 px-3.5 py-3"
      data-testid="connect-four-state-progress"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">{t("connect.connectionStatesTitle")}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {steps.map((step, index) => (
            <Badge
              data-state={step.done ? "done" : "pending"}
              data-testid={`connect-state-${step.id}`}
              key={step.id}
              size="sm"
              variant={step.done ? "success" : "outline"}
            >
              {`${index + 1}. ${step.label}`}
            </Badge>
          ))}
        </div>
      </div>
      {!handshakeOnline ? (
        <p className="text-[11px] text-muted-foreground" data-testid="connect-not-yet-connected-note">
          {t("connect.connectionNotYetConnectedNote")}
        </p>
      ) : null}
    </div>
  );
}

function TokenPresetSnippetOutput({
  issuedSecret,
  secretSavedConfirmed,
  onSecretSavedConfirmedChange,
  snippetText,
  selectedHost,
  hostLabel,
  onConfigCopied,
}: {
  readonly issuedSecret: string;
  readonly secretSavedConfirmed: boolean;
  readonly onSecretSavedConfirmedChange: (confirmed: boolean) => void;
  readonly snippetText: string;
  readonly selectedHost: ConnectHostKind;
  readonly hostLabel: string;
  readonly onConfigCopied?: (() => void) | undefined;
  readonly onConfigCopiedChange?: ((copied: boolean) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-3">
      {issuedSecret ? (
        <div className="flex flex-col gap-2 rounded-xl border border-success-border bg-success-subtle px-3.5 py-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium text-success-text">{t("connect.newTokenSecretHint")}</span>
              <code className="truncate font-mono text-[11px] text-foreground">{issuedSecret}</code>
            </div>
            <CopyButton
              copiedLabel={t("connect.copiedTokenToast")}
              label={t("connect.copyTokenBtn")}
              showLabel
              size="xs"
              value={issuedSecret}
              variant="outline"
            />
          </div>
          <label className="flex cursor-pointer items-center gap-2 border-t border-success-border/60 pt-2 text-[11px] text-foreground">
            <Checkbox
              checked={secretSavedConfirmed}
              data-testid="connect-secret-saved-confirm"
              onCheckedChange={(checked) => onSecretSavedConfirmedChange(Boolean(checked))}
            />
            <span>{t("settings.tokenCopyConfirmCheckbox")}</span>
          </label>
        </div>
      ) : null}

      <MonoPreviewBlock
        content={snippetText}
        copiedLabel={t("connect.copiedConfigToast", { host: hostLabel })}
        copyLabel={t("connect.copyConfigBtn")}
        onCopy={() => onConfigCopied?.()}
        title={
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium text-muted-foreground">
            <HostBrandIcon className="size-3.5 shrink-0" kind={selectedHost} variant="color" />
            <span>{hostLabel}</span>
          </span>
        }
        wrap
      />

      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <ShieldCheckIcon className="size-3.5 shrink-0 text-muted-foreground/80" />
        <span>{t("connect.quietGuardrailFooter")}</span>
      </p>
    </div>
  );
}

function TokenPresetActionControl({
  isAdmin,
  selectedPreset,
  spaceSelectionMissing,
  issuedSecret,
  isPending,
  onGenerate,
}: {
  readonly isAdmin: boolean;
  readonly selectedPreset: (typeof CONNECT_PRESET_TEMPLATES)[number] | undefined;
  readonly spaceSelectionMissing: boolean;
  readonly issuedSecret: string;
  readonly isPending: boolean;
  readonly onGenerate: (preset: (typeof CONNECT_PRESET_TEMPLATES)[number]) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (!isAdmin) {
    return <span className="text-xs text-warning-text">{t("connect.adminRequiredNote")}</span>;
  }
  let label = t("connect.generatePresetAction");
  if (isPending) label = t("connect.generatingAction");
  else if (issuedSecret) label = t("connect.regeneratePresetAction");
  return (
    <Button
      disabled={!selectedPreset || spaceSelectionMissing}
      loading={isPending}
      onClick={() => {
        if (selectedPreset && !spaceSelectionMissing) onGenerate(selectedPreset);
      }}
      size="sm"
    >
      <span>{label}</span>
    </Button>
  );
}

type PendingResetAction =
  | { readonly kind: "preset"; readonly presetId: ConnectPresetId }
  | { readonly kind: "host"; readonly host: ConnectHostKind }
  | { readonly kind: "regenerate"; readonly preset: ConnectPresetTemplate }
  | null;

function useTokenPresetState({
  spaces,
  selectedHost,
  onSelectHost,
  issuedSecret,
  onIssuedSecretChange,
  onManualTokenChange,
  onConfigCopiedChange,
  onUnconfirmedSecretChange,
}: {
  readonly spaces: readonly Space[];
  readonly selectedHost: ConnectHostKind;
  readonly onSelectHost: (host: ConnectHostKind) => void;
  readonly issuedSecret: string;
  readonly onIssuedSecretChange: (secret: string) => void;
  readonly onManualTokenChange: (token: string) => void;
  readonly onConfigCopiedChange?: ((copied: boolean) => void) | undefined;
  readonly onUnconfirmedSecretChange?: ((hasUnconfirmed: boolean) => void) | undefined;
}) {
  const { t } = useInkadeTranslation();
  const [selectedPresetId, setSelectedPresetId] = useState<ConnectPresetId | null>(null);
  const [customSpaceSelection, setCustomSpaceSelection] = useState<{
    readonly presetId: ConnectPresetId;
    readonly spaceIds: readonly SpaceId[];
  } | null>(null);
  const [fullWorkspaceOptIn, setFullWorkspaceOptIn] = useState(false);
  const [fullWorkspaceConfirmed, setFullWorkspaceConfirmed] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [confirmedSecret, setConfirmedSecret] = useState<string | null>(null);
  const [revealedToken, setRevealedToken] = useState<{
    readonly rawToken: string;
    readonly name: string;
  } | null>(null);
  const [pendingResetAction, setPendingResetAction] = useState<PendingResetAction>(null);

  const secretSavedConfirmed = Boolean(issuedSecret) && confirmedSecret === issuedSecret;
  const hasUnconfirmedSecret =
    (Boolean(issuedSecret) && !secretSavedConfirmed) || revealedToken !== null;

  useEffect(() => {
    if (!issuedSecret) {
      setRevealedToken(null);
      setConfirmedSecret(null);
    }
  }, [issuedSecret]);

  useEffect(() => {
    onUnconfirmedSecretChange?.(hasUnconfirmedSecret);
  }, [hasUnconfirmedSecret, onUnconfirmedSecretChange]);

  useEffect(
    () => () => {
      onUnconfirmedSecretChange?.(false);
    },
    [onUnconfirmedSecretChange],
  );

  useEffect(() => {
    if (!hasUnconfirmedSecret || typeof window === "undefined") return;
    const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [hasUnconfirmedSecret]);

  const selectedPreset = useMemo(
    () =>
      selectedPresetId
        ? CONNECT_PRESET_TEMPLATES.find((p) => p.id === selectedPresetId)
        : undefined,
    [selectedPresetId],
  );

  const presetSpaceIds = useMemo(() => {
    if (!selectedPresetId) return [];
    if (customSpaceSelection && customSpaceSelection.presetId === selectedPresetId) {
      return customSpaceSelection.spaceIds;
    }
    return resolvePresetDefaultSpaceIds(selectedPreset, spaces);
  }, [customSpaceSelection, selectedPreset, selectedPresetId, spaces]);

  const resetIssuedMaterial = (): void => {
    setConfirmedSecret(null);
    setRevealedToken(null);
    onIssuedSecretChange("");
    onManualTokenChange("");
    onConfigCopiedChange?.(false);
  };

  const applySelectPreset = (presetId: ConnectPresetId): void => {
    resetIssuedMaterial();
    setSelectedPresetId(presetId);
    setCustomSpaceSelection(null);
    setFullWorkspaceOptIn(false);
    setFullWorkspaceConfirmed(false);
    const tmpl = CONNECT_PRESET_TEMPLATES.find((p) => p.id === presetId);
    const materialized = resolvePresetDefaultSpaceIds(tmpl, spaces);
    if (
      tmpl?.requiresSpaceSelection ||
      (tmpl && tmpl.defaultSpaceSlugs !== "*" && materialized.length === 0)
    ) {
      setCustomizeOpen(true);
    }
  };

  const applySelectHost = (host: ConnectHostKind): void => {
    resetIssuedMaterial();
    onSelectHost(host);
  };

  const handleSelectPreset = (presetId: ConnectPresetId): void => {
    if (presetId === selectedPresetId) return;
    if (hasUnconfirmedSecret) {
      setPendingResetAction({ kind: "preset", presetId });
      return;
    }
    applySelectPreset(presetId);
  };

  const handleSelectHost = (host: ConnectHostKind): void => {
    if (host === selectedHost) return;
    if (hasUnconfirmedSecret) {
      setPendingResetAction({ kind: "host", host });
      return;
    }
    applySelectHost(host);
  };

  const allowAllSpaces =
    selectedPreset?.defaultSpaceSlugs === "*" && !selectedPreset.requiresSpaceSelection;
  const canOptInFullWorkspace = Boolean(selectedPreset && selectedPreset.requiresSpaceSelection);
  const fullWorkspaceReady = fullWorkspaceOptIn && fullWorkspaceConfirmed;
  const spaceSelectionMissing = Boolean(
    selectedPreset &&
      !allowAllSpaces &&
      presetSpaceIds.length === 0 &&
      !fullWorkspaceReady,
  );

  const generateTokenMutation = useCreateTokenMutation({
    onSuccess: (created) => {
      setConfirmedSecret(null);
      setRevealedToken({ rawToken: created.rawToken, name: created.token.name });
      onIssuedSecretChange(created.rawToken);
      onManualTokenChange(created.rawToken);
      inkadeNotifier.success(t("connect.tokenGeneratedToast", { name: created.token.name }));
    },
    onError: (err) => inkadeNotifier.error(t("connect.tokenGenerateFailedToast"), err),
  });

  const handleCloseRevealDialog = (): void => {
    if (revealedToken) {
      setConfirmedSecret(revealedToken.rawToken);
    }
    setRevealedToken(null);
  };

  const runGenerateToken = (preset: ConnectPresetTemplate): void => {
    try {
      generateTokenMutation.mutate(
        buildPresetTokenInput(preset, presetSpaceIds, {
          allowFullWorkspace: fullWorkspaceReady,
        }),
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === PRESET_TOKEN_SPACE_SELECTION_REQUIRED
      ) {
        inkadeNotifier.error(t("connect.spaceSelectionRequired"));
        return;
      }
      inkadeNotifier.error(t("connect.tokenGenerateFailedToast"), error);
    }
  };

  const handleGenerate = (preset: ConnectPresetTemplate): void => {
    if (hasUnconfirmedSecret) {
      setPendingResetAction({ kind: "regenerate", preset });
      return;
    }
    runGenerateToken(preset);
  };

  const handleConfirmPendingReset = (): void => {
    const action = pendingResetAction;
    setPendingResetAction(null);
    if (!action) return;
    if (action.kind === "preset") {
      applySelectPreset(action.presetId);
    } else if (action.kind === "host") {
      applySelectHost(action.host);
    } else {
      resetIssuedMaterial();
      runGenerateToken(action.preset);
    }
  };

  return {
    selectedPresetId,
    selectedPreset,
    presetSpaceIds,
    customSpaceSelection,
    setCustomSpaceSelection,
    fullWorkspaceOptIn,
    setFullWorkspaceOptIn,
    fullWorkspaceConfirmed,
    setFullWorkspaceConfirmed,
    customizeOpen,
    setCustomizeOpen,
    secretSavedConfirmed,
    setConfirmedSecret,
    revealedToken,
    handleCloseRevealDialog,
    pendingResetAction,
    setPendingResetAction,
    allowAllSpaces,
    canOptInFullWorkspace,
    spaceSelectionMissing,
    generateTokenMutation,
    handleSelectPreset,
    handleSelectHost,
    handleGenerate,
    handleConfirmPendingReset,
  };
}

export function TokenPresetSection({
  hostKinds,
  hostLabelMap,
  selectedHost,
  onSelectHost,
  serverAlias,
  onServerAliasChange,
  snippetText,
  spaces,
  isAdmin,
  issuedSecret,
  manualToken,
  configCopied = false,
  hasHandshakeOnline = false,
  hasVerifiedWrite = false,
  onConfigCopied,
  onConfigCopiedChange,
  onIssuedSecretChange,
  onManualTokenChange,
  onUnconfirmedSecretChange,
}: TokenPresetSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const state = useTokenPresetState({
    spaces,
    selectedHost,
    onSelectHost,
    issuedSecret,
    onIssuedSecretChange,
    onManualTokenChange,
    onConfigCopiedChange,
    onUnconfirmedSecretChange,
  });
  const {
    selectedPresetId,
    selectedPreset,
    presetSpaceIds,
    customSpaceSelection,
    setCustomSpaceSelection,
    fullWorkspaceOptIn,
    setFullWorkspaceOptIn,
    fullWorkspaceConfirmed,
    setFullWorkspaceConfirmed,
    customizeOpen,
    setCustomizeOpen,
    secretSavedConfirmed,
    setConfirmedSecret,
    revealedToken,
    handleCloseRevealDialog,
    pendingResetAction,
    setPendingResetAction,
    allowAllSpaces,
    canOptInFullWorkspace,
    spaceSelectionMissing,
    generateTokenMutation,
    handleSelectPreset,
    handleSelectHost,
    handleGenerate,
    handleConfirmPendingReset,
  } = state;

  const hasCustomOverrides =
    customSpaceSelection !== null ||
    fullWorkspaceOptIn ||
    serverAlias.trim() !== DEFAULT_CONNECT_SERVER_ALIAS ||
    (manualToken.trim() !== "" && manualToken !== issuedSecret);

  return (
    <SettingsGroup
      action={
        <TokenPresetActionControl
          isAdmin={isAdmin}
          isPending={generateTokenMutation.isPending}
          issuedSecret={issuedSecret}
          onGenerate={handleGenerate}
          selectedPreset={selectedPreset}
          spaceSelectionMissing={spaceSelectionMissing}
        />
      }
      description={t("settings.itemsMcpDesc")}
      title={t("settings.itemsMcpTitle")}
    >
      <SettingRow
        badge={<Badge size="sm" variant="secondary">{t("connect.tabs.quickConnect")}</Badge>}
        layout="vertical"
        title={t("connect.step1HostTitle")}
      >
        <ConnectHostSelector
          hostKinds={hostKinds}
          hostLabelMap={hostLabelMap}
          onSelectHost={handleSelectHost}
          selectedHost={selectedHost}
        />
      </SettingRow>

      <SettingRow
        description={t("connect.step2AccessDesc", { host: hostLabelMap[selectedHost] })}
        layout="vertical"
        title={t("connect.step2AccessTitle")}
      >
        <TokenPresetGrid onSelectPreset={handleSelectPreset} selectedPresetId={selectedPresetId} />
        {!selectedPreset ? (
          <p
            className="text-xs text-muted-foreground"
            data-testid="connect-select-preset-required"
          >
            {t("connect.selectPresetRequired")}
          </p>
        ) : null}
        {selectedPreset?.id === CONNECT_PRESET_IDS.byKey.ReadonlyOracle ? (
          <InlineCallout
            icon={<InfoCircleIcon />}
            testId="connect-readonly-disclosure"
            tone="info"
          >
            {t("connect.readonlyDisclosureNotice")}
          </InlineCallout>
        ) : null}
        <TokenPresetCustomizePanel
          allowAllSpaces={allowAllSpaces}
          canOptInFullWorkspace={canOptInFullWorkspace}
          fullWorkspaceConfirmed={fullWorkspaceConfirmed}
          fullWorkspaceOptIn={fullWorkspaceOptIn}
          hasCustomOverrides={hasCustomOverrides}
          manualToken={manualToken}
          onClearSpaces={() => {
            if (!selectedPresetId) return;
            setCustomSpaceSelection({ presetId: selectedPresetId, spaceIds: [] });
          }}
          onManualTokenChange={onManualTokenChange}
          onServerAliasChange={onServerAliasChange}
          onToggleFullWorkspaceConfirmed={setFullWorkspaceConfirmed}
          onToggleFullWorkspaceOptIn={(checked) => {
            setFullWorkspaceOptIn(checked);
            if (checked && selectedPresetId) {
              setCustomSpaceSelection({ presetId: selectedPresetId, spaceIds: [] });
            } else {
              setFullWorkspaceConfirmed(false);
            }
          }}
          onToggleOpen={() => setCustomizeOpen((prev) => !prev)}
          onToggleSpace={(spaceId) => {
            if (!selectedPresetId) return;
            setCustomSpaceSelection({
              presetId: selectedPresetId,
              spaceIds: presetSpaceIds.includes(spaceId)
                ? presetSpaceIds.filter((id) => id !== spaceId)
                : [...presetSpaceIds, spaceId],
            });
          }}
          open={customizeOpen || spaceSelectionMissing}
          presetSpaceIds={presetSpaceIds}
          serverAlias={serverAlias}
          spaceSelectionMissing={spaceSelectionMissing}
          spaces={spaces}
        />
        <ConnectionProgressStrip
          configCopied={Boolean(configCopied && issuedSecret)}
          configGenerated={Boolean(issuedSecret)}
          handshakeOnline={hasHandshakeOnline}
          writeVerified={hasVerifiedWrite}
        />
        <TokenPresetSnippetOutput
          hostLabel={hostLabelMap[selectedHost]}
          issuedSecret={issuedSecret}
          onConfigCopied={issuedSecret ? onConfigCopied : undefined}
          onSecretSavedConfirmedChange={(confirmed) =>
            setConfirmedSecret(confirmed ? issuedSecret : null)
          }
          secretSavedConfirmed={secretSavedConfirmed}
          selectedHost={selectedHost}
          snippetText={snippetText}
        />
      </SettingRow>
      <TokenRevealDialog
        onClose={handleCloseRevealDialog}
        onCopyConfig={onConfigCopied}
        revealedToken={revealedToken}
        snippetText={snippetText}
        snippetTitle={hostLabelMap[selectedHost]}
      />
      <ConfirmActionDialog
        confirmLabel={t("settings.discardUnconfirmedSecretConfirm")}
        description={t("settings.discardUnconfirmedSecretDesc")}
        destructive
        onConfirm={handleConfirmPendingReset}
        onOpenChange={(open) => {
          if (!open) setPendingResetAction(null);
        }}
        open={pendingResetAction !== null}
        testId="connect-discard-secret-dialog"
        title={t("settings.discardUnconfirmedSecretTitle")}
      />
    </SettingsGroup>
  );
}
