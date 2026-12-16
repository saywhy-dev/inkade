import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { sha256Hex, type DocumentRecord } from "@inkade/core";
import { unzipSync } from "fflate";
import { installWebDomHarness, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace, WEB_TEST_ISO } from "../../../test-utils/factories.ts";
import { clearUserScopedLocalStorage } from "../../../lib/user-scoped-storage.ts";
import {
  buildWebMarkdownExport,
  executeWebMarkdownExport,
  readWebMirrorExportBaseline,
  resolveWebMirrorExportBaselineStorageKey,
  WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY,
  WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY_PREFIX,
  type WebMirrorExportMode,
} from "./desktop-mirror-adapter.ts";

const TEST_SCOPE = { namespace: "test-namespace" } as const;

const LEGACY_FAKE_DIRECTORY_MANIFEST_KEY = "inkade:desktop:markdown-mirror-manifest:v1";

const SPACES = [makeTestSpace({ id: "spc_notes" as never, name: "Notes" })];

function makeDocument(index: number, overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: `doc_web_mirror_${index}`,
    workspaceId: "ws_default",
    spaceId: "spc_notes",
    kind: "article",
    visibility: "user",
    title: `Web Doc ${index}`,
    slug: `web-doc-${index}`,
    dailyDate: null,
    contentMarkdown: `# Web Doc ${index}\n\nBody ${index}\n`,
    contentJson: null,
    contentText: `Web Doc ${index} Body ${index}`,
    excerpt: `Body ${index}`,
    tags: ["mirror"],
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    trashedAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    ...overrides,
  } as unknown as DocumentRecord;
}

function makeDocuments(count: number): DocumentRecord[] {
  return Array.from({ length: count }, (_, index) => makeDocument(index + 1));
}

function markdownEntries(bytes: Uint8Array): Record<string, Uint8Array> {
  const entries = unzipSync(bytes);
  return Object.fromEntries(
    Object.entries(entries).filter(([name]) => name.endsWith(".md")),
  );
}

let harness: WebDomHarness;

beforeEach(() => {
  harness = installWebDomHarness({ locale: "en-US" });
  harness.window.localStorage.clear();
});

afterEach(() => {
  harness.window.localStorage.clear();
  harness.cleanup();
});

describe("web Markdown export honesty contract", () => {
  it("builds a complete, verifiable full snapshot whose manifest lists exactly the archived documents", () => {
    const docs = makeDocuments(6);
    const first = buildWebMarkdownExport({
      documents: docs,
      spaces: SPACES,
      mode: "full",
      baseline: null,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });

    expect(first.mode).toBe("full");
    expect(first.changed).toBe(true);
    expect(first.archiveBytes).not.toBeNull();
    expect(first.manifest).toMatchObject({
      kind: "inkade-markdown-export",
      scope: "markdown-only",
      mode: "full",
      seq: 1,
      baseManifestSha256: null,
      documentCount: 6,
      completeness: "complete",
      deletedPaths: [],
    });
    expect(first.manifest.files).toHaveLength(6);

    const entries = markdownEntries(first.archiveBytes!);
    expect(Object.keys(entries)).toHaveLength(6);
    for (const file of first.manifest.files) {
      const archived = entries[file.path];
      expect(archived).toBeDefined();
      expect(sha256Hex(archived!)).toBe(file.sha256);
    }
    // The manifest itself is hashed so the next incremental package can chain to it.
    expect(first.manifestSha256).toBe(sha256Hex(JSON.stringify(first.manifest)));
    expect(first.baseline).toMatchObject({ seq: 1, manifestSha256: first.manifestSha256 });
    expect(Object.keys(first.baseline.fileSha256ByPath)).toHaveLength(6);
  });

  it("chains an incremental package to the explicit baseline with a full deleted-paths list", () => {
    const docs = makeDocuments(6);
    const first = buildWebMarkdownExport({
      documents: docs,
      spaces: SPACES,
      mode: "full",
      baseline: null,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });
    const baseline = first.baseline;
    const editedDoc = makeDocument(2, {
      contentMarkdown: "# Web Doc 2\n\nEdited body\n",
      version: 2,
      updatedAt: "2026-12-07T02:00:00.000Z",
    });
    const nextDocs = [docs[0]!, editedDoc, docs[3]!];
    const deletedPaths = first.manifest.files
      .filter((file) => !nextDocs.some((doc) => doc.id === file.documentId))
      .map((file) => file.path);
    expect(deletedPaths).toHaveLength(3);

    const second = buildWebMarkdownExport({
      documents: nextDocs,
      spaces: SPACES,
      mode: "incremental",
      baseline,
      nowIso: () => "2026-12-07T02:05:00.000Z",
    });

    expect(second.mode).toBe("incremental");
    expect(second.manifest.seq).toBe(2);
    expect(second.manifest.baseManifestSha256).toBe(first.manifestSha256);
    expect([...second.manifest.deletedPaths].sort()).toEqual([...deletedPaths].sort());
    expect(second.manifest.files).toHaveLength(1);
    expect(second.manifest.files[0]?.documentId).toBe(editedDoc.id);
    expect(second.manifest.documentCount).toBe(3);
    const entries = markdownEntries(second.archiveBytes!);
    expect(Object.keys(entries)).toEqual([second.manifest.files[0]!.path]);
    expect(new TextDecoder().decode(entries[second.manifest.files[0]!.path])).toContain(
      "Edited body",
    );
    expect(second.baseline.seq).toBe(2);
  });

  it("reports an unchanged incremental run without inventing an archive or advancing the chain", () => {
    const docs = makeDocuments(6);
    const first = buildWebMarkdownExport({
      documents: docs,
      spaces: SPACES,
      mode: "full",
      baseline: null,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });
    const repeat = buildWebMarkdownExport({
      documents: docs,
      spaces: SPACES,
      mode: "incremental",
      baseline: first.baseline,
      nowIso: () => "2026-12-07T01:05:00.000Z",
    });

    expect(repeat.changed).toBe(false);
    expect(repeat.archiveBytes).toBeNull();
    // An unchanged run returns the last committed baseline verbatim: no new manifest is invented.
    expect(repeat.manifest).toEqual(first.manifest);
    expect(repeat.manifest.seq).toBe(first.manifest.seq);
    expect(repeat.manifestSha256).toBe(first.manifestSha256);
    expect(repeat.baseline).toEqual(first.baseline);
  });

  it("falls back to a full snapshot when an incremental export has no baseline", () => {
    const docs = makeDocuments(2);
    const exported = buildWebMarkdownExport({
      documents: docs,
      spaces: SPACES,
      mode: "incremental",
      baseline: null,
      nowIso: () => "2026-12-07T01:00:00.000Z",
    });
    expect(exported.mode).toBe("full");
    expect(exported.manifest.baseManifestSha256).toBeNull();
    expect(exported.manifest.files).toHaveLength(2);
  });

  it("exports from the live client and persists only verifiable export metadata, never a fake directory mirror", async () => {
    const docs = makeDocuments(6);
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (/\/api\/v1\/documents\/[^/?]+$/.test(url)) {
        const id = url.split("/").pop();
        const document = docs.find((doc) => doc.id === id) ?? docs[0]!;
        return Promise.resolve(jsonResponse({ document }));
      }
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(jsonResponse({ documents: docs }));
      }
      return Promise.resolve(jsonResponse({}));
    });

    const mode: WebMirrorExportMode = "full";
    const result = await executeWebMarkdownExport({
      client,
      spaces: SPACES,
      mode,
      scope: TEST_SCOPE,
    });

    expect(result.manifest.files).toHaveLength(6);
    expect(result.archiveBytes).not.toBeNull();
    expect(result.downloaded).toBe(true);

    const stored = readWebMirrorExportBaseline(TEST_SCOPE);
    expect(stored).not.toBeNull();
    expect(stored!.seq).toBe(1);
    expect(stored!.manifestSha256).toBe(result.manifestSha256);
    expect(Object.keys(stored!.fileSha256ByPath)).toHaveLength(6);
    expect(window.localStorage.getItem(WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY_PREFIX + "ns:test-namespace")).not.toBeNull();
    expect(window.localStorage.getItem(WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY)).toBeNull();

    // No fabricated local-directory mirror state: the browser has no persistent folder access.
    const legacyKeys = Object.keys(window.localStorage).filter((key) =>
      key.startsWith(LEGACY_FAKE_DIRECTORY_MANIFEST_KEY),
    );
    expect(legacyKeys).toEqual([]);
    const mirrorStateKeys = Object.keys(window.localStorage).filter((key) =>
      key.startsWith("inkade:desktop:markdown-mirror-manifest"),
    );
    expect(mirrorStateKeys).toEqual([]);
  });

  it("does not download an empty incremental package when nothing changed", async () => {
    const docs = makeDocuments(3);
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (/\/api\/v1\/documents\/[^/?]+$/.test(url)) {
        const id = url.split("/").pop();
        const document = docs.find((doc) => doc.id === id) ?? docs[0]!;
        return Promise.resolve(jsonResponse({ document }));
      }
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(jsonResponse({ documents: docs }));
      }
      return Promise.resolve(jsonResponse({}));
    });

    const first = await executeWebMarkdownExport({ client, spaces: SPACES, mode: "full", scope: TEST_SCOPE });
    expect(first.downloaded).toBe(true);

    const second = await executeWebMarkdownExport({ client, spaces: SPACES, mode: "incremental", scope: TEST_SCOPE });
    expect(second.changed).toBe(false);
    expect(second.downloaded).toBe(false);
    expect(readWebMirrorExportBaseline(TEST_SCOPE)!.seq).toBe(1);
  });

  it("isolates incremental baselines per identity and wipes every scope on sign-out", async () => {
    const docs = makeDocuments(4);
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (/\/api\/v1\/documents\/[^/?]+$/.test(url)) {
        const id = url.split("/").pop();
        return Promise.resolve(jsonResponse({ document: docs.find((doc) => doc.id === id) ?? docs[0]! }));
      }
      if (url.includes("/api/v1/documents")) return Promise.resolve(jsonResponse({ documents: docs }));
      return Promise.resolve(jsonResponse({}));
    });

    const scopeA = { namespace: "workspace-A" };
    const scopeB = { namespace: "workspace-B" };
    const firstA = await executeWebMarkdownExport({ client, spaces: SPACES, mode: "full", scope: scopeA });
    expect(firstA.mode).toBe("full");
    expect(firstA.seq).toBe(1);
    const keyA = resolveWebMirrorExportBaselineStorageKey(scopeA)!;
    const keyB = resolveWebMirrorExportBaselineStorageKey(scopeB)!;
    expect(keyA).toBe(`${WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY_PREFIX}ns:workspace-A`);
    expect(keyA).not.toBe(keyB);

    const firstB = await executeWebMarkdownExport({ client, spaces: SPACES, mode: "incremental", scope: scopeB });
    // B has no baseline of its own, so an incremental request must honestly become a full seq=1.
    expect(firstB.mode).toBe("full");
    expect(firstB.seq).toBe(1);
    expect(firstB.manifest.baseManifestSha256).toBeNull();
    expect(readWebMirrorExportBaseline(scopeA)!.seq).toBe(1);
    expect(readWebMirrorExportBaseline(scopeB)!.seq).toBe(1);
    expect(window.localStorage.getItem(WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY)).toBeNull();

    // A legacy unscoped key from before the isolation fix is also wiped on sign-out.
    window.localStorage.setItem(WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY, "legacy-baseline");
    clearUserScopedLocalStorage();
    expect(window.localStorage.getItem(keyA)).toBeNull();
    expect(window.localStorage.getItem(keyB)).toBeNull();
    expect(window.localStorage.getItem(WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY)).toBeNull();
    expect(
      Object.keys(window.localStorage).filter((key) =>
        key.startsWith(WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY_PREFIX),
      ),
    ).toEqual([]);
  });
});

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}
