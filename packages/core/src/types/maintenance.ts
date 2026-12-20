import { z } from "zod";
import {
  documentIdSchema,
  spaceIdSchema,
  type AuditBatchId,
  type DocumentId,
  type SpaceId,
} from "../ids.ts";
import type { DocumentKind } from "./common.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const WORKSPACE_HEALTH_ISSUE_KINDS = /*#__PURE__*/ defineLiteralSet([
  "duplicate_docs",
  "broken_links_or_stale",
  "topic_cluster_toc",
]);
export type WorkspaceHealthIssueKind = (typeof WORKSPACE_HEALTH_ISSUE_KINDS.values)[number];

export const WORKSPACE_HEALTH_ACTIONS = /*#__PURE__*/ defineLiteralSet([
  "merge_duplicates",
  "archive_stale",
  "create_topic_toc",
]);
export type WorkspaceHealthAction = (typeof WORKSPACE_HEALTH_ACTIONS.values)[number];

export const workspaceHealthScanInputSchema = z.object({
  spaceId: spaceIdSchema.optional(),
  staleDays: z.number().int().min(1).max(3650).default(90),
});
export type WorkspaceHealthScanInput = z.input<typeof workspaceHealthScanInputSchema>;
export type ParsedWorkspaceHealthScanInput = z.output<typeof workspaceHealthScanInputSchema>;

export interface WorkspaceHealthFindingDoc {
  readonly id: DocumentId;
  readonly title: string;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind;
  readonly updatedAt: string;
  readonly sourceUrl?: string | undefined;
  readonly detail?: string | undefined;
}

export interface WorkspaceHealthFinding {
  readonly id: string;
  readonly kind: WorkspaceHealthIssueKind;
  readonly spaceId: SpaceId;
  readonly title: string;
  readonly summary: string;
  readonly suggestedAction: WorkspaceHealthAction;
  readonly primaryDocumentId?: DocumentId | undefined;
  readonly suggestedTocTitle?: string | undefined;
  readonly tag?: string | undefined;
  readonly documents: readonly WorkspaceHealthFindingDoc[];
}

export interface WorkspaceHealthScanCounts {
  readonly duplicate_docs: number;
  readonly broken_links_or_stale: number;
  readonly topic_cluster_toc: number;
}

export interface WorkspaceHealthScanResult {
  readonly scannedAt: string;
  readonly scannedDocumentCount: number;
  readonly staleDays: number;
  readonly counts: WorkspaceHealthScanCounts;
  readonly findings: readonly WorkspaceHealthFinding[];
}

export const workspaceHealthApplyInputSchema = z.object({
  action: z.enum(WORKSPACE_HEALTH_ACTIONS.values),
  spaceId: spaceIdSchema,
  documentIds: z.array(documentIdSchema).min(1).max(50),
  primaryDocumentId: documentIdSchema.optional(),
  tocTitle: z.string().trim().min(1).max(160).optional(),
  tag: z.string().trim().min(1).max(80).optional(),
});
export type WorkspaceHealthApplyInput = z.input<typeof workspaceHealthApplyInputSchema>;
export type ParsedWorkspaceHealthApplyInput = z.output<typeof workspaceHealthApplyInputSchema>;

export interface WorkspaceHealthApplyResult {
  readonly batchId: AuditBatchId;
  readonly action: WorkspaceHealthAction;
  readonly affectedDocumentIds: readonly DocumentId[];
  readonly createdDocumentId?: DocumentId | undefined;
  readonly summary: string;
}
