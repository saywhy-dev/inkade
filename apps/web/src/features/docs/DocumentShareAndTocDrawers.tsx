import type { ShareLink, ShareLinkId, TocEntry } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  CopyButton,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Drawer,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Skeleton,
} from "@inkade/ui";
import { DownloadIcon, GlobeIcon, LockIcon, PresentationIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { SHARE_EXPIRY_LABEL_KEYS, type ShareExpiryPreset } from "./inspector/helpers.ts";
import { isShareLinkExpired, ShareLinkRow } from "./share/ShareLinkRow.tsx";

export function MobileTocDrawer({
  visible,
  open,
  toc,
  onOpenChange,
  onScrollToHeading,
}: {
  readonly visible: boolean;
  readonly open: boolean;
  readonly toc: readonly TocEntry[];
  readonly onOpenChange: (open: boolean) => void;
  readonly onScrollToHeading: (entry: TocEntry) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!visible || toc.length === 0) return null;

  return (
    <div className="lg:hidden">
      <Drawer onOpenChange={onOpenChange} open={open} position="bottom">
        <DrawerPopup showBar showCloseButton>
          <DrawerHeader>
            <DrawerTitle>{t("document.tocDrawerTitle")}</DrawerTitle>
          </DrawerHeader>
          <DrawerPanel>
            <nav className="flex flex-col gap-1">
              {toc.map((entry) => (
                <button
                  className="cursor-pointer rounded-lg px-2 py-1.5 text-left text-sm hover:bg-accent"
                  key={`${entry.slug}-${entry.startOffset}`}
                  onClick={() => {
                    onOpenChange(false);
                    requestAnimationFrame(() => onScrollToHeading(entry));
                  }}
                  style={{ paddingLeft: `${Math.max(0, entry.depth - 1) * 14 + 8}px` }}
                  type="button"
                >
                  {entry.text}
                </button>
              ))}
            </nav>
          </DrawerPanel>
        </DrawerPopup>
      </Drawer>
    </div>
  );
}

function ShareLinksListContent({
  isPendingLinks,
  visibleLinks,
  showAllLinks,
  onToggleShowAll,
  buildPublicShareUrl,
  onRevokeShareLink,
  revokingShareLinkId,
}: {
  readonly isPendingLinks: boolean;
  readonly visibleLinks: readonly ShareLink[];
  readonly showAllLinks: boolean;
  readonly onToggleShowAll: () => void;
  readonly buildPublicShareUrl: (token: string) => string;
  readonly onRevokeShareLink?: ((shareLinkId: ShareLinkId) => Promise<unknown> | void) | undefined;
  readonly revokingShareLinkId?: ShareLinkId | null | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isPendingLinks) {
    return (
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between rounded-lg border bg-muted/35 px-2.5 py-2">
          <Skeleton className="h-4 w-24 rounded-full" />
          <Skeleton className="size-4 rounded-sm" />
        </div>
        <div className="flex items-center justify-between rounded-lg border bg-muted/35 px-2.5 py-2">
          <Skeleton className="h-4 w-20 rounded-full" />
          <Skeleton className="size-4 rounded-sm" />
        </div>
      </div>
    );
  }
  if (visibleLinks.length === 0) {
    return <p className="text-xs text-muted-foreground">{t("inspector.noShareLinksDoc")}</p>;
  }
  const displayedLinks = showAllLinks ? visibleLinks : visibleLinks.slice(0, 5);
  return (
    <div className="flex flex-col gap-1.5">
      {displayedLinks.map((link) => (
        <ShareLinkRow
          key={link.id}
          link={link}
          onRevoke={onRevokeShareLink}
          revokeIconClassName="text-destructive-text"
          revoking={revokingShareLinkId === link.id}
          showUrlCode
          url={buildPublicShareUrl(link.token)}
        />
      ))}
      {visibleLinks.length > 5 ? (
        <Button
          className="self-start text-[11px] text-muted-foreground"
          data-testid="share-links-overflow-toggle"
          onClick={onToggleShowAll}
          size="xs"
          type="button"
          variant="ghost"
        >
          {showAllLinks
            ? t("document.shareLinksCollapse")
            : t("document.shareLinksMoreCount", { count: visibleLinks.length - 5 })}
        </Button>
      ) : null}
    </div>
  );
}

export function DocumentShareDialog({
  open,
  docTitle,
  isPendingLinks,
  creatingLink,
  activeShareLinks,
  shareLinks,
  shareExpiry = "7d",
  internalUrl,
  onShareExpiryChange,
  buildPublicShareUrl,
  onOpenChange,
  onCreateShareLink,
  onRevokeShareLink,
  revokingShareLinkId,
  onOpenInspector,
  onOpenDigitalGarden,
  onOpenPresentation,
  onExportMd,
  onExportHtml,
  onExportDocx,
  onPrintPdf,
}: {
  readonly open: boolean;
  readonly docTitle: string;
  readonly isPendingLinks: boolean;
  readonly creatingLink: boolean;
  readonly activeShareLinks: readonly ShareLink[];
  readonly shareLinks?: readonly ShareLink[] | undefined;
  readonly shareExpiry?: ShareExpiryPreset | undefined;
  readonly internalUrl?: string | undefined;
  readonly onShareExpiryChange?: ((preset: ShareExpiryPreset) => void) | undefined;
  readonly buildPublicShareUrl: (token: string) => string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreateShareLink: () => void;
  readonly onRevokeShareLink?: ((shareLinkId: ShareLinkId) => Promise<unknown> | void) | undefined;
  readonly revokingShareLinkId?: ShareLinkId | null | undefined;
  readonly onOpenInspector: () => void;
  readonly onOpenDigitalGarden?: (() => void) | undefined;
  readonly onOpenPresentation?: (() => void) | undefined;
  readonly onExportMd?: (() => void) | undefined;
  readonly onExportHtml?: (() => void) | undefined;
  readonly onExportDocx?: (() => void) | undefined;
  readonly onPrintPdf?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [showAllLinks, setShowAllLinks] = useState(false);
  const visibleLinks = [...(shareLinks ? shareLinks : activeShareLinks)].sort((a, b) => {
    const rank = (link: ShareLink): number => {
      if (link.revokedAt !== null) return 2;
      if (isShareLinkExpired(link)) return 1;
      return 0;
    };
    return rank(a) - rank(b);
  });
  let resolvedInternalUrl = "";
  if (internalUrl !== undefined) {
    resolvedInternalUrl = internalUrl;
  } else if (typeof window !== "undefined") {
    resolvedInternalUrl = window.location.href;
  }
  const hasExportActions = Boolean(onExportMd || onExportHtml || onExportDocx || onPrintPdf);

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-lg" data-testid="document-share-dialog">
        <DialogHeader>
          <DialogTitle>{t("document.sharePopoverTitle")}</DialogTitle>
          <DialogDescription>{docTitle}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          {/* 1. Private internal link */}
          <section className="flex items-center justify-between gap-3 rounded-lg border bg-muted/20 p-2.5" data-testid="share-section-private">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-1.5">
                <LockIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="text-xs font-semibold text-foreground">
                  {t("document.sharePrivateSectionTitle")}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t("document.sharePrivateSectionDesc")}
              </p>
            </div>
            {resolvedInternalUrl ? (
              <CopyButton
                label={t("document.shareCopyInternalLink")}
                showLabel
                size="xs"
                value={resolvedInternalUrl}
                variant="outline"
              />
            ) : null}
          </section>

          {/* 2. Public single-document share */}
          <section className="flex flex-col gap-2.5 rounded-lg border p-2.5" data-testid="share-section-public">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 space-y-0.5">
                <span className="text-xs font-semibold text-foreground">
                  {t("document.sharePublicSectionTitle")}
                </span>
                <p className="text-[11px] text-muted-foreground">
                  {t("document.sharePublicSectionDesc")}
                </p>
              </div>
              <Button onClick={onOpenInspector} size="xs" variant="ghost">
                {t("document.shareOpenInspector")}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {onShareExpiryChange ? (
                <Select onValueChange={(v) => onShareExpiryChange(v)} value={shareExpiry}>
                  <SelectTrigger className="w-32" size="sm">
                    <SelectValue>{t(SHARE_EXPIRY_LABEL_KEYS[shareExpiry])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value="never">{t("inspector.shareExpiryNever")}</SelectItem>
                    <SelectItem value="24h">{t("inspector.shareExpiry24h")}</SelectItem>
                    <SelectItem value="7d">{t("inspector.shareExpiry7d")}</SelectItem>
                    <SelectItem value="30d">{t("inspector.shareExpiry30d")}</SelectItem>
                  </SelectPopup>
                </Select>
              ) : null}
              <Button
                loading={creatingLink}
                onClick={onCreateShareLink}
                size="sm"
                variant="default"
              >
                {t("document.shareCreateQuick")}
              </Button>
            </div>
            <ShareLinksListContent
              buildPublicShareUrl={buildPublicShareUrl}
              isPendingLinks={isPendingLinks}
              onRevokeShareLink={onRevokeShareLink}
              onToggleShowAll={() => setShowAllLinks((prev) => !prev)}
              revokingShareLinkId={revokingShareLinkId}
              showAllLinks={showAllLinks}
              visibleLinks={visibleLinks}
            />
          </section>

          {/* 3. Dynamic public site publishing */}
          <section className="flex items-center justify-between gap-3 rounded-lg border bg-muted/20 p-2.5" data-testid="share-section-garden">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-1.5">
                <GlobeIcon className="size-3.5 shrink-0 text-primary" />
                <span className="text-xs font-semibold text-foreground">
                  {t("document.shareGardenSectionTitle")}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                {t("document.shareGardenSectionDesc")}
              </p>
            </div>
            {onOpenDigitalGarden ? (
              <Button onClick={onOpenDigitalGarden} size="xs" variant="outline">
                {t("document.shareOpenGardenSettings")}
              </Button>
            ) : null}
          </section>

          {/* 4 & 5. File export and fullscreen presentation */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <section className="flex flex-col justify-between gap-2 rounded-lg border bg-muted/15 p-2.5" data-testid="share-section-export">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <DownloadIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="text-xs font-semibold text-foreground">
                    {t("document.shareExportSectionTitle")}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {t("document.shareExportSectionDesc")}
                </p>
              </div>
              {hasExportActions ? (
                <div className="flex flex-wrap gap-1">
                  {onExportMd ? <Button onClick={onExportMd} size="xs" variant="outline">MD</Button> : null}
                  {onExportHtml ? <Button onClick={onExportHtml} size="xs" variant="outline">HTML</Button> : null}
                  {onExportDocx ? <Button onClick={onExportDocx} size="xs" variant="outline">DOCX</Button> : null}
                  {onPrintPdf ? <Button onClick={onPrintPdf} size="xs" variant="outline">PDF</Button> : null}
                </div>
              ) : null}
            </section>
            <section className="flex flex-col justify-between gap-2 rounded-lg border bg-muted/15 p-2.5" data-testid="share-section-presentation">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <PresentationIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="text-xs font-semibold text-foreground">
                    {t("document.sharePresentationSectionTitle")}
                  </span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {t("document.sharePresentationSectionDesc")}
                </p>
              </div>
              {onOpenPresentation ? (
                <Button onClick={onOpenPresentation} size="xs" variant="outline">
                  {t("document.shareStartPresentation")}
                </Button>
              ) : null}
            </section>
          </div>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button onClick={() => onOpenChange(false)} size="sm" variant="outline">
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
