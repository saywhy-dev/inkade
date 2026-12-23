import { TOKEN_PERMISSIONS, type TokenPermission } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { KbdChordGroup, SettingsGroup, SettingsSectionHeader } from "@inkade/ui/composites";
import {
  Badge,
  Button,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  Input,
} from "@inkade/ui/primitives";
import { EyeIcon, EyeOffIcon, PlugIcon, SaveIcon, WifiIcon } from "@inkade/ui/icons";
import { useState, type FormEvent } from "react";
import { useWatch, type UseFormReturn } from "react-hook-form";
import type { ClipperConnectionInfo } from "../../core/connection.ts";
import { launchClipperPairingFlow } from "../shared/clipper-ui-helpers.ts";
import type { ConnectionFormValues } from "./useOptionsController.ts";

const PERMISSION_LABEL_KEYS: Readonly<Record<TokenPermission, "common.permissionRead" | "common.permissionAppend" | "common.permissionWrite" | "common.permissionAdmin">> = {
  [TOKEN_PERMISSIONS.byKey.Read]: "common.permissionRead",
  [TOKEN_PERMISSIONS.byKey.Append]: "common.permissionAppend",
  [TOKEN_PERMISSIONS.byKey.Write]: "common.permissionWrite",
  [TOKEN_PERMISSIONS.byKey.Admin]: "common.permissionAdmin",
};

export interface OptionsConnectionSectionProps {
  readonly form: UseFormReturn<ConnectionFormValues>;
  readonly connInfo: ClipperConnectionInfo | null;
  readonly testing: boolean;
  readonly probing: boolean;
  readonly onTestConnection: () => void;
  readonly onProbeLocalServer: () => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

export function OptionsConnectionSection({
  form,
  connInfo,
  testing,
  probing,
  onTestConnection,
  onProbeLocalServer,
  onSubmit,
}: OptionsConnectionSectionProps) {
  const { t } = useInkadeTranslation();
  const [showToken, setShowToken] = useState(false);
  const watchedServerUrl = useWatch({ control: form.control, name: "serverUrl" });
  const watchedWebAppUrl = useWatch({ control: form.control, name: "webAppUrl" });
  const watchedToken = useWatch({ control: form.control, name: "token" });

  return (
    <div className="flex flex-col gap-5">
      <SettingsSectionHeader
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {form.formState.isDirty ? (
              <Badge size="sm" variant="warning">
                {t("clipper.unsavedChangesBadge")}
              </Badge>
            ) : null}
            <Button
              disabled={probing}
              onClick={onProbeLocalServer}
              size="xs"
              type="button"
              variant="outline"
            >
              <WifiIcon className="size-3" />
              <span>{probing ? t("clipper.probingLocal") : t("clipper.probeLocalBtn")}</span>
            </Button>
            <Button
              onClick={() =>
                void launchClipperPairingFlow({
                  serverUrl: watchedServerUrl,
                  webAppUrl: watchedWebAppUrl,
                  probeLocal: true,
                })
              }
              size="xs"
              type="button"
              variant="outline"
            >
              <PlugIcon className="size-3" />
              <span>{t("clipper.oneClickPairBtn")}</span>
            </Button>
          </div>
        }
        description={t("clipper.setupPromptDesc")}
        title={t("clipper.optionsSectionConnection")}
      />

      <SettingsGroup className="flex flex-col gap-3 p-4 sm:p-5">
        <p className="m-0 text-xs text-muted-foreground">
          {t("clipper.connectionPrimaryPairHint")}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            onClick={() =>
              void launchClipperPairingFlow({
                serverUrl: watchedServerUrl,
                webAppUrl: watchedWebAppUrl,
                probeLocal: true,
              })
            }
            size="sm"
            type="button"
          >
            <PlugIcon className="size-3.5" />
            <span>{t("clipper.oneClickPairBtn")}</span>
          </Button>
          <Button
            disabled={probing}
            onClick={onProbeLocalServer}
            size="sm"
            type="button"
            variant="outline"
          >
            <WifiIcon className="size-3.5" />
            <span>{probing ? t("clipper.probingLocal") : t("clipper.probeLocalBtn")}</span>
          </Button>
          {connInfo ? (
            <Badge
              data-testid="connection-save-state-badge"
              size="sm"
              variant={form.formState.isDirty ? "warning" : "success"}
            >
              {form.formState.isDirty
                ? t("clipper.connectionTestPassedUnsaved")
                : t("clipper.connectionSavedAndConnected")}
            </Badge>
          ) : null}
        </div>
        {connInfo && form.formState.isDirty ? (
          <p className="m-0 text-[11px] text-warning-text">
            {t("clipper.connectionTestPassedUnsavedDesc")}
          </p>
        ) : null}
      </SettingsGroup>

      <SettingsGroup className="p-4 sm:p-5">
        <h3 className="m-0 mb-3 text-xs font-semibold text-muted-foreground">
          {t("clipper.connectionManualAdvancedHeading")}
        </h3>
        <form className="flex flex-col gap-3.5" noValidate onSubmit={onSubmit}>
          <Form {...form}>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="serverUrl"
                render={({ field }) => (
                  <FormItem className="w-full min-w-0">
                    <FormLabel className="text-xs text-muted-foreground" htmlFor="opt-server">
                      {t("clipper.serverUrlLabel")}
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        className="w-full"
                        id="opt-server"
                        placeholder={t("clipper.serverUrlPlaceholder")}
                        size="sm"
                        type="url"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <FormField
                control={form.control}
                name="webAppUrl"
                render={({ field }) => (
                  <FormItem className="w-full min-w-0">
                    <FormLabel className="text-xs text-muted-foreground" htmlFor="opt-webapp">
                      {t("clipper.webAppUrlLabel")}
                    </FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        className="w-full"
                        id="opt-webapp"
                        placeholder={t("clipper.webAppUrlPlaceholder")}
                        size="sm"
                        type="url"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <FormField
              control={form.control}
              name="token"
              render={({ field }) => (
                <FormItem className="w-full min-w-0">
                  <FormLabel className="text-xs text-muted-foreground" htmlFor="opt-token">
                    {t("clipper.tokenLabel")}
                  </FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      className="w-full"
                      endAddon={
                        <Button
                          aria-label={t("clipper.toggleSecretVisibility")}
                          className="size-5 rounded-full p-0 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground sm:size-5"
                          onClick={() => setShowToken((v) => !v)}
                          size="icon-xs"
                          type="button"
                          variant="ghost"
                        >
                          {showToken ? (
                            <EyeOffIcon className="size-3.5" />
                          ) : (
                            <EyeIcon className="size-3.5" />
                          )}
                        </Button>
                      }
                      id="opt-token"
                      placeholder={t("clipper.tokenPlaceholder")}
                      size="sm"
                      type={showToken ? "text" : "password"}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {connInfo ? (
              <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/45 px-3 py-2 text-xs text-muted-foreground tabular-nums">
                <strong className="text-foreground">
                  {t("clipper.scopePermissionsHeading")}:
                </strong>
                <Badge size="sm" variant="secondary">
                  {t(PERMISSION_LABEL_KEYS[connInfo.scopeSummary.permission])}
                </Badge>
                <span>
                  {t("clipper.optionsConnectedSpacesCount", {
                    count: connInfo.visibleSpaces.length,
                  })}
                </span>
                {connInfo.scopeSummary.denyHardDelete ? (
                  <Badge size="sm" variant="outline">
                    {t("scope.noHardDeleteBadge")}
                  </Badge>
                ) : null}
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                disabled={testing || !watchedServerUrl.trim() || !watchedToken.trim()}
                onClick={onTestConnection}
                size="sm"
                type="button"
                variant="outline"
              >
                <PlugIcon className="size-3.5" />
                <span>
                  {testing ? t("clipper.testingConnection") : t("clipper.testConnectionBtn")}
                </span>
              </Button>
              <Button className="flex-1" size="sm" type="submit">
                <SaveIcon className="size-3.5" />
                <span>{t("clipper.saveSettingsBtn")}</span>
                <KbdChordGroup chord="⌘+S" size="sm" />
              </Button>
            </div>
          </Form>
        </form>
      </SettingsGroup>
    </div>
  );
}
