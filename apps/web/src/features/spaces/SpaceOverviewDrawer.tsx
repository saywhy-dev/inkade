import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type Space,
  type SpaceSummaryResponse,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Card,
  DocumentKindIcon,
  Drawer,
  DrawerDescription,
  DrawerHeader,
  DrawerPanel,
  DrawerPopup,
  DrawerTitle,
  EmptyState,
  SpaceIcon,
} from "@inkade/ui";
import {
  ArrowUpRightIcon,
  DatabaseIcon,
  PanelRightOpenIcon,
  PencilIcon,
  PinIcon,
  SettingsIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import { resolveSpaceCollaborationTotal } from "./space-collaboration-groups.ts";
import { SpaceGuidanceSection } from "./SpaceGuidanceSection.tsx";
import type { SpaceHubTab } from "./types.ts";

export interface SpaceOverviewDrawerProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly space: Space | null;
  readonly summary: SpaceSummaryResponse | undefined;
  readonly projectsCount?: number | undefined;
  readonly isReadOnly: boolean;
  readonly onSelectTab: (tab: SpaceHubTab) => void;
  readonly onOpenSchemaDialog: () => void;
}

function SpaceStatTile({
  label,
  value,
  hint,
  testId,
  onClick,
}: {
  readonly label: string;
  readonly value: number;
  readonly hint?: string | undefined;
  readonly testId: string;
  readonly onClick: () => void;
}): React.ReactElement {
  return (
    <Card
      className="p-0 transition-colors hover:border-border hover:bg-accent/40 has-[button:focus-visible]:outline-2 has-[button:focus-visible]:outline-ring"
      surface="embedded"
    >
      <button
        className="flex h-full w-full cursor-pointer flex-col items-start gap-1 px-3 py-2.5 text-left focus-visible:outline-none"
        data-testid={testId}
        onClick={onClick}
        title={hint}
        type="button"
      >
        <span className="text-[11px] text-muted-foreground">{label}</span>
        <span className="font-mono text-lg font-semibold tabular-nums text-foreground">{value}</span>
        {hint ? <span className="text-[11px] leading-tight text-muted-foreground">{hint}</span> : null}
      </button>
    </Card>
  );
}

function SpaceCollaborationStatCard({
  activeThreadCount,
  openCommentCount,
  totalCount,
  onSelectCollab,
}: {
  readonly activeThreadCount: number;
  readonly openCommentCount: number;
  readonly totalCount: number;
  readonly onSelectCollab: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-muted/20 p-2.5">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-xs font-medium text-foreground">{t("spaceHub.tabCollaboration")}</span>
        <Badge data-testid="space-overview-stat-collab-total" size="sm" variant="secondary">
          {totalCount}
        </Badge>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <SpaceStatTile
          label={t("spaceHub.statActiveThreads")}
          onClick={onSelectCollab}
          testId="space-overview-stat-threads"
          value={activeThreadCount}
        />
        <SpaceStatTile
          label={t("spaceHub.statOpenAnnotations")}
          onClick={onSelectCollab}
          testId="space-overview-stat-annotations"
          value={openCommentCount}
        />
      </div>
    </div>
  );
}

function SpacePinnedDocsSection({
  pinnedDocs,
  onOpenDocument,
  onOpenSidePeek,
  onBrowseDocs,
}: {
  readonly pinnedDocs: readonly DocumentSummary[];
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly onOpenSidePeek: (docId: DocumentId) => void;
  readonly onBrowseDocs: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <PinIcon className="size-3.5 text-muted-foreground" />
          <span>{t("spaceHub.pinnedDocsTitle")}</span>
        </div>
        {pinnedDocs.length > 0 ? (
          <Badge size="sm" variant="secondary">
            {pinnedDocs.length}
          </Badge>
        ) : null}
      </div>
      {pinnedDocs.length === 0 ? (
        <EmptyState
          actions={
            <Button
              data-testid="space-overview-pinned-empty-cta"
              onClick={onBrowseDocs}
              size="xs"
              type="button"
              variant="outline"
            >
              {t("spaceHub.backToDocsCta")}
            </Button>
          }
          className="rounded-lg px-3 py-4"
          density="compact"
          description={t("spaceHub.pinnedDocsEmptyDesc")}
          icon={<PinIcon />}
          surface="dashed"
          testId="space-overview-pinned-empty"
          title={t("spaceHub.pinnedDocsEmptyTitle")}
        />
      ) : (
        <div className="flex flex-col gap-1">
          {pinnedDocs.map((doc) => (
            <div
              className="flex items-center gap-1.5 rounded-lg bg-muted/20 px-2.5 py-1.5"
              data-testid={`space-overview-pinned-${doc.id}`}
              key={doc.id}
            >
              <button
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-xs font-medium text-foreground hover:text-primary"
                onClick={() => onOpenDocument(doc.id)}
                type="button"
              >
                <DocumentKindIcon className="shrink-0 text-muted-foreground" kind={doc.kind} size="xs" />
                <span className="min-w-0 flex-1 truncate">
                  {resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"))}
                </span>
              </button>
              <Button
                aria-label={t("document.openInSidePeek")}
                data-testid={`space-overview-side-peek-${doc.id}`}
                onClick={() => onOpenSidePeek(doc.id)}
                size="icon-xs"
                title={t("document.openInSidePeek")}
                type="button"
                variant="ghost"
              >
                <PanelRightOpenIcon className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function SpaceOverviewActions({
  space,
  isReadOnly,
  onClose,
  onOpenSchemaDialog,
  onOpenSpaceSettings,
}: {
  readonly space: Space | null;
  readonly isReadOnly: boolean;
  readonly onClose: () => void;
  readonly onOpenSchemaDialog: () => void;
  readonly onOpenSpaceSettings: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <section className="flex flex-col gap-1.5 border-t border-border/60 pt-4">
      {!isReadOnly && space ? (
        <>
          <Button
            className="justify-start gap-2"
            data-testid="space-overview-schema-btn"
            onClick={() => {
              onClose();
              onOpenSchemaDialog();
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            <DatabaseIcon className="size-3.5 text-muted-foreground" />
            <span>{t("library.schemaSettingsButton")}</span>
          </Button>
          <Button
            className="justify-start gap-2"
            data-testid="space-overview-edit-btn"
            onClick={() => {
              onClose();
              useWorkspaceShellStore.getState().openEditSpaceDialog(space);
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            <PencilIcon className="size-3.5 text-muted-foreground" />
            <span>{t("dialogs.editSpaceTitle")}</span>
          </Button>
        </>
      ) : null}
      <Button
        className="justify-between gap-2"
        data-testid="space-overview-settings-btn"
        onClick={onOpenSpaceSettings}
        size="sm"
        type="button"
        variant="ghost"
      >
        <span className="flex items-center gap-2">
          <SettingsIcon className="size-3.5 text-muted-foreground" />
          <span>{t("nav.openWorkspaceSettings")}</span>
        </span>
        <ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </Button>
    </section>
  );
}

/**
 * Right-side Space Overview drawer displaying single-SQL summary stats,
 * guidance memory attestation, pinned core documents, and quick links to Space Schema / settings.
 */
export function SpaceOverviewDrawer({
  open,
  onOpenChange,
  space,
  summary,
  projectsCount = 0,
  isReadOnly,
  onSelectTab,
  onOpenSchemaDialog,
}: SpaceOverviewDrawerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();

  const handleJumpTab = (tab: SpaceHubTab): void => {
    onSelectTab(tab);
    onOpenChange(false);
  };

  return (
    <Drawer onOpenChange={onOpenChange} open={open} side="right">
      <DrawerPopup
        className="flex w-[min(92vw,420px)] max-w-md flex-col overflow-hidden p-0"
        data-testid="space-overview-drawer"
        showCloseButton
        side="right"
        variant="straight"
      >
        <DrawerHeader bordered>
          <div className="flex items-center gap-2">
            <SpaceIcon color={space?.color} icon={space?.icon} size="sm" withChip />
            <DrawerTitle className="truncate text-sm font-semibold">
              {space?.name ?? t("spaceHub.overviewTitle")}
            </DrawerTitle>
          </div>
          <DrawerDescription className="text-xs text-muted-foreground">
            {t("spaceHub.overviewTitle")}
          </DrawerDescription>
        </DrawerHeader>

        <DrawerPanel className="flex flex-col gap-5">
          <div className="flex flex-col gap-2.5">
            <div className="grid grid-cols-3 gap-2">
              <SpaceStatTile
                hint={
                  summary &&
                  summary.directDocumentCount !== undefined &&
                  summary.directDocumentCount < summary.documentCount
                    ? t("spaceHub.docsCountSubspaceBreakdown", {
                        direct: summary.directDocumentCount,
                        total: summary.documentCount,
                      })
                    : undefined
                }
                label={t("spaceHub.statDocuments")}
                onClick={() => handleJumpTab("docs")}
                testId="space-overview-stat-docs"
                value={summary?.documentCount ?? 0}
              />
              <SpaceStatTile
                label={t("spaceHub.statOpenTasks")}
                onClick={() => handleJumpTab("tasks")}
                testId="space-overview-stat-tasks"
                value={summary?.openTaskCount ?? 0}
              />
              <SpaceStatTile
                label={t("spaceHub.statProjects")}
                onClick={() => handleJumpTab("projects")}
                testId="space-overview-stat-projects"
                value={projectsCount}
              />
            </div>
            <SpaceCollaborationStatCard
              activeThreadCount={(summary?.activeThreadCount ?? 0) + (summary?.waitingThreadCount ?? 0)}
              onSelectCollab={() => handleJumpTab("collab")}
              openCommentCount={summary?.openCommentCount ?? 0}
              totalCount={resolveSpaceCollaborationTotal(summary) ?? 0}
            />
          </div>

          {space ? <SpaceGuidanceSection isReadOnly={isReadOnly} space={space} /> : null}

          <SpacePinnedDocsSection
            onBrowseDocs={() => handleJumpTab("docs")}
            onOpenDocument={(docId) => {
              onOpenChange(false);
              navigation.openDocument(docId);
            }}
            onOpenSidePeek={(docId) => {
              onOpenChange(false);
              navigation.openSidePeek(docId);
            }}
            pinnedDocs={summary?.pinnedDocuments ?? []}
          />

          <SpaceOverviewActions
            isReadOnly={isReadOnly}
            onClose={() => onOpenChange(false)}
            onOpenSchemaDialog={onOpenSchemaDialog}
            onOpenSpaceSettings={() => {
              onOpenChange(false);
              navigation.openSettings("spaces");
            }}
            space={space}
          />
        </DrawerPanel>
      </DrawerPopup>
    </Drawer>
  );
}
