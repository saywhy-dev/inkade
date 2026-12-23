import { describe, expect, test } from "bun:test";
import {
  KNOWLEDGE_ROUTE_CONTRACT_MANIFEST,
  ATTEST_DOCUMENT_ENDPOINT,
  CREATE_DOCUMENT_ENDPOINT,
  DELETE_DOCUMENT_ENDPOINT,
  DELETE_PROPERTY_SCHEMA_ENDPOINT,
  DELETE_SHARE_LINK_ENDPOINT,
  DELETE_TAG_ENDPOINT,
  ENSURE_DAILY_DOCUMENT_ENDPOINT,
  EXPORT_DOCUMENT_ENDPOINT,
  EXPORT_WORKSPACE_ZIP_ENDPOINT,
  GET_ARTIFACT_RUNTIME_CONFIG_ENDPOINT,
  IMPORT_DOCX_ENDPOINT,
  LIST_DOCUMENT_ARTIFACTS_ENDPOINT,
  LIST_DOCUMENT_NODES_ENDPOINT,
  LIST_DOCUMENTS_ENDPOINT,
  LIST_OBJECTS_ENDPOINT,
  RESOLVE_GUIDANCE_ENDPOINT,
  RESTORE_DOCUMENT_REVISION_ENDPOINT,
  SEARCH_OUTLINE_NODES_ENDPOINT,
  type AttestDocumentInput,
  type ContractRequestInput,
  type QueryEntitiesInput,
} from "./index.ts";

describe("Domain Slice A endpoint descriptors", () => {
  test("runtime descriptors carry only method, path, and statuses", () => {
    expect(LIST_DOCUMENTS_ENDPOINT).toEqual({
      method: "GET",
      path: "/api/v1/documents",
      statuses: [200],
    });
    expect(CREATE_DOCUMENT_ENDPOINT).toEqual({
      method: "POST",
      path: "/api/v1/documents",
      statuses: [200, 201],
    });
    expect(ENSURE_DAILY_DOCUMENT_ENDPOINT).toEqual({
      method: "POST",
      path: "/api/v1/documents/daily/:date",
      statuses: [200, 201],
    });
    expect(RESTORE_DOCUMENT_REVISION_ENDPOINT).toEqual({
      method: "POST",
      path: "/api/v1/documents/:id/revisions/:version/restore",
      statuses: [200],
    });
    expect(DELETE_DOCUMENT_ENDPOINT.path).toBe("/api/v1/documents/:id");
    expect(LIST_DOCUMENT_NODES_ENDPOINT.method).toBe("GET");
    expect(SEARCH_OUTLINE_NODES_ENDPOINT.path).toBe("/api/v1/outline-nodes/search");
    expect(LIST_OBJECTS_ENDPOINT.statuses).toEqual([200]);
    expect(DELETE_PROPERTY_SCHEMA_ENDPOINT.path).toBe("/api/v1/property-schemas/:id");
    expect(DELETE_TAG_ENDPOINT.path).toBe("/api/v1/tags/:tag");
    expect(EXPORT_DOCUMENT_ENDPOINT.path).toBe("/api/v1/documents/:id/export");
    expect(IMPORT_DOCX_ENDPOINT.statuses).toEqual([201]);
    expect(EXPORT_WORKSPACE_ZIP_ENDPOINT.path).toBe("/api/v1/export/zip");
    expect(LIST_DOCUMENT_ARTIFACTS_ENDPOINT.path).toBe("/api/v1/documents/:id/artifacts");
    expect(GET_ARTIFACT_RUNTIME_CONFIG_ENDPOINT.method).toBe("GET");
    expect(DELETE_SHARE_LINK_ENDPOINT.path).toBe("/api/v1/share-links/:id");
    expect(RESOLVE_GUIDANCE_ENDPOINT.path).toBe("/api/v1/guidance/resolve");
    for (const descriptor of [
      LIST_DOCUMENTS_ENDPOINT,
      CREATE_DOCUMENT_ENDPOINT,
      LIST_DOCUMENT_NODES_ENDPOINT,
      LIST_OBJECTS_ENDPOINT,
      DELETE_TAG_ENDPOINT,
    ]) {
      expect(Object.keys(descriptor).sort()).toEqual(["method", "path", "statuses"]);
    }
  });

  test("query input types stay explicit (boolean, number, optional omission)", () => {
    const query: QueryEntitiesInput = {
      entityTypes: ["document", "task"],
      tags: ["alpha"],
      limit: 20,
    };
    expect(query.limit).toBe(20);
    expect(query.sortBy).toBeUndefined();
  });

  test("attest document contract shares expectedVersion/expectedContentHash body shape", () => {
    expect(ATTEST_DOCUMENT_ENDPOINT).toEqual({
      method: "POST",
      path: "/api/v1/documents/:id/attest",
      statuses: [200],
    });
    const attestBody: AttestDocumentInput = {
      expectedVersion: 3,
      expectedContentHash: "hash_abc",
    };
    const request: ContractRequestInput<typeof ATTEST_DOCUMENT_ENDPOINT> = {
      params: { id: "doc_1" },
      body: attestBody,
    };
    expect(request.body).toEqual(attestBody);
  });

  test("manifest exhaustively classifies every Domain Slice A route", () => {
    expect(KNOWLEDGE_ROUTE_CONTRACT_MANIFEST).toHaveLength(82);
    const keys = KNOWLEDGE_ROUTE_CONTRACT_MANIFEST.map(
      (entry) => `${entry.method} ${entry.path}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of KNOWLEDGE_ROUTE_CONTRACT_MANIFEST) {
      expect(entry.path.startsWith("/api/v1/")).toBe(true);
      expect(["GET", "POST", "PUT", "PATCH", "DELETE"]).toContain(entry.method);
      expect([
        "json_contract",
        "stream_with_json_input",
        "multipart_or_binary",
        "internal_or_auth_or_probe",
      ]).toContain(entry.category);
    }
    const byCategory = (category: string) =>
      KNOWLEDGE_ROUTE_CONTRACT_MANIFEST.filter((entry) => entry.category === category);
    expect(byCategory("json_contract")).toHaveLength(79);
    expect(byCategory("stream_with_json_input")).toEqual([
      {
        method: "GET",
        path: "/api/v1/documents/:id/export",
        category: "stream_with_json_input",
        reason:
          "Streams Markdown/HTML/DOCX export output while validating query parameters via contract schema",
      },
    ]);
    expect(byCategory("multipart_or_binary").map((entry) => `${entry.method} ${entry.path}`)).toEqual([
      "POST /api/v1/documents/import-docx",
      "GET /api/v1/export/zip",
    ]);
    expect(byCategory("internal_or_auth_or_probe")).toHaveLength(0);
    expect(keys).toContain("GET /api/v1/documents/:id/nodes");
    expect(keys).toContain("POST /api/v1/documents/:id/handoff");
    expect(keys).toContain("POST /api/v1/artifacts/:id/comments");
    expect(keys).toContain("DELETE /api/v1/entity-tags");
  });
});
