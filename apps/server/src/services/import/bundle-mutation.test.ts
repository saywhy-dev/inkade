import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import { INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH } from "@inkade/core";
import { parseImportBundle } from "./bundle.ts";

const enc = new TextEncoder();

describe("import bundle mutation hardening", () => {
  test("retains only declared obsidian attachment blobs and excludes undeclared or non-obsidian blobs", () => {
    const declaredBytes = new Uint8Array([1, 2, 3]);
    const declaredSha = createHash("sha256").update(declaredBytes).digest("hex");
    const declaredPath = `objects/blobs/${declaredSha}`;
    const undeclaredPath = `objects/blobs/${"b".repeat(64)}`;
    const validManifest = JSON.stringify({
      version: 1,
      completeness: "complete",
      attachments: [
        {
          attachmentId: "att_declared",
          entryPath: declaredPath,
          filename: "ok.png",
          mimeType: "image/png",
          byteSize: declaredBytes.byteLength,
          sha256: declaredSha,
          bindings: [],
        },
      ],
      missingAttachments: [],
    });
    const entries = [
      { path: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH, bytes: enc.encode(validManifest) },
      { path: declaredPath, bytes: declaredBytes },
      { path: undeclaredPath, bytes: new Uint8Array([4, 5, 6]) },
      { path: "Note.md", bytes: enc.encode("# Note\n\nBody") },
    ];

    const obsidian = parseImportBundle(
      { format: "obsidian", filename: "vault.zip" },
      entries,
    );
    expect(obsidian.docs).toHaveLength(1);
    expect(obsidian.attachments.map((a) => a.sourcePath)).toEqual([declaredPath]);
    expect(obsidian.warnings.some((w) => w.includes(undeclaredPath))).toBe(false);

    // Mixed invalid entries in manifest must not throw (guards L36 && and L37 typeof === "object").
    const mixedManifest = JSON.stringify({
      version: 1,
      attachments: [null, "bad-entry", { entryPath: 123 }],
    });
    const mixed = parseImportBundle(
      { format: "obsidian", filename: "mixed.zip" },
      [
        { path: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH, bytes: enc.encode(mixedManifest) },
        { path: declaredPath, bytes: declaredBytes },
        { path: "Note.md", bytes: enc.encode("# Note\n\nBody") },
      ],
    );
    expect(mixed.docs).toHaveLength(1);
    expect(mixed.attachments).toHaveLength(0);

    // Non-obsidian format ignores `_inkade/attachments.json` declaration for standalone blobs.
    const notion = parseImportBundle(
      { format: "notion", filename: "notion.zip" },
      entries,
    );
    expect(notion.attachments.map((a) => a.sourcePath)).not.toContain(declaredPath);
  });

  test("handles missing, non-object, non-array, and malformed attachments manifest safely", () => {
    const blobPath = `objects/blobs/${"c".repeat(64)}`;
    const noteEntry = { path: "Doc.md", bytes: enc.encode("# Doc\n\nText") };

    // Missing manifest
    const missing = parseImportBundle(
      { format: "obsidian", filename: "missing.zip" },
      [noteEntry, { path: blobPath, bytes: new Uint8Array([1]) }],
    );
    expect(missing.docs).toHaveLength(1);
    expect(missing.attachments.map((a) => a.sourcePath)).not.toContain(blobPath);

    // Non-object JSON (null)
    const nullManifest = parseImportBundle(
      { format: "obsidian", filename: "null.zip" },
      [
        { path: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH, bytes: enc.encode("null") },
        noteEntry,
        { path: blobPath, bytes: new Uint8Array([1]) },
      ],
    );
    expect(nullManifest.docs).toHaveLength(1);
    expect(nullManifest.attachments.map((a) => a.sourcePath)).not.toContain(blobPath);

    // Non-array attachments field
    const nonArray = parseImportBundle(
      { format: "obsidian", filename: "non-array.zip" },
      [
        {
          path: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
          bytes: enc.encode(JSON.stringify({ attachments: { entryPath: blobPath } })),
        },
        noteEntry,
        { path: blobPath, bytes: new Uint8Array([1]) },
      ],
    );
    expect(nonArray.docs).toHaveLength(1);
    expect(nonArray.attachments.map((a) => a.sourcePath)).not.toContain(blobPath);

    // Malformed JSON
    const malformed = parseImportBundle(
      { format: "obsidian", filename: "bad.zip" },
      [
        { path: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH, bytes: enc.encode("{bad json") },
        noteEntry,
        { path: blobPath, bytes: new Uint8Array([1]) },
      ],
    );
    expect(malformed.docs).toHaveLength(1);
    expect(malformed.attachments.map((a) => a.sourcePath)).not.toContain(blobPath);
  });
});
