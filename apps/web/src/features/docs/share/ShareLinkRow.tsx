import type { ShareLink, ShareLinkId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, ConfirmActionDialog, CopyButton } from "@inkade/ui";
import { ExternalLinkIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { usePendingConfirm } from "../../../lib/use-pending-confirm.ts";
import { formatTimestamp } from "../../shell/dates.ts";

export function isShareLinkExpired(
  link: Pick<ShareLink, "expiresAt">,
  nowMs: number = Date.now(),
): boolean {
  if (!link.expiresAt) return false;
  return new Date(link.expiresAt).getTime() <= nowMs;
}

export function filterActiveShareLinks(
  links: readonly ShareLink[] | undefined,
  nowMs: number = Date.now(),
): ShareLink[] {
  if (!links) return [];
  return links.filter((link) => link.revokedAt === null && !isShareLinkExpired(link, nowMs));
}

export function filterVisibleShareLinks(
  links: readonly ShareLink[] | undefined,
): ShareLink[] {
  if (!links) return [];
  return links.filter((link) => link.revokedAt === null);
}

export interface ShareLinkRowProps {
  readonly link: ShareLink;
  readonly url: string;
  readonly onRevoke?: ((shareLinkId: ShareLinkId) => Promise<unknown> | void) | undefined;
  readonly revoking?: boolean | undefined;
  readonly showUrlCode?: boolean | undefined;
  readonly className?: string | undefined;
  readonly revokeIconClassName?: string | undefined;
}

export function ShareLinkRow({
  link,
  url,
  onRevoke,
  revoking = false,
  showUrlCode = false,
  className,
  revokeIconClassName,
}: ShareLinkRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const revokeConfirm = usePendingConfirm<ShareLinkId>((shareLinkId) => onRevoke?.(shareLinkId), {
    externalPending: revoking,
  });
  const revoked = link.revokedAt !== null;
  const expired = !revoked && isShareLinkExpired(link);
  const inactive = revoked || expired;

  let badgeVariant: "error" | "warning" | "success" = "success";
  let badgeLabel = t("inspector.shareActiveBadge");
  if (revoked) {
    badgeVariant = "error";
    badgeLabel = t("common.revoked");
  } else if (expired) {
    badgeVariant = "warning";
    badgeLabel = t("inspector.shareExpiredBadge");
  }

  const header = (
    <div className="flex items-center justify-between gap-1.5">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <Badge size="sm" variant={badgeVariant}>
          {badgeLabel}
        </Badge>
        <span className="truncate font-mono text-[11px] text-muted-foreground">
          {link.expiresAt
            ? formatTimestamp(link.expiresAt, { variant: "local-date" })
            : t("inspector.shareExpiryNever")}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {!inactive ? (
          <>
            <CopyButton label={t("inspector.copyShareUrl")} value={url} />
            <Button
              aria-label={t("inspector.openSharePage")}
              render={<a href={url} rel="noreferrer noopener" target="_blank" />}
              size="icon-xs"
              variant="ghost"
            >
              <ExternalLinkIcon />
            </Button>
          </>
        ) : null}
        {onRevoke && !revoked && (
          <Button
            aria-label={t("inspector.revokeShareLink")}
            data-testid="revoke-share-link-button"
            disabled={revokeConfirm.pending}
            onClick={() => revokeConfirm.requestOpen(link.id)}
            size="icon-xs"
            title={t("inspector.revokeShareLink")}
            type="button"
            variant="ghost"
          >
            <TrashIcon className={revokeIconClassName} />
          </Button>
        )}
      </div>
    </div>
  );

  const revokeDialog = onRevoke ? (
    <ConfirmActionDialog
      confirmLabel={t("inspector.revokeShareLink")}
      description={t("inspector.revokeShareLinkConfirmDesc")}
      destructive
      onConfirm={revokeConfirm.confirm}
      onOpenChange={revokeConfirm.handleOpenChange}
      open={revokeConfirm.open}
      pending={revokeConfirm.pending}
      testId="share-link-revoke-confirm"
      title={t("inspector.revokeShareLinkConfirmTitle")}
    />
  ) : null;

  if (!showUrlCode) {
    return (
      <>
        <div
          className={cn(
            "flex items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5 text-xs",
            inactive && "opacity-60",
            className,
          )}
        >
          {header}
        </div>
        {revokeDialog}
      </>
    );
  }

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border bg-muted/35 px-2.5 py-2 text-xs",
        inactive && "opacity-60",
        className,
      )}
    >
      {header}
      <code
        className={cn(
          "block truncate rounded border border-border/50 bg-background/80 px-1.5 py-1 font-mono text-[11px] text-foreground/90 select-all",
          inactive && "text-muted-foreground line-through",
        )}
        data-testid="share-link-url"
        title={url}
      >
        {url}
      </code>
      {revokeDialog}
    </div>
  );
}
