import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Drawer,
  DrawerDescription,
  DrawerPopup,
  DrawerTitle,
  OVERLAY_OWNER_ATTR,
} from "@inkade/ui";
import { CloseIcon, MaximizeIcon, PanelRightOpenIcon } from "@inkade/ui/icons";
import type React from "react";
import { Suspense } from "react";
import { lazyNamed } from "../../router/lazy-named.ts";
import { useAppNavigation } from "./navigation.ts";
import { DocumentDetailSkeleton } from "./ViewSkeletons.tsx";
import { useWorkspaceShellStore } from "./workspace-shell-store.ts";

const SIDE_PEEK_OVERLAY_OWNER_ID = "side-peek-drawer";

const LazyDocumentDetailView = lazyNamed(
  () => import("../docs/DocumentDetailView.tsx"),
  "DocumentDetailView",
);

/**
 * Lightweight global right-side document peek drawer.
 * Allows opening any document from lists, Space Hub, tasks, or Shift/Alt+Click without losing scroll context.
 */
export function SidePeekDrawer(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const sidePeekDocId = useWorkspaceShellStore((s) => s.sidePeekDocId);
  const closeSidePeek = useWorkspaceShellStore((s) => s.closeSidePeek);

  const handleOpenFullPage = (): void => {
    if (!sidePeekDocId) return;
    const targetDocId = sidePeekDocId;
    closeSidePeek();
    navigation.openDocument(targetDocId);
  };

  return (
    <Drawer
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeSidePeek();
      }}
      open={sidePeekDocId !== null}
      side="right"
    >
      <DrawerPopup
        className="flex w-[min(92vw,720px)] max-w-2xl flex-col overflow-hidden p-0"
        data-testid="side-peek-drawer"
        showCloseButton={false}
        side="right"
        variant="straight"
        {...{ [OVERLAY_OWNER_ATTR]: SIDE_PEEK_OVERLAY_OWNER_ID }}
      >
        <DrawerTitle className="sr-only">{t("document.openInSidePeek")}</DrawerTitle>
        <DrawerDescription className="sr-only">{t("document.openInSidePeek")}</DrawerDescription>

        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-background px-3">
          <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <PanelRightOpenIcon className="size-3.5 shrink-0" />
            <span className="truncate">{t("document.openInSidePeek")}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {sidePeekDocId ? (
              <Button
                className="h-7 gap-1 px-2 text-xs"
                data-testid="side-peek-full-page-btn"
                onClick={handleOpenFullPage}
                size="xs"
                type="button"
                variant="ghost"
              >
                <MaximizeIcon className="size-3.5" />
                <span>{t("library.openFullPage")}</span>
              </Button>
            ) : null}
            <Button
              aria-label={t("common.close")}
              data-testid="side-peek-close-btn"
              onClick={closeSidePeek}
              size="icon-sm"
              title={t("common.close")}
              type="button"
              variant="ghost"
            >
              <CloseIcon />
            </Button>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden">
          {sidePeekDocId ? (
            <Suspense fallback={<DocumentDetailSkeleton />}>
              <LazyDocumentDetailView
                documentId={sidePeekDocId}
                embeddedInList
                hideHeaderActions={false}
                key={sidePeekDocId}
                onBackToList={closeSidePeek}
                overlayOwnerId={SIDE_PEEK_OVERLAY_OWNER_ID}
              />
            </Suspense>
          ) : null}
        </div>
      </DrawerPopup>
    </Drawer>
  );
}
