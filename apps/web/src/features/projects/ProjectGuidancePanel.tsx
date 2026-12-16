import { asDocumentId, type DocumentSummary, type ProjectRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useAttestDocumentOwnerMutation,
  useInkadeDocument,
  useInkadeProjectGuidance,
  useLocalFirstProjectMutations,
} from "@inkade/sdk/react";
import { Button, Card, OptionalSelect, type SelectOption } from "@inkade/ui";
import { ArrowUpRightIcon, PanelRightOpenIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import {
  GuidanceAttestationBadge,
  GuidanceAttestationPanel,
  resolveGuidanceRejection,
} from "../shared/GuidanceAttestationPanel.tsx";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";

export interface ProjectGuidancePanelProps {
  readonly project: ProjectRecord;
  readonly spaceArticles: readonly DocumentSummary[];
  readonly readonly: boolean;
}

export function ProjectGuidancePanel({
  project,
  spaceArticles,
  readonly,
}: ProjectGuidancePanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const projectMutations = useLocalFirstProjectMutations();
  const guidanceQuery = useInkadeProjectGuidance(project.id);
  const guidanceDocQuery = useInkadeDocument(project.guidanceDocId ?? undefined);
  const attestMutation = useAttestDocumentOwnerMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("projects.guidanceAttestedToast"));
      void guidanceQuery.refetch();
      void guidanceDocQuery.refetch();
    },
    onError: (err) => inkadeNotifier.error(t("projects.guidanceAttestFailed"), err),
  });

  const articleOptions = useMemo<readonly SelectOption[]>(
    () =>
      spaceArticles
        .filter((doc) => doc.trashedAt === null)
        .map((doc) => ({ value: doc.id, label: doc.title || t("common.untitled") })),
    [spaceArticles, t],
  );

  const boundDocId = project.guidanceDocId;
  const unattestedReason = resolveGuidanceRejection(
    guidanceDocQuery.data,
    guidanceQuery.data,
    boundDocId,
  );
  const resolvedData = guidanceQuery.data;

  return (
    <Card className="gap-3 p-4" data-testid="project-guidance-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">{t("projects.guidanceSectionTitle")}</h2>
          <GuidanceAttestationBadge
            boundDocId={boundDocId}
            doc={guidanceDocQuery.data}
            rejection={unattestedReason}
            testIdPrefix="project-guidance"
          />
        </div>
        {resolvedData ? (
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            {t("projects.guidanceBudgetSummary", { count: resolvedData.layers.length, tokens: resolvedData.totalTokens, maxTokens: resolvedData.maxTotalTokens })}
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <OptionalSelect
          className="min-w-56 flex-1"
          disabled={readonly || projectMutations.update.isPending}
          emptyLabel={t("projects.guidanceClear")}
          onValueChange={(next) => {
            void projectMutations.update
              .mutateAsync({ projectId: project.id, patch: { guidanceDocId: next ? asDocumentId(next) : null }, baseVersion: project.version })
              .then(() => inkadeNotifier.success(t("projects.updatedToast")))
              .catch((err) => inkadeNotifier.error(t("projects.updateFailed"), err));
          }}
          options={articleOptions}
          placeholder={t("projects.guidanceSelectPlaceholder")}
          size="sm"
          value={boundDocId ?? null}
        />
        {boundDocId ? (
          <>
            <Button onClick={() => useWorkspaceShellStore.getState().openSidePeek(boundDocId)} size="xs" type="button" variant="ghost">
              <PanelRightOpenIcon className="size-3.5" />
              <span>{t("document.openInSidePeek")}</span>
            </Button>
            <Button onClick={() => navigation.openDocument(boundDocId)} size="xs" type="button" variant="outline">
              <span>{t("common.contextOpen")}</span>
              <ArrowUpRightIcon className="size-3" />
            </Button>
          </>
        ) : null}
      </div>

      {boundDocId && unattestedReason ? (
        <GuidanceAttestationPanel
          attesting={attestMutation.isPending}
          onAttest={() => {
            const expectedVersion = guidanceDocQuery.data?.version;
            attestMutation.mutate({ documentId: boundDocId, ...(expectedVersion !== undefined ? { input: { expectedVersion } } : {}) });
          }}
          readonly={readonly}
          rejection={unattestedReason}
          testIdPrefix="project-guidance"
        />
      ) : null}
    </Card>
  );
}
