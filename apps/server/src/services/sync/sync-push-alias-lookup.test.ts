import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityPropertySchemaId,
  asLinkId,
  asObjectId,
  asSpaceId,
  asTaskId,
  type OpenEntityType,
} from "@inkade/core";
import type { SyncClientIdAliasRecord } from "@inkade/db";
import { asWorkspaceId } from "@inkade/core";
import { ClientAliasLookup } from "./sync-push-alias-lookup.ts";

function aliasRecord(
  entityType: OpenEntityType,
  clientEntityId: string,
  canonicalEntityId: string,
): SyncClientIdAliasRecord {
  return {
    workspaceId: asWorkspaceId("ws_alias_lookup"),
    principalKey: "user:owner",
    deviceClientId: "cli_alias_lookup",
    scopeHash: "scope_alias_lookup",
    entityType,
    clientEntityId,
    canonicalEntityId,
    createdAt: "2026-12-01T00:00:00.000Z",
  };
}

describe("ClientAliasLookup", () => {
  test("resolves direct entity aliases and returns the input when unmapped", () => {
    const lookup = new ClientAliasLookup([
      aliasRecord("document", "doc_client_1", "doc_canonical_1"),
      aliasRecord("space", "spc_client_1", "spc_canonical_1"),
      aliasRecord("task", "tsk_client_1", "tsk_canonical_1"),
      aliasRecord("entity_link", "lnk_client_1", "lnk_canonical_1"),
      aliasRecord("entity_property_schema", "eps_client_1", "eps_canonical_1"),
      aliasRecord("attachment_meta", "att_client_1", "att_canonical_1"),
      aliasRecord("object_blob", "ob_client_1", "ob_canonical_1"),
    ]);
    expect(lookup.resolve("document", "doc_client_1")).toBe("doc_canonical_1");
    expect(lookup.resolve("document", "doc_missing")).toBe("doc_missing");
    expect(lookup.resolve("unknown_type", "anything")).toBe("anything");
    expect(lookup.resolveEntityRefId("document", "doc_client_1")).toBe("doc_canonical_1");
    expect(lookup.doc(asDocumentId("doc_client_1"))).toBe(asDocumentId("doc_canonical_1"));
    expect(lookup.space(asSpaceId("spc_client_1"))).toBe(asSpaceId("spc_canonical_1"));
    expect(lookup.task(asTaskId("tsk_client_1"))).toBe(asTaskId("tsk_canonical_1"));
    expect(lookup.link(asLinkId("lnk_client_1"))).toBe(asLinkId("lnk_canonical_1"));
    expect(lookup.entityPropertySchema(asEntityPropertySchemaId("eps_client_1"))).toBe(
      asEntityPropertySchemaId("eps_canonical_1"),
    );
    expect(lookup.attachment("att_client_1")).toBe(asAttachmentId("att_canonical_1"));
    expect(lookup.objectBlob("ob_client_1")).toBe(lookup.entityAttachment("ob_client_1"));
  });

  test("parentObject prefers the direct alias for the same entity type", () => {
    const lookup = new ClientAliasLookup([
      aliasRecord("document", "doc_client_2", "doc_canonical_2"),
      aliasRecord("custom:asset", "doc_client_2", "obj_wrong_fallback"),
    ]);
    expect(lookup.parentObject("document", "doc_client_2")).toBe(asObjectId("doc_canonical_2"));
    expect(lookup.parentObject("document", "doc_unmapped")).toBe(asObjectId("doc_unmapped"));
  });

  test("parentObject falls back only through custom:* aliases for cross-type parent ids", () => {
    const lookup = new ClientAliasLookup([
      aliasRecord("document", "shared_parent_id", "doc_should_be_ignored"),
      aliasRecord("custom:asset", "shared_parent_id", "obj_custom_canonical"),
      aliasRecord("custom:other", "alias_only_parent", "obj_alias_fallback"),
    ]);
    expect(lookup.parentObject("custom:task_link", "shared_parent_id")).toBe(
      asObjectId("obj_custom_canonical"),
    );
    expect(lookup.parentObject("custom:task_link", "alias_only_parent")).toBe(
      asObjectId("obj_alias_fallback"),
    );
    expect(lookup.parentObject("custom:task_link", "unmapped_parent")).toBe(
      asObjectId("unmapped_parent"),
    );
    expect(lookup.parentObject("custom:task_link", "doc_unrelated")).toBe(
      asObjectId("doc_unrelated"),
    );
  });
});
