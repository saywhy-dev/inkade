import { describe, expect, test } from "bun:test";
import { ENTITY_FIELD_MATRIX, PARITY_ENTITIES, type ParityEntity } from "@inkade/core/parity";
import {
  STORED_ENTITY_FIELD_SPECS,
  type StoredReplicaEntityType,
} from "./replica-reader-primitives.ts";

const PARITY_TO_REPLICA_ENTITY: Readonly<Record<ParityEntity, StoredReplicaEntityType>> = {
  Space: "space",
  Document: "document",
  OutlineNode: "outline_node",
  Project: "project",
  Task: "task",
  EntityLink: "entity_link",
};

describe("STORED_ENTITY_FIELD_SPECS parity alignment", () => {
  test("covers all 16 StoredReplicaEntityMap entity kinds and aligns 1:1 with ENTITY_FIELD_MATRIX", () => {
    expect(Object.keys(STORED_ENTITY_FIELD_SPECS).sort()).toEqual([
      "attachment_meta",
      "document",
      "document_template",
      "entity_comment",
      "entity_link",
      "entity_property_schema",
      "entity_tag",
      "object_blob",
      "outline_node",
      "project",
      "project_milestone",
      "saved_view",
      "space",
      "task",
      "workflow_state",
      "workspace_tag",
    ]);

    for (const parityEntity of PARITY_ENTITIES.values) {
      const replicaType = PARITY_TO_REPLICA_ENTITY[parityEntity];
      const matrixKeys = Object.keys(ENTITY_FIELD_MATRIX[parityEntity]).sort();
      const specKeys = Object.keys(STORED_ENTITY_FIELD_SPECS[replicaType]).sort();
      expect(specKeys).toEqual(matrixKeys);
    }
  });
});
