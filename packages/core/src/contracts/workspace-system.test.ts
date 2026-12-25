import { describe, expect, test } from "bun:test";
import * as workspaceSystemContracts from "./workspace-system.ts";
import {
  GET_ADMIN_MEMORY_DIAGNOSTICS_ENDPOINT,
  GET_HEALTH_ENDPOINT,
  GET_PDF_ASSET_FILE_ENDPOINT,
  GET_SEARCH_ENDPOINT,
  GET_SESSION_BOOT_ENDPOINT,
  POST_ATTACHMENTS_UPLOAD_ENDPOINT,
  POST_PDF_UPLOAD_ENDPOINT,
  POST_SYNC_BLOB_CHUNK_ENDPOINT,
  POST_SYNC_CHECKSUMS_ENDPOINT,
  POST_SYNC_PULL_ENDPOINT,
  POST_SYNC_PUSH_ENDPOINT,
  POST_VIEWS_QUERY_ENDPOINT,
  WORKSPACE_SYSTEM_ROUTE_CONTRACT_MANIFEST,
} from "./workspace-system.ts";
import type { ContractRequestInput, RouteContractManifestEntry } from "./endpoint.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

interface RuntimeDescriptor {
  readonly method: string;
  readonly path: string;
  readonly statuses: readonly number[];
}

function isRuntimeDescriptor(value: unknown): value is RuntimeDescriptor {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<RuntimeDescriptor>;
  return (
    typeof candidate.method === "string" &&
    typeof candidate.path === "string" &&
    Array.isArray(candidate.statuses)
  );
}

describe("Domain Slice C workspace-system contracts", () => {
  test("manifest enumerates all Slice C routes with valid categories and no duplicates", () => {
    const manifest = WORKSPACE_SYSTEM_ROUTE_CONTRACT_MANIFEST;
    expect(manifest).toHaveLength(152);

    const seen = new Set<string>();
    for (const entry of manifest) {
      expect(entry.path.startsWith("/api/v1/")).toBe(true);
      expect([
        "json_contract",
        "stream_with_json_input",
        "multipart_or_binary",
        "internal_or_auth_or_probe",
      ]).toContain(entry.category);
      const key = `${entry.method} ${entry.path}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }

    const byCategory = new Map<string, number>();
    for (const entry of manifest) {
      byCategory.set(entry.category, (byCategory.get(entry.category) ?? 0) + 1);
    }
    expect(byCategory.get("json_contract")).toBe(131);
    expect(byCategory.get("stream_with_json_input")).toBe(8);
    expect(byCategory.get("multipart_or_binary")).toBe(9);
    expect(byCategory.get("internal_or_auth_or_probe")).toBe(4);
  });

  test("every manifest route has a descriptor and every descriptor route is manifested", () => {
    const manifestKeys = new Set(
      WORKSPACE_SYSTEM_ROUTE_CONTRACT_MANIFEST.map(
        (entry: RouteContractManifestEntry) => `${entry.method} ${entry.path}`,
      ),
    );
    const descriptorEntries = Object.entries(workspaceSystemContracts).flatMap(
      ([name, value]) =>
        name.endsWith("_ENDPOINT") && isRuntimeDescriptor(value)
          ? [[name, value] as const]
          : [],
    );

    const descriptorKeys = new Set<string>();
    for (const [, descriptor] of descriptorEntries) {
      const key = `${descriptor.method} ${descriptor.path}`;
      descriptorKeys.add(key);
      expect(manifestKeys.has(key)).toBe(true);
    }

    for (const entry of WORKSPACE_SYSTEM_ROUTE_CONTRACT_MANIFEST) {
      if (entry.method === "GET" && entry.path === "/api/v1/events") continue;
      expect(descriptorKeys.has(`${entry.method} ${entry.path}`)).toBe(true);
    }
  });

  test("every Slice C runtime descriptor exposes only method, path, and statuses", () => {
    const descriptors: RuntimeDescriptor[] = [];
    for (const [name, value] of Object.entries(workspaceSystemContracts)) {
      if (name.endsWith("_ENDPOINT") && isRuntimeDescriptor(value)) {
        descriptors.push(value);
      }
    }
    expect(descriptors.length).toBeGreaterThan(0);
    for (const descriptor of descriptors) {
      expect(Object.keys(descriptor).sort()).toEqual(["method", "path", "statuses"]);
    }
  });

  test("session boot, health, PDF stream, and sync chunk descriptors keep wire status contracts", () => {
    expect(GET_SESSION_BOOT_ENDPOINT.method).toBe("GET");
    expect(GET_SESSION_BOOT_ENDPOINT.path).toBe("/api/v1/session/boot");
    expect(GET_SESSION_BOOT_ENDPOINT.statuses).toEqual([200]);

    expect(GET_ADMIN_MEMORY_DIAGNOSTICS_ENDPOINT.method).toBe("GET");
    expect(GET_ADMIN_MEMORY_DIAGNOSTICS_ENDPOINT.path).toBe("/api/v1/admin/memory-diagnostics");
    expect(GET_ADMIN_MEMORY_DIAGNOSTICS_ENDPOINT.statuses).toEqual([200]);

    expect(GET_HEALTH_ENDPOINT.statuses).toEqual([200, 503]);
    expect(GET_PDF_ASSET_FILE_ENDPOINT.path).toBe("/api/v1/pdf-assets/:assetId/file");
    expect(GET_PDF_ASSET_FILE_ENDPOINT.statuses).toEqual([200, 206]);
    expect(POST_SYNC_BLOB_CHUNK_ENDPOINT.statuses).toEqual([200, 201]);

    // Compile-time request input contract parity checks (Zod-free descriptors)
    const searchReq: ContractRequestInput<typeof GET_SEARCH_ENDPOINT> = {
      query: { q: "nebula", allowedTrustTiers: ["owner_authored", "agent_authored"] },
    };
    const syncPullMinimal: ContractRequestInput<typeof POST_SYNC_PULL_ENDPOINT> = {
      body: { clientId: "cli_minimal" },
    };
    const syncChecksumsManual: ContractRequestInput<typeof POST_SYNC_CHECKSUMS_ENDPOINT> = {
      body: { clientId: "cli_chk", clientSyncSeq: 1, syncEpoch: "ep_1", manual: true },
    };
    const syncPushReadonly: ContractRequestInput<typeof POST_SYNC_PUSH_ENDPOINT> = {
      body: { clientId: "cli_push", mutations: [] as const },
    };
    const attachmentJson: ContractRequestInput<typeof POST_ATTACHMENTS_UPLOAD_ENDPOINT> = {
      body: {
        filename: "doc.txt",
        contentBase64: "YQ==",
        sha256: "a".repeat(64),
      },
    };
    const pdfJson: ContractRequestInput<typeof POST_PDF_UPLOAD_ENDPOINT> = {
      body: {
        filename: "paper.pdf",
        contentBase64: "JVBERi0=",
      },
    };
    const viewQueryReq: ContractRequestInput<typeof POST_VIEWS_QUERY_ENDPOINT> = {
      body: {
        limit: 25,
        offset: 0,
      },
    };
    type _ViewQueryLimitIsStrictNumber = Expect<
      Equal<ContractRequestInput<typeof POST_VIEWS_QUERY_ENDPOINT>["body"]["limit"], number | undefined>
    >;
    type _ViewQueryOffsetIsStrictNumber = Expect<
      Equal<ContractRequestInput<typeof POST_VIEWS_QUERY_ENDPOINT>["body"]["offset"], number | undefined>
    >;
    const _assertViewQueryStrictTypes: [_ViewQueryLimitIsStrictNumber, _ViewQueryOffsetIsStrictNumber] = [
      true,
      true,
    ];
    void _assertViewQueryStrictTypes;
    expect(searchReq.query?.allowedTrustTiers).toHaveLength(2);
    expect(syncPullMinimal.body.clientId).toBe("cli_minimal");
    expect(syncChecksumsManual.body.manual).toBe(true);
    expect(syncPushReadonly.body.clientId).toBe("cli_push");
    expect(attachmentJson.body.filename).toBe("doc.txt");
    expect(pdfJson.body.filename).toBe("paper.pdf");
    expect(viewQueryReq.body.limit).toBe(25);
  });
});
