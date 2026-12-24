import type { ShareLink } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocuments,
  useInkadeShareLinks,
  useRevokeShareLinkMutation,
  useSessionCapabilities,
} from "@inkade/client-runtime";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  CopyButton,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { ExternalLinkIcon, Link2Icon, MoreHorizontalIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { isShareLinkExpired } from "../../features/docs/share/ShareLinkRow.tsx";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { openExternalUrlWithHostFallback } from "../../features/shell/embed-host-bridge.ts";
import { useAppNavigation } from "../../features/shell/navigation.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getApiBaseUrl } from "../../lib/api.ts";
import { buildPublicShareUrl } from "../../lib/public-urls.ts";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "./SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";
import { PublicSitesSection } from "./share-links/PublicSitesSection.tsx";

interface ShareLinksListGroupProps {
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error?: unknown;
  readonly onRetry: () => void;
  readonly canManage: boolean;
  readonly links: readonly ShareLink[];
  readonly docTitleById: ReadonlyMap<string, string>;
  readonly baseUrl: string;
  readonly onRequestRevoke: (link: ShareLink) => void;
}

function ShareLinkStatusBadge({
  revoked,
  expired,
}: {
  readonly revoked: boolean;
  readonly expired: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (revoked) return <Badge size="sm" variant="error">{t("common.revoked")}</Badge>;
  if (expired) return <Badge size="sm" variant="warning">{t("settings.shareLinkExpired")}</Badge>;
  return <Badge size="sm" variant="success">{t("settings.shareLinkActive")}</Badge>;
}

function ShareLinksListGroup({
  isPending,
  isError,
  error,
  onRetry,
  canManage,
  links,
  docTitleById,
  baseUrl,
  onRequestRevoke,
}: ShareLinksListGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  if (isPending) return <SettingsGroupSkeleton rows={3} showGroupHeader variant="share" />;

  const sortedLinks = [...links].sort((a, b) => {
    const rank = (link: ShareLink): number => {
      if (link.revokedAt !== null) return 2;
      if (isShareLinkExpired(link)) return 1;
      return 0;
    };
    return rank(a) - rank(b);
  });
  const activeCount = sortedLinks.filter((link) => link.revokedAt === null && !isShareLinkExpired(link)).length;
  const inactiveCount = sortedLinks.length - activeCount;

  return (
    <SettingsGroup
      action={
        sortedLinks.length > 0 ? (
          <div className="flex items-center gap-1.5">
            <Badge size="sm" variant="success">
              {t("document.shareActiveCountBadge", { count: activeCount })}
            </Badge>
            {inactiveCount > 0 ? (
              <Badge size="sm" variant="outline">
                {t("document.shareInactiveCountBadge", { count: inactiveCount })}
              </Badge>
            ) : null}
          </div>
        ) : undefined
      }
      title={t("settings.shareLinksTitle")}
    >
      {!canManage && !isError ? (
        <SettingsReadOnlyNotice testId="share-links-panel-readonly-hint" />
      ) : null}
      <SettingsPanelStateShell
        emptyIcon={<Link2Icon className="size-4 shrink-0 text-muted-foreground/70" />}
        emptyLabel={t("settings.noShareLinks")}
        emptyTestId="share-links-panel-empty"
        error={error}
        errorTestId="share-links-panel-error"
        isEmpty={sortedLinks.length === 0}
        isError={isError}
        isPending={false}
        onRetry={onRetry}
      >
        {sortedLinks.map((link) => {
          const revoked = link.revokedAt !== null;
          const expired = !revoked && isShareLinkExpired(link);
          const docTitle = docTitleById.get(link.documentId) ?? t("settings.shareLinkUnknownDocument");
          const shareUrl = buildPublicShareUrl(baseUrl, link.token);

          let expirySummary = t("settings.shareLinkNeverExpires");
          if (revoked && link.revokedAt) {
            expirySummary = t("settings.shareLinkRevokedAt", {
              time: formatTimestamp(link.revokedAt, { variant: "local-full" }),
            });
          } else if (link.expiresAt) {
            expirySummary = t("settings.shareLinkExpiresAt", {
              time: formatTimestamp(link.expiresAt, { variant: "local-full" }),
            });
          }

          let invalidHint: string | null = null;
          if (revoked) {
            invalidHint = t("document.shareRevokedHint");
          } else if (expired) {
            invalidHint = t("document.shareExpiredHint");
          }

          return (
            <SettingRow
              badge={<ShareLinkStatusBadge expired={expired} revoked={revoked} />}
              className={revoked || expired ? "opacity-60" : undefined}
              description={
                <span className="flex flex-col gap-0.5">
                  <span className="font-mono text-[11px] tabular-nums">
                    {t("settings.createdAt", {
                      date: formatTimestamp(link.createdAt, { variant: "local-date" }),
                    })}
                    {" · "}
                    {expirySummary}
                  </span>
                  {invalidHint ? (
                    <span className="text-[11px] text-muted-foreground">
                      {invalidHint}
                    </span>
                  ) : null}
                </span>
              }
              key={link.id}
              title={
                <span className="inline-flex min-w-0 items-center gap-2">
                  <Link2Icon className="size-3.5 shrink-0 text-muted-foreground" />
                  <button
                    className="cursor-pointer truncate text-left text-sm font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                    data-testid={`share-link-doc-${link.documentId}`}
                    onClick={() => navigation.openSidePeek(link.documentId)}
                    type="button"
                  >
                    {docTitle}
                  </button>
                </span>
              }
            >
              {!revoked && (!expired || canManage) ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  {!expired ? (
                    <CopyButton
                      label={t("settings.copyShareUrl")}
                      showLabel
                      size="xs"
                      value={shareUrl}
                      variant="outline"
                    />
                  ) : null}
                  {canManage && expired ? (
                    <Button
                      aria-label={t("settings.revoke")}
                      className="text-muted-foreground hover:text-destructive-text"
                      onClick={() => onRequestRevoke(link)}
                      size="icon-xs"
                      title={t("settings.revoke")}
                      type="button"
                      variant="ghost"
                    >
                      <TrashIcon />
                    </Button>
                  ) : null}
                  {canManage && !expired ? (
                    <Menu>
                      <MenuTrigger
                        render={
                          <Button
                            aria-label={t("common.moreActions")}
                            size="icon-xs"
                            title={t("common.moreActions")}
                            variant="ghost"
                          />
                        }
                      >
                        <MoreHorizontalIcon />
                      </MenuTrigger>
                      <MenuPopup align="end">
                        <MenuItem onClick={() => openExternalUrlWithHostFallback(shareUrl)}>
                          <ExternalLinkIcon />
                          <span>{t("inspector.openSharePage")}</span>
                        </MenuItem>
                        <MenuSeparator />
                        <MenuItem onClick={() => onRequestRevoke(link)} variant="destructive">
                          <TrashIcon />
                          <span>{t("settings.revoke")}</span>
                        </MenuItem>
                      </MenuPopup>
                    </Menu>
                  ) : null}
                </div>
              ) : null}
            </SettingRow>
          );
        })}
      </SettingsPanelStateShell>
    </SettingsGroup>
  );
}

export function ShareLinksSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const capabilities = useSessionCapabilities();
  const canManageShares = !capabilities.isOperatorReadOnly;
  const [revokeTarget, setRevokeTarget] = useState<ShareLink | null>(null);

  const shareLinksQuery = useInkadeShareLinks();
  const docsQuery = useInkadeDocuments({ limit: 300 });

  const docTitleById = useMemo(
    () => new Map((docsQuery.data ?? []).map((doc) => [doc.id, doc.title])),
    [docsQuery.data],
  );
  const links = useMemo(() => shareLinksQuery.data ?? [], [shareLinksQuery.data]);

  const revokeMutation = useRevokeShareLinkMutation({
    onSuccess: () => {
      setRevokeTarget(null);
      inkadeNotifier.success(t("settings.shareLinkRevoked"));
    },
    onError: (err) => inkadeNotifier.error(t("settings.shareLinkRevokeFailed"), err),
  });

  const baseUrl = getApiBaseUrl();

  return (
    <div className="flex flex-col gap-6" data-setting-id="publishing-share-links">
      <SettingsSectionHeader
        description={t("settings.shareLinksDesc")}
        title={t("settings.shareLinksTitle")}
      />

      <ShareLinksListGroup
        baseUrl={baseUrl}
        canManage={canManageShares}
        docTitleById={docTitleById}
        error={shareLinksQuery.error}
        isError={shareLinksQuery.isError}
        isPending={shareLinksQuery.isPending}
        links={links}
        onRequestRevoke={setRevokeTarget}
        onRetry={() => {
          void shareLinksQuery.refetch();
        }}
      />

      <PublicSitesSection />

      <ConfirmActionDialog
        confirmLabel={t("settings.confirmRevoke")}
        description={t("settings.revokeShareConfirmDesc", {
          title: revokeTarget
            ? (docTitleById.get(revokeTarget.documentId) ?? t("settings.shareLinkUnknownDocument"))
            : "",
        })}
        destructive
        onConfirm={() => {
          if (revokeTarget) revokeMutation.mutate(revokeTarget.id);
        }}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        open={Boolean(revokeTarget)}
        pending={revokeMutation.isPending}
        title={t("settings.revokeShareConfirmTitle")}
      />
    </div>
  );
}
