import type { ApiTokenId, Space, TokenScope } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  CardContent,
  CardFooter,
  CopyableField,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
  resolveUserFacingError,
  SegmentedControl,
  SegmentedControlItem,
  Separator,
  Switch,
} from "@inkade/ui";
import { CheckCircleIcon, KeyIcon, ShieldCheckIcon } from "@inkade/ui/icons";
import type React from "react";
import type { UseFormReturn } from "react-hook-form";
import { ScopeTreePicker } from "../../features/agents/ScopeTreePicker.tsx";

export interface PairedExtensionResult {
  readonly tokenId: ApiTokenId;
  readonly rawToken: string;
  readonly tokenName: string;
  readonly serverUrl: string;
  readonly spacesCount?: number | undefined;
  readonly handshakeError?: string | undefined;
}

export interface ClipperPairFormValues {
  readonly tokenName: string;
  readonly serverUrl: string;
  readonly scopeMode: "recommended" | "custom";
  readonly denyHardDelete: boolean;
}

export function ClipperPairedSuccessCard({
  pairedResult,
  spacesCount,
  onBackToWorkspace,
}: {
  readonly pairedResult: PairedExtensionResult;
  readonly spacesCount: number;
  readonly onBackToWorkspace: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-start gap-3 rounded-lg border border-success-border bg-success-subtle p-4 text-sm text-success-text">
          <CheckCircleIcon className="mt-0.5 size-4.5 shrink-0" />
          <div className="flex flex-col gap-1">
            <strong className="font-semibold">{t("clipper.webPairSuccessHeading")}</strong>
            <span className="text-xs opacity-90">
              {t("clipper.webPairSuccessDesc", {
                tokenName: pairedResult.tokenName,
                spacesCount: pairedResult.spacesCount ?? spacesCount,
              })}
            </span>
          </div>
        </div>
        <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground">
          <span>
            {t("clipper.serverUrlLabel")}
            {": "}
            <code className="font-mono text-foreground">{pairedResult.serverUrl}</code>
          </span>
          <span>{t("clipper.webPairCloseWindowHint")}</span>
        </div>
      </CardContent>
      <CardFooter className="justify-end gap-2">
        <Button onClick={onBackToWorkspace} size="sm">
          <span>{t("common.backToWorkspace")}</span>
        </Button>
      </CardFooter>
    </>
  );
}

export function ClipperManualPairCard({
  pairedResult,
  onRegenerate,
  onBackToWorkspace,
}: {
  readonly pairedResult: PairedExtensionResult;
  readonly onRegenerate: () => void;
  readonly onBackToWorkspace: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const ackTimeoutLabel = t("clipper.webPairAckTimeout");
  const rawHandshakeError = pairedResult.handshakeError;
  const resolvedHandshakeError =
    rawHandshakeError && rawHandshakeError !== ackTimeoutLabel
      ? resolveUserFacingError(rawHandshakeError)
      : null;
  const displayHandshakeError = rawHandshakeError
    ? resolvedHandshakeError
      ? resolvedHandshakeError.description
      : rawHandshakeError
    : null;
  return (
    <>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-1 rounded-lg border border-border bg-muted/45 p-3.5 text-xs">
          <strong className="text-sm font-semibold text-foreground">
            {displayHandshakeError
              ? t("clipper.webPairFallbackTitle")
              : t("clipper.webPairManualReadyTitle")}
          </strong>
          <span className="text-muted-foreground">
            {displayHandshakeError
              ? t("clipper.webPairFallbackDesc", { error: displayHandshakeError })
              : t("clipper.webPairManualReadyDesc")}
          </span>
          {resolvedHandshakeError?.technicalDetail ? (
            <details className="mt-1 text-[11px] text-muted-foreground">
              <summary className="cursor-pointer select-none">{t("common.errorTechnicalDetails")}</summary>
              <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono">
                {resolvedHandshakeError.technicalDetail}
              </pre>
            </details>
          ) : null}
        </div>
        <CopyableField label={t("clipper.serverUrlLabel")} value={pairedResult.serverUrl} />
        <CopyableField label={t("clipper.tokenLabel")} value={pairedResult.rawToken} />
      </CardContent>
      <CardFooter className="justify-between gap-2">
        <Button onClick={onRegenerate} size="sm" variant="outline">
          <span>{t("clipper.webPairRegenerateBtn")}</span>
        </Button>
        <Button onClick={onBackToWorkspace} size="sm">
          <span>{t("common.backToWorkspace")}</span>
        </Button>
      </CardFooter>
    </>
  );
}

export function ClipperPairForm({
  form,
  scopeMode,
  customScope,
  onChangeCustomScope,
  spaces,
  availableTags,
  loading,
  submitButtonLabel,
  onCancel,
  onSubmit,
}: {
  readonly form: UseFormReturn<ClipperPairFormValues>;
  readonly scopeMode: "recommended" | "custom";
  readonly customScope: TokenScope;
  readonly onChangeCustomScope: (next: TokenScope) => void;
  readonly spaces: readonly Space[];
  readonly availableTags: readonly string[];
  readonly loading: boolean;
  readonly submitButtonLabel: string;
  readonly onCancel: () => void;
  readonly onSubmit: (values: ClipperPairFormValues) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <form noValidate onSubmit={(e) => void form.handleSubmit(onSubmit)(e)}>
      <Form {...form}>
        <CardContent className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="tokenName"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("settings.tokenNameLabel")}</FormLabel>
                  <FormControl><Input size="sm" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="serverUrl"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t("clipper.serverUrlLabel")}</FormLabel>
                  <FormControl><Input size="sm" type="url" {...field} /></FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </div>

          <Separator />

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <ShieldCheckIcon className="size-3.5 text-muted-foreground" />
                <span>{t("clipper.webPairScopeTitle")}</span>
              </span>
              <SegmentedControl size="sm">
                <SegmentedControlItem onClick={() => form.setValue("scopeMode", "recommended")} pressed={scopeMode === "recommended"}>
                  {t("clipper.webPairScopeRecommended")}
                </SegmentedControlItem>
                <SegmentedControlItem onClick={() => form.setValue("scopeMode", "custom")} pressed={scopeMode === "custom"}>
                  {t("clipper.webPairScopeCustom")}
                </SegmentedControlItem>
              </SegmentedControl>
            </div>

            {scopeMode === "recommended" ? (
              <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-muted/35 p-3">
                <span className="text-xs text-muted-foreground">{t("clipper.webPairScopeRecommendedDesc")}</span>
                <FormField
                  control={form.control}
                  name="denyHardDelete"
                  render={({ field }) => (
                    <div className="flex items-center justify-between gap-3 pt-1">
                      <label className="cursor-pointer text-xs font-medium text-foreground" htmlFor="pair-deny-hard-delete">
                        {t("scope.noHardDeleteBadge")}
                      </label>
                      <Switch
                        checked={field.value}
                        id="pair-deny-hard-delete"
                        onCheckedChange={(checked) => field.onChange(Boolean(checked))}
                      />
                    </div>
                  )}
                />
              </div>
            ) : (
              <ScopeTreePicker
                availableTags={availableTags}
                onChange={onChangeCustomScope}
                spaces={spaces}
                value={customScope}
                variant="embedded"
              />
            )}
          </div>
        </CardContent>

        <CardFooter className="mt-2 justify-end gap-2">
          <Button onClick={onCancel} size="sm" type="button" variant="outline">{t("common.cancel")}</Button>
          <Button loading={loading} size="sm" type="submit">
            <KeyIcon className="size-3.5" />
            <span>{submitButtonLabel}</span>
          </Button>
        </CardFooter>
      </Form>
    </form>
  );
}
