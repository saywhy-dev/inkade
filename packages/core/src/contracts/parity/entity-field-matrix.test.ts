import { describe, expect, test } from "bun:test";
import corePackageJson from "../../../package.json" with { type: "json" };
import type { Document } from "../../types/document.ts";
import type { EntityLinkRecord } from "../../types/entity-link.ts";
import type { OutlineNode } from "../../types/outline.ts";
import type { ProjectRecord } from "../../types/project.ts";
import type { Space } from "../../types/space.ts";
import type { TaskRecord } from "../../types/task.ts";
import {
  ENTITY_FIELD_MATRIX,
  PARITY_DISPOSITIONS,
  PARITY_ENTITIES,
  PARITY_PLANES,
  type ParityDisposition,
} from "./entity-field-matrix.ts";

const SPACE_KEYS = {
  id: true,
  workspaceId: true,
  parentId: true,
  slug: true,
  name: true,
  icon: true,
  color: true,
  defaultKind: true,
  guidanceDocId: true,
  sortOrder: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Record<keyof Required<Space>, true>;

const DOCUMENT_KEYS = {
  id: true,
  workspaceId: true,
  spaceId: true,
  kind: true,
  visibility: true,
  trustTier: true,
  ownerAttestedAt: true,
  ownerAttestedBy: true,
  ownerAttestedHash: true,
  triage: true,
  title: true,
  icon: true,
  docStatus: true,
  slug: true,
  dailyDate: true,
  excerpt: true,
  tags: true,
  sourceUrl: true,
  sourceMeta: true,
  properties: true,
  readingMinutes: true,
  version: true,
  pinned: true,
  unreadAgentUpdate: true,
  lastEditedByType: true,
  trashedAt: true,
  trashGeneration: true,
  createdAt: true,
  updatedAt: true,
  contentMarkdown: true,
  contentText: true,
} as const satisfies Record<keyof Required<Document>, true>;

const OUTLINE_NODE_KEYS = {
  id: true,
  documentId: true,
  parentNodeId: true,
  orderKey: true,
  contentMarkdown: true,
  contentText: true,
  noteMarkdown: true,
  noteText: true,
  checked: true,
  collapsed: true,
  authorType: true,
  authorId: true,
  sourceBindingId: true,
  mirrorOfNodeId: true,
  mirrorCount: true,
  rolledOverToDocId: true,
  embeddedEntity: true,
  createdAt: true,
  updatedAt: true,
  deletedAt: true,
} as const satisfies Record<keyof Required<OutlineNode>, true>;

const PROJECT_KEYS = {
  id: true,
  workspaceId: true,
  spaceId: true,
  slug: true,
  keyPrefix: true,
  name: true,
  summary: true,
  icon: true,
  color: true,
  status: true,
  leadId: true,
  descriptionDocId: true,
  guidanceDocId: true,
  startDate: true,
  targetDate: true,
  properties: true,
  sortOrder: true,
  version: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Record<keyof Required<ProjectRecord>, true>;

const TASK_KEYS = {
  id: true,
  workspaceId: true,
  spaceId: true,
  projectId: true,
  milestoneId: true,
  parentTaskId: true,
  treeDepth: true,
  sequenceNumber: true,
  taskKey: true,
  orderKey: true,
  title: true,
  descriptionMarkdown: true,
  descriptionText: true,
  statusId: true,
  cancelRevertStatusId: true,
  priority: true,
  assigneeId: true,
  delegatedBindingId: true,
  reporterId: true,
  estimate: true,
  scheduledDate: true,
  scheduledEndDate: true,
  scheduledSlot: true,
  scheduledStartMin: true,
  durationMin: true,
  dueDate: true,
  dueTimeMin: true,
  timezone: true,
  recurrenceRule: true,
  recurrenceMode: true,
  spawnedNextTaskId: true,
  sourceKind: true,
  trustTier: true,
  properties: true,
  tags: true,
  version: true,
  completedAt: true,
  canceledAt: true,
  trashedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Record<keyof Required<TaskRecord>, true>;

const ENTITY_LINK_KEYS = {
  id: true,
  workspaceId: true,
  srcType: true,
  srcId: true,
  srcSpaceId: true,
  dstType: true,
  dstId: true,
  dstSpaceId: true,
  dstUnresolvedKey: true,
  relationKind: true,
  anchor: true,
  reanchorStatus: true,
  version: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Record<keyof Required<EntityLinkRecord>, true>;

const EXPECTED_KEYS_BY_ENTITY = {
  Space: Object.keys(SPACE_KEYS).sort(),
  Document: Object.keys(DOCUMENT_KEYS).sort(),
  OutlineNode: Object.keys(OUTLINE_NODE_KEYS).sort(),
  Project: Object.keys(PROJECT_KEYS).sort(),
  Task: Object.keys(TASK_KEYS).sort(),
  EntityLink: Object.keys(ENTITY_LINK_KEYS).sort(),
} as const;

describe("@inkade/core/parity Entity Field Parity Matrix", () => {
  test("covers all 6 entities and aligns 1:1 with canonical record key sets", () => {
    expect(Object.keys(ENTITY_FIELD_MATRIX).sort()).toEqual([...PARITY_ENTITIES.values].sort());

    for (const entity of PARITY_ENTITIES.values) {
      const actualKeys = Object.keys(ENTITY_FIELD_MATRIX[entity]).sort();
      expect(actualKeys).toEqual([...EXPECTED_KEYS_BY_ENTITY[entity]]);
    }
  });

  test("assigns exactly the 4 parity planes and a valid disposition to every field cell", () => {
    const expectedPlanes = [...PARITY_PLANES.values].sort();
    const seenDispositions = new Set<ParityDisposition>();

    for (const entity of PARITY_ENTITIES.values) {
      const entityMatrix = ENTITY_FIELD_MATRIX[entity] as Readonly<
        Record<string, Readonly<Record<string, string>>>
      >;
      for (const [field, entry] of Object.entries(entityMatrix)) {
        expect(Object.keys(entry).sort(), `${entity}.${field} planes`).toEqual(expectedPlanes);
        for (const plane of PARITY_PLANES.values) {
          const disposition = entry[plane];
          expect(
            PARITY_DISPOSITIONS.is(disposition),
            `${entity}.${field}.${plane} invalid disposition "${String(disposition)}"`,
          ).toBe(true);
          if (PARITY_DISPOSITIONS.is(disposition)) {
            seenDispositions.add(disposition);
          }
        }
      }
    }

    for (const required of [
      "roundtrip",
      "server_managed",
      "remapped",
      "unsupported_block_migration",
      "omitted_by_design",
    ] as const) {
      expect(seenDispositions.has(required), `missing disposition ${required}`).toBe(true);
    }
  });

  test("maintains matrix self-consistency invariants across identities and blockers", () => {
    for (const entity of PARITY_ENTITIES.values) {
      const entityMatrix = ENTITY_FIELD_MATRIX[entity] as Readonly<
        Record<string, Readonly<Record<string, ParityDisposition>>>
      >;
      expect(entityMatrix["id"]?.["localVaultReadWrite"]).toBe("roundtrip");
      expect(entityMatrix["id"]?.["firstBindRemoteCreate"]).toBe("remapped");
      expect(entityMatrix["id"]?.["serverZipBackup"]).toBe("roundtrip");
      expect(entityMatrix["id"]?.["mobileZipBackup"]).not.toBe("omitted_by_design");
    }

    const blockers: string[] = [];
    for (const entity of PARITY_ENTITIES.values) {
      const entityMatrix = ENTITY_FIELD_MATRIX[entity] as Readonly<
        Record<string, Readonly<Record<string, ParityDisposition>>>
      >;
      for (const [field, entry] of Object.entries(entityMatrix)) {
        if (entry["firstBindRemoteCreate"] === "unsupported_block_migration") {
          blockers.push(`${entity}.${field}`);
        }
      }
    }
    expect(blockers.sort()).toEqual([
      "OutlineNode.authorId",
      "OutlineNode.authorType",
      "OutlineNode.collapsed",
      "OutlineNode.embeddedEntity",
      "OutlineNode.mirrorOfNodeId",
      "OutlineNode.rolledOverToDocId",
      "OutlineNode.sourceBindingId",
      "Task.cancelRevertStatusId",
      "Task.delegatedBindingId",
      "Task.reporterId",
      "Task.spawnedNextTaskId",
    ]);
  });

  test("exports ./parity as the 9th subpath in packages/core/package.json", () => {
    expect(Object.keys(corePackageJson.exports)).toHaveLength(9);
    expect(corePackageJson.exports["./parity"]).toBe("./src/contracts/parity/entity-field-matrix.ts");
  });
});
