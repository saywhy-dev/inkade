import { asDocumentId, type Space, DOCUMENT_KINDS } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useAttestDocumentOwnerMutation,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeGuidance,
  useUpdateSpaceMutation,
} from "@inkade/client-runtime";
import { Button, Card, OptionalSelect } from "@inkade/ui";
import { ArrowUpRightIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import {
  GuidanceAttestationBadge,
  GuidanceAttestationPanel,
  resolveGuidanceRejection,
} from "../shared/GuidanceAttestationPanel.tsx";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface SpaceGuidanceSectionProps {
  readonly space: Space;
  readonly isReadOnly: boolean;
}

export function SpaceGuidanceSection({
  space,
  isReadOnly,
}: SpaceGuidanceSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const docsQuery = useInkadeDocuments({ spaceId: space.id, kind: DOCUMENT_KINDS.byKey.Article, limit: 100 });
  const guidanceQuery = useInkadeGuidance({ spaceId: space.id });
  const boundDocId = space.guidanceDocId ?? undefined;
  const boundDocQuery = useInkadeDocument(boundDocId);

  const updateSpaceMutation = useUpdateSpaceMutation({
    onSuccess: () => inkadeNotifier.success(t("dialogs.spaceUpdated")),
    onError: (err) => inkadeNotifier.error(t("dialogs.spaceUpdateFailed"), err),
  });
  const attestMutation = useAttestDocumentOwnerMutation({
    onSuccess: () => {
      inkadeNotifier.success(t("projects.guidanceAttestedToast"));
      void guidanceQuery.refetch();
      void boundDocQuery.refetch();
    },
    onError: (err) => inkadeNotifier.error(t("projects.guidanceAttestFailed"), err),
  });

  const articleOptions = useMemo(
    () =>
      (docsQuery.data ?? [])
        .filter((doc) => doc.trashedAt === null)
        .map((doc) => ({ value: doc.id, label: doc.title || t("common.untitled") })),
    [docsQuery.data, t],
  );
  const unattestedReason = resolveGuidanceRejection(
    boundDocQuery.data,
    guidanceQuery.data,
    boundDocId,
  );

  return (
    <Card className="gap-2 bg-card/50 p-3" data-testid="space-guidance-section">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{t("spaceHub.guidanceTitle")}</span>
        <GuidanceAttestationBadge
          boundDocId={boundDocId}
          doc={boundDocQuery.data}
          rejection={unattestedReason}
          testIdPrefix="space-guidance"
        />
      </div>

      <div className="flex items-center gap-1.5">
        <OptionalSelect
          className="min-w-0 flex-1"
          disabled={isReadOnly || updateSpaceMutation.isPending}
          emptyLabel={t("projects.guidanceClear")}
          onValueChange={(next) =>
            updateSpaceMutation.mutate({ spaceId: space.id, input: { guidanceDocId: next ? asDocumentId(next) : null } })
          }
          options={articleOptions}
          placeholder={t("projects.guidanceSelectPlaceholder")}
          size="sm"
          value={boundDocId ?? null}
        />
        {boundDocId ? (
          <Button aria-label={t("common.contextOpen")} onClick={() => navigation.openSidePeek(boundDocId)} size="icon-xs" type="button" variant="ghost">
            <ArrowUpRightIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>

      {boundDocId && unattestedReason ? (
        <GuidanceAttestationPanel
          attesting={attestMutation.isPending}
          compact
          onAttest={() =>
            attestMutation.mutate({
              documentId: boundDocId,
              ...(boundDocQuery.data ? { input: { expectedVersion: boundDocQuery.data.version } } : {}),
            })
          }
          readonly={isReadOnly}
          rejection={unattestedReason}
          testIdPrefix="space-guidance"
        />
      ) : null}
    </Card>
  );
}
