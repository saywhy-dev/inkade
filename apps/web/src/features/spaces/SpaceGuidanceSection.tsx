import {
  asDocumentId,
  computeGuidanceContentHash,
  GUIDANCE_ERROR_CODES,
  type GuidanceRejectionReason,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useAttestDocumentOwnerMutation,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeGuidance,
  useUpdateSpaceMutation,
} from "@inkade/sdk/react";
import { Badge, Button, OptionalSelect } from "@inkade/ui";
import { ArrowUpRightIcon, ShieldCheckIcon, ShieldWarningIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

export interface SpaceGuidanceSectionProps {
  readonly space: Space;
  readonly isReadOnly: boolean;
}

type GuidanceReasonKey =
  | "projects.guidanceReasonUntrustedTier"
  | "projects.guidanceReasonMissingAttestation"
  | "projects.guidanceReasonMissingHash"
  | "projects.guidanceReasonHashMismatch"
  | "projects.guidanceReasonUnsupportedKind"
  | "projects.guidanceReasonTrashed";

const REASON_KEY_MAP: Readonly<Record<GuidanceRejectionReason, GuidanceReasonKey>> = {
  untrusted_tier: "projects.guidanceReasonUntrustedTier",
  missing_attestation: "projects.guidanceReasonMissingAttestation",
  missing_hash: "projects.guidanceReasonMissingHash",
  hash_mismatch: "projects.guidanceReasonHashMismatch",
  unsupported_kind: "projects.guidanceReasonUnsupportedKind",
  trashed: "projects.guidanceReasonTrashed",
};

function resolveSpaceGuidanceRejection(
  doc: ReturnType<typeof useInkadeDocument>["data"],
  guidanceData: ReturnType<typeof useInkadeGuidance>["data"],
  boundDocId: string | undefined,
): GuidanceRejectionReason | null {
  if (!boundDocId) return null;
  const rej = guidanceData?.rejections.find((r) => r.docId === boundDocId);
  if (rej) return rej.reason;
  if (!doc) return null;
  if (doc.trashedAt !== null) return "trashed";
  if (doc.kind !== "article") return "unsupported_kind";
  if (doc.trustTier !== undefined && doc.trustTier !== "owner_authored") return "untrusted_tier";
  if (!doc.ownerAttestedAt) return "missing_attestation";
  if (!doc.ownerAttestedHash) return "missing_hash";
  const expected = computeGuidanceContentHash(doc.title, doc.contentMarkdown).toLowerCase();
  return doc.ownerAttestedHash.toLowerCase() !== expected ? "hash_mismatch" : null;
}

export function SpaceGuidanceSection({
  space,
  isReadOnly,
}: SpaceGuidanceSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const docsQuery = useInkadeDocuments({ spaceId: space.id, kind: "article", limit: 100 });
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
  const unattestedReason = resolveSpaceGuidanceRejection(boundDocQuery.data, guidanceQuery.data, boundDocId);

  return (
    <section className="flex flex-col gap-2 rounded-xl border border-border/70 bg-card/50 p-3" data-testid="space-guidance-section">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{t("spaceHub.guidanceTitle")}</span>
        {boundDocId && unattestedReason ? (
          <Badge data-testid="space-guidance-unattested-badge" size="sm" variant="warning">
            <ShieldWarningIcon className="size-3" />
            <span>{GUIDANCE_ERROR_CODES.UNATTESTED}</span>
          </Badge>
        ) : boundDocId && boundDocQuery.data ? (
          <Badge data-testid="space-guidance-attested-badge" size="sm" variant="success">
            <ShieldCheckIcon className="size-3" />
            <span>{t("projects.guidanceAttestedBadge")}</span>
          </Badge>
        ) : null}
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
          <Button aria-label={t("common.contextOpen")} onClick={() => navigation.openDocument(boundDocId)} size="icon-xs" type="button" variant="ghost">
            <ArrowUpRightIcon className="size-3.5" />
          </Button>
        ) : null}
      </div>

      {boundDocId && unattestedReason && !isReadOnly ? (
        <div className="flex flex-col gap-1.5 rounded-lg border border-warning/40 bg-warning/10 p-2 text-[11px]" data-testid="space-guidance-unattested-banner">
          <p className="text-warning-text">
            {t("projects.guidanceUnattestedDesc", { reason: t(REASON_KEY_MAP[unattestedReason]) })}
          </p>
          <Button
            className="self-start"
            data-testid="space-guidance-attest-btn"
            loading={attestMutation.isPending}
            onClick={() =>
              attestMutation.mutate({
                documentId: boundDocId,
                ...(boundDocQuery.data ? { input: { expectedVersion: boundDocQuery.data.version } } : {}),
              })
            }
            size="xs"
            type="button"
            variant="secondary"
          >
            <ShieldCheckIcon className="size-3.5" />
            <span>{t("projects.guidanceReattestBtn")}</span>
          </Button>
        </div>
      ) : null}
    </section>
  );
}
