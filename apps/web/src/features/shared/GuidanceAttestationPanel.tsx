import {
  computeGuidanceContentHash,
  CONTENT_TRUST_TIERS,
  DOCUMENT_KINDS,
  GUIDANCE_ERROR_CODES,
  type ContentTrustTier,
  type DocumentKind,
  type GuidanceRejectionReason,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, InlineCallout } from "@inkade/ui";
import { ShieldCheckIcon, ShieldWarningIcon } from "@inkade/ui/icons";
import type React from "react";

/** The document fields needed to infer a local guidance rejection without an API round-trip. */
export interface GuidanceAttestationDocument {
  readonly title: string;
  readonly contentMarkdown: string;
  readonly trashedAt: string | null;
  readonly kind: DocumentKind;
  readonly trustTier?: ContentTrustTier | null | undefined;
  readonly ownerAttestedAt?: string | null | undefined;
  readonly ownerAttestedHash?: string | null | undefined;
}

export interface GuidanceRejectionLike {
  readonly docId: string;
  readonly reason: GuidanceRejectionReason;
}

export interface GuidanceResolutionLike {
  readonly rejections: readonly GuidanceRejectionLike[];
}

type GuidanceReasonKey =
  | "projects.guidanceReasonUntrustedTier"
  | "projects.guidanceReasonMissingAttestation"
  | "projects.guidanceReasonMissingHash"
  | "projects.guidanceReasonHashMismatch"
  | "projects.guidanceReasonUnsupportedKind"
  | "projects.guidanceReasonTrashed";

const GUIDANCE_REASON_LABEL_KEYS: Readonly<Record<GuidanceRejectionReason, GuidanceReasonKey>> = {
  untrusted_tier: "projects.guidanceReasonUntrustedTier",
  missing_attestation: "projects.guidanceReasonMissingAttestation",
  missing_hash: "projects.guidanceReasonMissingHash",
  hash_mismatch: "projects.guidanceReasonHashMismatch",
  unsupported_kind: "projects.guidanceReasonUnsupportedKind",
  trashed: "projects.guidanceReasonTrashed",
};

/**
 * Single source of truth for "why is this guidance document not in effect".
 * Spaces and projects used to carry two near-identical copies of this inference.
 */
export function resolveGuidanceRejection(
  doc: GuidanceAttestationDocument | null | undefined,
  resolved: GuidanceResolutionLike | null | undefined,
  boundDocId: string | null | undefined,
): GuidanceRejectionReason | null {
  if (!boundDocId) return null;
  const fromServer = resolved?.rejections.find((r) => r.docId === boundDocId);
  if (fromServer) return fromServer.reason;
  if (!doc) return null;
  if (doc.trashedAt !== null) return "trashed";
  if (doc.kind !== DOCUMENT_KINDS.byKey.Article) return "unsupported_kind";
  if (doc.trustTier && doc.trustTier !== CONTENT_TRUST_TIERS.byKey.OwnerAuthored) return "untrusted_tier";
  if (!doc.ownerAttestedAt) return "missing_attestation";
  if (!doc.ownerAttestedHash) return "missing_hash";
  const expected = computeGuidanceContentHash(doc.title, doc.contentMarkdown).toLowerCase();
  return doc.ownerAttestedHash.toLowerCase() !== expected ? "hash_mismatch" : null;
}

export function GuidanceAttestationBadge({
  boundDocId,
  doc,
  rejection,
  testIdPrefix,
}: {
  readonly boundDocId: string | null | undefined;
  readonly doc: unknown;
  readonly rejection: GuidanceRejectionReason | null;
  readonly testIdPrefix: string;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!boundDocId || (!rejection && !doc)) return null;
  if (rejection) {
    return (
      <Badge data-testid={`${testIdPrefix}-unattested-badge`} size="sm" variant="warning">
        <ShieldWarningIcon className="size-3" />
        <span>{GUIDANCE_ERROR_CODES.UNATTESTED}</span>
      </Badge>
    );
  }
  return (
    <Badge data-testid={`${testIdPrefix}-attested-badge`} size="sm" variant="success">
      <ShieldCheckIcon className="size-3" />
      <span>{t("projects.guidanceAttestedBadge")}</span>
    </Badge>
  );
}

export interface GuidanceAttestationPanelProps {
  readonly rejection: GuidanceRejectionReason;
  readonly readonly: boolean;
  readonly attesting: boolean;
  readonly onAttest: () => void;
  readonly testIdPrefix: string;
  readonly compact?: boolean | undefined;
}

/** Shared rejection explanation + one-click re-attestation control for Space and Project guidance. */
export function GuidanceAttestationPanel({
  rejection,
  readonly,
  attesting,
  onAttest,
  testIdPrefix,
  compact = false,
}: GuidanceAttestationPanelProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <InlineCallout
      actions={
        !readonly ? (
          <Button
            className={compact ? "self-start" : undefined}
            data-testid={`${testIdPrefix}-attest-btn`}
            loading={attesting}
            onClick={onAttest}
            size="xs"
            type="button"
            variant="secondary"
          >
            <ShieldCheckIcon className="size-3.5" />
            <span>{t("projects.guidanceReattestBtn")}</span>
          </Button>
        ) : null
      }
      className={compact ? "flex-col items-stretch gap-1.5 p-2" : "flex-wrap justify-between px-3 py-2"}
      testId={`${testIdPrefix}-unattested-banner`}
      tone="warning"
    >
      {t("projects.guidanceUnattestedDesc", { reason: t(GUIDANCE_REASON_LABEL_KEYS[rejection]) })}
    </InlineCallout>
  );
}
