import type { ShareLink } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInkadeDocuments,
  useInkadeShareLinks,
  useRevokeShareLinkMutation,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  CopyButton,
  DangerZone,
  SettingRow,
  SettingsEmptyCard,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { Link2Icon } from "@inkade/ui/icons";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { useMemo, useState } from "react";
import { isShareLinkExpired } from "../../features/docs/share/ShareLinkRow.tsx";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getApiBaseUrl } from "../../lib/api.ts";
import { buildPublicShareUrl } from "../../lib/public-urls.ts";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";
import { PublicSitesSection } from "./share-links/PublicSitesSection.tsx";

interface ShareLinksListGroupProps {
  readonly isPending: boolean;
  readonly links: readonly ShareLink[];
  readonly docTitleById: ReadonlyMap<string, string>;
  readonly baseUrl: string;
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
  links,
  docTitleById,
  baseUrl,
}: ShareLinksListGroupProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isPending) return <SettingsGroupSkeleton rows={3} variant="share" />;
  if (links.length === 0) return <SettingsEmptyCard title={t("settings.noShareLinks")} />;

  return (
    <SettingsGroup>
      {links.map((link) => {
        const revoked = link.revokedAt !== null;
        const expired = !revoked && isShareLinkExpired(link);
        const docTitle = docTitleById.get(link.documentId) ?? link.documentId;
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

        return (
          <div
            className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5 ${
              revoked || expired ? "opacity-60" : ""
            }`}
            key={link.id}
          >
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Link2Icon className="size-3.5 text-muted-foreground" />
                <Link
                  className="truncate text-sm font-medium text-foreground hover:underline"
                  params={{ docId: link.documentId }}
                  to="/docs/$docId"
                >
                  {docTitle}
                </Link>
                <ShareLinkStatusBadge expired={expired} revoked={revoked} />
              </div>
              <p className="font-mono text-[11px] text-muted-foreground">
                {t("settings.createdAt", {
                  date: formatTimestamp(link.createdAt, { variant: "local-date" }),
                })}
                {" · "}
                {expirySummary}
              </p>
            </div>

            {!revoked && !expired ? (
              <CopyButton label={t("settings.copyShareUrl")} showLabel size="xs" value={shareUrl} variant="outline" />
            ) : null}
          </div>
        );
      })}
    </SettingsGroup>
  );
}

export function ShareLinksSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [revokeTarget, setRevokeTarget] = useState<ShareLink | null>(null);

  const shareLinksQuery = useInkadeShareLinks();
  const docsQuery = useInkadeDocuments({ limit: 300 });

  const docTitleById = useMemo(
    () => new Map((docsQuery.data ?? []).map((doc) => [doc.id, doc.title])),
    [docsQuery.data],
  );
  const links = useMemo(() => shareLinksQuery.data ?? [], [shareLinksQuery.data]);
  const activeLinks = useMemo(
    () => links.filter((link) => link.revokedAt === null && !isShareLinkExpired(link)),
    [links],
  );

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
        docTitleById={docTitleById}
        isPending={shareLinksQuery.isPending}
        links={links}
      />

      {activeLinks.length > 0 ? (
        <DangerZone
          description={t("settings.revokeShareZoneDesc")}
          title={t("settings.revokeShareZoneTitle")}
        >
          {activeLinks.map((link) => {
            const docTitle = docTitleById.get(link.documentId) ?? link.documentId;
            return (
              <SettingRow
                description={
                  <span className="font-mono">
                    {link.expiresAt
                      ? t("settings.shareLinkExpiresAt", {
                          time: formatTimestamp(link.expiresAt, { variant: "local-full" }),
                        })
                      : t("settings.shareLinkNeverExpires")}
                  </span>
                }
                key={link.id}
                title={docTitle}
              >
                <Button onClick={() => setRevokeTarget(link)} size="xs" variant="destructive-outline">
                  {t("settings.revoke")}
                </Button>
              </SettingRow>
            );
          })}
        </DangerZone>
      ) : null}

      <PublicSitesSection />

      <ConfirmActionDialog
        confirmLabel={t("settings.confirmRevoke")}
        description={t("settings.revokeShareConfirmDesc", {
          title: revokeTarget ? (docTitleById.get(revokeTarget.documentId) ?? revokeTarget.documentId) : "",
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
