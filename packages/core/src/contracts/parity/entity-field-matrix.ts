/**
 * Canonical Entity Field Parity Matrix (`@inkade/core/parity`).
 *
 * Test-only contract matrix enumerating every required and optional field across the six core
 * replicated entities and the four persistence/migration/backup surfaces. Adding a field to any
 * core record type fails TypeScript compilation here until its disposition on all four planes is
 * explicitly recorded.
 *
 * Production code under `packages/*` (outside `packages/core/src/contracts/parity/`) and `apps/*`
 * must never value-import this module (enforced by `.dependency-cruiser.cjs` `parity-test-only`).
 *
 * Keep `ENTITY_FIELD_MATRIX` as a pure literal object (no spreads or computed keys) so
 * `scripts/lib/protected-paths-rules.ts` can audit additive-only changes statically.
 */
import { defineLiteralSet } from "../../domain-literals.ts";
import type { Document } from "../../types/document.ts";
import type { EntityLinkRecord } from "../../types/entity-link.ts";
import type { OutlineNode } from "../../types/outline.ts";
import type { ProjectRecord } from "../../types/project.ts";
import type { Space } from "../../types/space.ts";
import type { TaskRecord } from "../../types/task.ts";

export const PARITY_PLANES = /*#__PURE__*/ defineLiteralSet([
  "localVaultReadWrite",
  "firstBindRemoteCreate",
  "serverZipBackup",
  "mobileZipBackup",
]);
export type ParityPlane = (typeof PARITY_PLANES.values)[number];

export const PARITY_DISPOSITIONS = /*#__PURE__*/ defineLiteralSet([
  "roundtrip",
  "server_managed",
  "remapped",
  "unsupported_block_migration",
  "omitted_by_design",
]);
export type ParityDisposition = (typeof PARITY_DISPOSITIONS.values)[number];

export const PARITY_ENTITIES = /*#__PURE__*/ defineLiteralSet([
  "Space",
  "Document",
  "OutlineNode",
  "Project",
  "Task",
  "EntityLink",
]);
export type ParityEntity = (typeof PARITY_ENTITIES.values)[number];

export type FieldSurfaceEntry = {
  readonly [P in ParityPlane]: ParityDisposition;
};

export type FieldSurfaceMatrix<TRecord extends object> = {
  readonly [K in keyof Required<TRecord>]: FieldSurfaceEntry;
};

export interface EntityFieldMatrixShape {
  readonly Space: FieldSurfaceMatrix<Space>;
  readonly Document: FieldSurfaceMatrix<Document>;
  readonly OutlineNode: FieldSurfaceMatrix<OutlineNode>;
  readonly Project: FieldSurfaceMatrix<ProjectRecord>;
  readonly Task: FieldSurfaceMatrix<TaskRecord>;
  readonly EntityLink: FieldSurfaceMatrix<EntityLinkRecord>;
}

export const ENTITY_FIELD_MATRIX = {
  Space: {
    id: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    workspaceId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "remapped",
    },
    parentId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "remapped",
    },
    slug: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    name: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    icon: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    color: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    defaultKind: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    guidanceDocId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "remapped",
    },
    sortOrder: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    archivedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    createdAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "roundtrip",
    },
    updatedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "roundtrip",
    },
  },
  Document: {
    id: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "remapped",
    },
    workspaceId: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    spaceId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "remapped",
    },
    kind: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    visibility: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "server_managed",
      mobileZipBackup: "roundtrip",
    },
    trustTier: {
      localVaultReadWrite: "server_managed",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    ownerAttestedAt: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "omitted_by_design",
    },
    ownerAttestedBy: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "omitted_by_design",
    },
    ownerAttestedHash: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "omitted_by_design",
    },
    triage: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "omitted_by_design",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    title: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    icon: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    docStatus: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    slug: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    dailyDate: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    excerpt: {
      localVaultReadWrite: "remapped",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    tags: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    sourceUrl: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    sourceMeta: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "roundtrip",
    },
    properties: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    readingMinutes: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    version: {
      localVaultReadWrite: "server_managed",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "omitted_by_design",
    },
    pinned: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "roundtrip",
    },
    unreadAgentUpdate: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    lastEditedByType: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "omitted_by_design",
    },
    trashedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "roundtrip",
    },
    trashGeneration: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    createdAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    updatedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    contentMarkdown: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    contentText: {
      localVaultReadWrite: "remapped",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
  },
  OutlineNode: {
    id: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    documentId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "remapped",
    },
    parentNodeId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "remapped",
    },
    orderKey: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "remapped",
      mobileZipBackup: "remapped",
    },
    contentMarkdown: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "remapped",
    },
    contentText: {
      localVaultReadWrite: "remapped",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    noteMarkdown: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "remapped",
    },
    noteText: {
      localVaultReadWrite: "remapped",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    checked: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "remapped",
      mobileZipBackup: "remapped",
    },
    collapsed: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "unsupported_block_migration",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    authorType: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "unsupported_block_migration",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    authorId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "unsupported_block_migration",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    sourceBindingId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "unsupported_block_migration",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    mirrorOfNodeId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "unsupported_block_migration",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    mirrorCount: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "omitted_by_design",
    },
    rolledOverToDocId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "unsupported_block_migration",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    embeddedEntity: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "unsupported_block_migration",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    createdAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "omitted_by_design",
    },
    updatedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "omitted_by_design",
    },
    deletedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "omitted_by_design",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
  },
  Project: {
    id: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    workspaceId: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    spaceId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    slug: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    keyPrefix: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    name: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    summary: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    icon: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    color: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    status: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    leadId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    descriptionDocId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    guidanceDocId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    startDate: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    targetDate: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    properties: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    sortOrder: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    version: {
      localVaultReadWrite: "server_managed",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    archivedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    createdAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "roundtrip",
    },
    updatedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "roundtrip",
    },
  },
  Task: {
    id: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    workspaceId: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    spaceId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    projectId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    milestoneId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    parentTaskId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    treeDepth: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    sequenceNumber: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    taskKey: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    orderKey: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    title: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    descriptionMarkdown: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    descriptionText: {
      localVaultReadWrite: "remapped",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    statusId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    cancelRevertStatusId: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "unsupported_block_migration",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    priority: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    assigneeId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    delegatedBindingId: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "unsupported_block_migration",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    reporterId: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "unsupported_block_migration",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "omitted_by_design",
    },
    estimate: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    scheduledDate: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    scheduledEndDate: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    scheduledSlot: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    scheduledStartMin: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    durationMin: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    dueDate: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    dueTimeMin: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    timezone: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    recurrenceRule: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    recurrenceMode: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    spawnedNextTaskId: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "unsupported_block_migration",
      serverZipBackup: "omitted_by_design",
      mobileZipBackup: "omitted_by_design",
    },
    sourceKind: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    trustTier: {
      localVaultReadWrite: "server_managed",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "server_managed",
    },
    properties: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    tags: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    version: {
      localVaultReadWrite: "server_managed",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    completedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    canceledAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    trashedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    createdAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "roundtrip",
    },
    updatedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "roundtrip",
    },
  },
  EntityLink: {
    id: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    workspaceId: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    srcType: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    srcId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    srcSpaceId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    dstType: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    dstId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    dstSpaceId: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "remapped",
      mobileZipBackup: "roundtrip",
    },
    dstUnresolvedKey: {
      localVaultReadWrite: "omitted_by_design",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "omitted_by_design",
    },
    relationKind: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    anchor: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "roundtrip",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    reanchorStatus: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "remapped",
      serverZipBackup: "roundtrip",
      mobileZipBackup: "roundtrip",
    },
    version: {
      localVaultReadWrite: "server_managed",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "server_managed",
    },
    createdAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "roundtrip",
    },
    updatedAt: {
      localVaultReadWrite: "roundtrip",
      firstBindRemoteCreate: "server_managed",
      serverZipBackup: "server_managed",
      mobileZipBackup: "roundtrip",
    },
  },
} as const satisfies EntityFieldMatrixShape;
