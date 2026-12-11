import {
  asDocumentId,
  computeGuidanceContentHash,
  GUIDANCE_ERROR_CODES,
  type DocumentId,
  type DocumentSummary,
  type GuidanceRejectionReason,
  type ProjectRecord,
  type ResolvedHierarchicalGuidance,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useAttestDocumentOwnerMutation,
  useInkadeDocument,
  useInkadeProjectGuidance,
  useLocalFirstProjectMutations,
} from "@inkade/sdk/react";
import { Badge, Button, OptionalSelect, type SelectOption } from "@inkade/ui";
import { ArrowUpRightIcon, PanelRightOpenIcon, ShieldCheckIcon, ShieldWarningIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";

export interface ProjectGuidancePanelProps {
  readonly project: ProjectRecord;
  readonly spaceArticles: readonly DocumentSummary[];
  readonly readonly: boolean;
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

function detectLocalUnattestedReason(
  doc: ReturnType<typeof useInkadeDocument>["data"],
  resolved: ResolvedHierarchicalGuidance | undefined,
  docId: DocumentId,
): GuidanceRejectionReason | null {
  const fromResolved = resolved?.rejections.find((r) => r.docId === docId);
  if (fromResolved) return fromResolved.reason;
  if (!doc) return null;
  if (doc.trashedAt !== null) return "trashed";
  if (doc.kind !== "article") return "unsupported_kind";
  if (doc.trustTier !== undefined && doc.trustTier !== "owner_authored") return "untrusted_tier";
  if (!doc.ownerAttestedAt) return "missing_attestation";
  if (!doc.ownerAttestedHash) return "missing_hash";
  const expectedHash = computeGuidanceContentHash(doc.title, doc.contentMarkdown);
  return doc.ownerAttestedHash.toLowerCase() !== expectedHash.toLowerCase() ? "hash_mismatch" : null;
}

function GuidanceWarningBanner({
  reason,
  readonly,
  attesting,
  onAttest,
}: {
  readonly reason: GuidanceRejectionReason;
  readonly readonly: boolean;
  readonly attesting: boolean;
  readonly onAttest: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs"
      data-testid="project-guidance-unattested-banner"
    >
      <p className="min-w-0 flex-1 text-warning-text">
        {t("projects.guidanceUnattestedDesc", { reason: t(REASON_KEY_MAP[reason]) })}
      </p>
      {!readonly ? (
        <Button data-testid="project-guidance-attest-btn" loading={attesting} onClick={onAttest} size="xs" type="button" variant="secondary">
          <ShieldCheckIcon className="size-3.5" />
          <span>{t("projects.guidanceReattestBtn")}</span>
        </Button>
      ) : null}
    </div>
  );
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
  const unattestedReason = boundDocId
    ? detectLocalUnattestedReason(guidanceDocQuery.data, guidanceQuery.data, boundDocId)
    : null;
  const resolvedData = guidanceQuery.data;

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-4" data-testid="project-guidance-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">{t("projects.guidanceSectionTitle")}</h2>
          {boundDocId && unattestedReason ? (
            <Badge data-testid="project-guidance-unattested-badge" size="sm" variant="warning">
              <ShieldWarningIcon className="size-3" />
              <span>{GUIDANCE_ERROR_CODES.UNATTESTED}</span>
            </Badge>
          ) : boundDocId && guidanceDocQuery.data ? (
            <Badge data-testid="project-guidance-attested-badge" size="sm" variant="success">
              <ShieldCheckIcon className="size-3" />
              <span>{t("projects.guidanceAttestedBadge")}</span>
            </Badge>
          ) : null}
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
        <GuidanceWarningBanner
          attesting={attestMutation.isPending}
          onAttest={() => {
            const expectedVersion = guidanceDocQuery.data?.version;
            attestMutation.mutate({ documentId: boundDocId, ...(expectedVersion !== undefined ? { input: { expectedVersion } } : {}) });
          }}
          readonly={readonly}
          reason={unattestedReason}
        />
      ) : null}
    </section>
  );
}
