import {
  Badge,
  Button,
  cn,
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
} from "@inkade/ui";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import type React from "react";
import { useState } from "react";
import { WorkspaceLayout } from "../../components/shell/WorkspaceLayout.tsx";
import { BriefingsPanel } from "../inbox/BriefingsPanel.tsx";
import { resolveWidthContainerClass } from "../shell/geometry.ts";
import { ViewDisplayPopover } from "../shell/ViewDisplayPopover.tsx";
import { ViewHeaderBar } from "../shell/ViewHeaderBar.tsx";
import { ThreadBindingCard } from "./ThreadBindingCard.tsx";
import { ThreadBindingProperties } from "./ThreadBindingProperties.tsx";
import { ThreadsConflictList } from "./ThreadsConflictList.tsx";
import { ThreadsMasterPane } from "./ThreadsMasterPane.tsx";
import type { ThreadsViewMode, ThreadsViewProps, ThreadsViewUrlState } from "./types.ts";
import { useThreadsWorkspace } from "./useThreadsWorkspace.ts";

export type { ThreadsViewMode, ThreadsViewProps, ThreadsViewUrlState };

export function ThreadsView(props: ThreadsViewProps = {}): React.ReactElement {
  const state = useThreadsWorkspace(props);
  const {
    t,
    updatePreferences,
    canvasWidth,
    viewMode,
    setViewMode,
    selectedId,
    setSelectedId,
    setFocusedConflictDocId,
    conflicts,
    filteredBindings,
    selectedBinding,
  } = state;
  const [briefingsOpen, setBriefingsOpen] = useState(false);

  const header = (
    <ViewHeaderBar
      actions={
        <div className="flex items-center gap-1.5">
          <Button onClick={() => setBriefingsOpen(true)} size="sm" variant="outline">
            {t("threads.briefingsButton")}
          </Button>
          <SegmentedControl size="sm">
            <SegmentedControlItem
              onClick={() => {
                setFocusedConflictDocId(null);
                setViewMode("status");
              }}
              pressed={viewMode === "status"}
            >
              {t("agentControl.threadsModeStatus")}
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => {
                setFocusedConflictDocId(null);
                setViewMode("conflicts");
              }}
              pressed={viewMode === "conflicts"}
            >
              <span>{t("agentControl.threadsModeConflicts")}</span>
              {conflicts.length > 0 && (
                <Badge className="ml-1 tabular-nums" size="sm" variant="warning">
                  {conflicts.length}
                </Badge>
              )}
            </SegmentedControlItem>
          </SegmentedControl>

          {viewMode === "conflicts" ? (
            <ViewDisplayPopover
              compact
              widthControl={{
                kind: "canvas",
                value: canvasWidth,
                onChange: (next) =>
                  updatePreferences({ layout: { workspaceCanvasWidth: next } }),
              }}
            />
          ) : null}
        </div>
      }
      testId="threads-header"
      title={
        <div className="flex items-center gap-2">
          <h1 className="text-sm font-semibold tracking-tight text-foreground">
            {t("threads.title")}
          </h1>
          <Badge className="tabular-nums" size="sm" variant="secondary">
            {filteredBindings.length}
          </Badge>
        </div>
      }
    />
  );

  return (
    <WorkspaceLayout header={header} paneManaged>
      <div className="flex h-full min-h-0 w-full flex-col">
        {viewMode === "conflicts" ? (
          <div
            className={cn(
              "flex min-h-0 w-full flex-1 flex-col gap-3 overflow-y-auto px-4 py-3 lg:px-6",
              resolveWidthContainerClass({ kind: "single-column", canvasWidth }),
            )}
          >
            <ThreadsConflictList state={state} />
          </div>
        ) : (
          <div
            className="flex min-h-0 w-full flex-1 flex-col md:flex-row"
            data-testid="threads-body-container"
          >
            <ThreadsMasterPane state={state} />

            <section
              className={cn(
                "min-h-0 min-w-0 flex-1 overflow-hidden",
                selectedId ? "flex flex-col" : "hidden md:flex md:flex-col",
              )}
            >
              {selectedId ? (
                <div className="flex h-[var(--inkade-subheader-h)] shrink-0 items-center border-b border-[var(--inkade-divider)] px-3 md:hidden">
                  <Button onClick={() => setSelectedId(null)} size="xs" variant="ghost">
                    <ArrowLeftIcon />
                    {t("threads.backToList")}
                  </Button>
                </div>
              ) : null}
              {selectedBinding ? (
                <ScrollArea className="min-h-0 flex-1" scrollFade>
                  <div className="mx-auto flex w-full max-w-[var(--inkade-measure-default)] flex-col gap-4 p-4 lg:p-6">
                    <ThreadBindingCard
                      binding={selectedBinding}
                      key={selectedBinding.id}
                      state={state}
                      variant="detail"
                    />
                    <ThreadBindingProperties binding={selectedBinding} />
                  </div>
                </ScrollArea>
              ) : (
                <div className="flex flex-1 items-center justify-center p-6">
                  <p className="max-w-xs text-center text-xs text-muted-foreground">
                    {t("threads.detailEmpty")}
                  </p>
                </div>
              )}
            </section>
          </div>
        )}

        <Dialog onOpenChange={setBriefingsOpen} open={briefingsOpen}>
          <DialogPopup className="max-w-3xl">
            <DialogHeader>
              <DialogTitle>{t("threads.briefingsButton")}</DialogTitle>
              <DialogDescription>{t("threads.briefingsDialogDesc")}</DialogDescription>
            </DialogHeader>
            <DialogPanel className="max-h-[70vh] overflow-y-auto">
              <BriefingsPanel />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      </div>
    </WorkspaceLayout>
  );
}
