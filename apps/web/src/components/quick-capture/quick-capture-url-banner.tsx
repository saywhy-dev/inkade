import type { SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, SpaceIcon } from "@inkade/ui";
import { ArrowRightIcon, CheckCircleIcon, GlobeIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { EntityPickerPopover } from "../../features/shell/EntityPickerPopover.tsx";
import type { QuickCaptureIngest } from "../useQuickCaptureIngest.ts";

export function QuickCaptureUrlBanner({
  ingest,
  onNavigateDoc,
}: {
  readonly ingest: QuickCaptureIngest;
  readonly onNavigateDoc: (docId: string) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!ingest.detectedUrl) return null;
  const selectedIngestSpace = ingest.activeSpaces.find((s) => s.id === ingest.ingestSpaceId) ?? null;
  const ingestedResult = ingest.ingestedResult;

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-primary/25 bg-brand-subtle/35 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          <GlobeIcon className="size-3.5 shrink-0 text-teal-600 dark:text-teal-400" />
          <span className="font-medium text-foreground">{t("dialogs.detectedUrlLabel")}</span>
          {ingest.detectedDomain ? <Badge size="sm" variant="outline">{ingest.detectedDomain}</Badge> : null}
          <span className="max-w-52 truncate font-mono text-[11px] text-muted-foreground">{ingest.detectedUrl}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <EntityPickerPopover<SpaceId>
            onChange={(val) => ingest.setIngestSpaceId(val)}
            options={ingest.activeSpaces.map((s) => ({
              value: s.id,
              label: s.name,
              icon: <SpaceIcon color={s.color} icon={s.icon} size="xs" />,
            }))}
            trigger={
              <Button aria-label={t("dialogs.ingestTargetSpaceLabel")} size="xs" type="button" variant="outline">
                {selectedIngestSpace ? (
                  <>
                    <SpaceIcon color={selectedIngestSpace.color} icon={selectedIngestSpace.icon} size="xs" />
                    <span className="max-w-24 truncate">{selectedIngestSpace.name}</span>
                  </>
                ) : (
                  <span>{t("dialogs.ingestTargetSpaceLabel")}</span>
                )}
              </Button>
            }
            value={ingest.ingestSpaceId || ingest.defaultInboxSpaceId}
          />
          <Button
            disabled={ingest.ingestUrlPending}
            loading={ingest.ingestUrlPending}
            onClick={() => ingest.detectedUrl && ingest.onIngestUrl(ingest.detectedUrl)}
            size="xs"
            type="button"
          >
            <SparklesIcon />
            {ingest.ingestUrlPending ? t("dialogs.ingestingUrlBtn") : t("dialogs.ingestUrlBtn")}
          </Button>
        </div>
      </div>
      {ingestedResult ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-primary/15 pt-2 text-xs">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <CheckCircleIcon className="mt-0.5 size-4 shrink-0 text-success-text" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold text-foreground">{ingestedResult.document.title}</p>
              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                {t("dialogs.ingestSuccessMeta", {
                  images: ingestedResult.mirroredImages,
                  space:
                    ingest.activeSpaces.find((s) => s.id === ingestedResult.document.spaceId)?.name ??
                    ingestedResult.document.spaceId,
                })}
              </p>
            </div>
          </div>
          <Button onClick={() => onNavigateDoc(ingestedResult.document.id)} size="xs" type="button" variant="outline">
            {t("dialogs.openIngestedDoc")}
            <ArrowRightIcon />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
