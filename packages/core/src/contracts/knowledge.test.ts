import { describe, expect, test } from "bun:test";
import {
  KNOWLEDGE_ROUTE_CONTRACT_MANIFEST,
  attestDocumentEndpoint,
  createDocumentEndpoint,
  deleteDocumentEndpoint,
  deletePropertySchemaEndpoint,
  deleteShareLinkEndpoint,
  deleteTagEndpoint,
  ensureDailyDocumentEndpoint,
  exportDocumentEndpoint,
  exportWorkspaceZipEndpoint,
  getArtifactRuntimeConfigEndpoint,
  importDocxEndpoint,
  listDocumentArtifactsEndpoint,
  listDocumentNodesEndpoint,
  listDocumentsEndpoint,
  listObjectsEndpoint,
  resolveGuidanceEndpoint,
  restoreDocumentRevisionEndpoint,
  searchOutlineNodesEndpoint,
  type AttestDocumentInput,
  type ContractRequestInput,
  type QueryEntitiesInput,
} from "./index.ts";

describe("Domain Slice A endpoint descriptors", () => {
  test("runtime descriptors carry only method, path, and statuses", () => {
    expect(listDocumentsEndpoint).toEqual({
      method: "GET",
      path: "/api/v1/documents",
      statuses: [200],
    });
    expect(createDocumentEndpoint).toEqual({
      method: "POST",
      path: "/api/v1/documents",
      statuses: [200, 201],
    });
    expect(ensureDailyDocumentEndpoint).toEqual({
      method: "POST",
      path: "/api/v1/documents/daily/:date",
      statuses: [200, 201],
    });
    expect(restoreDocumentRevisionEndpoint).toEqual({
      method: "POST",
      path: "/api/v1/documents/:id/revisions/:version/restore",
      statuses: [200],
    });
    expect(deleteDocumentEndpoint.path).toBe("/api/v1/documents/:id");
    expect(listDocumentNodesEndpoint.method).toBe("GET");
    expect(searchOutlineNodesEndpoint.path).toBe("/api/v1/outline-nodes/search");
    expect(listObjectsEndpoint.statuses).toEqual([200]);
    expect(deletePropertySchemaEndpoint.path).toBe("/api/v1/property-schemas/:id");
    expect(deleteTagEndpoint.path).toBe("/api/v1/tags/:tag");
    expect(exportDocumentEndpoint.path).toBe("/api/v1/documents/:id/export");
    expect(importDocxEndpoint.statuses).toEqual([201]);
    expect(exportWorkspaceZipEndpoint.path).toBe("/api/v1/export/zip");
    expect(listDocumentArtifactsEndpoint.path).toBe("/api/v1/documents/:id/artifacts");
    expect(getArtifactRuntimeConfigEndpoint.method).toBe("GET");
    expect(deleteShareLinkEndpoint.path).toBe("/api/v1/share-links/:id");
    expect(resolveGuidanceEndpoint.path).toBe("/api/v1/guidance/resolve");
    for (const descriptor of [
      listDocumentsEndpoint,
      createDocumentEndpoint,
      listDocumentNodesEndpoint,
      listObjectsEndpoint,
      deleteTagEndpoint,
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
    expect(attestDocumentEndpoint).toEqual({
      method: "POST",
      path: "/api/v1/documents/:id/attest",
      statuses: [200],
    });
    const attestBody: AttestDocumentInput = {
      expectedVersion: 3,
      expectedContentHash: "hash_abc",
    };
    const request: ContractRequestInput<typeof attestDocumentEndpoint> = {
      params: { id: "doc_1" },
      body: attestBody,
    };
    expect(request.body).toEqual(attestBody);
  });

  test("manifest exhaustively classifies every Domain Slice A route", () => {
    expect(KNOWLEDGE_ROUTE_CONTRACT_MANIFEST).toHaveLength(81);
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
    expect(byCategory("json_contract")).toHaveLength(78);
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
