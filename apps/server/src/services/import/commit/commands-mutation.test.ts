import { afterEach, describe, expect, test } from "bun:test";
import { zipSync } from "fflate";
import { asSpaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../../../test/harness.ts";
import { resolveRestoredDocumentTrustTier } from "./commands.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

const enc = new TextEncoder();

describe("import commit commands mutation hardening", () => {
  test("L295 resolveRestoredDocumentTrustTier preserves derived tier when absent and downgrades conservatively", () => {
    expect(resolveRestoredDocumentTrustTier("owner_authored", undefined)).toBe("owner_authored");
    expect(resolveRestoredDocumentTrustTier("owner_authored", "external_clip")).toBe("external_clip");
    expect(resolveRestoredDocumentTrustTier("external_clip", "owner_authored")).toBe("external_clip");
  });

  test("covers skip policy, rename slug collision, trustTier downgrade, timestamps, dailyDate dedupe, and agent outline actorType", async () => {
    const harness = await createTestApp({
      prefix: "inkade-import-cmd-mut-",
      inMemory: true,
      seedMode: "structure_only",
    });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const spaceId = asSpaceId(DEFAULT_SPACE_IDS.research);

    const makeZip = (files: Record<string, string>) =>
      Buffer.from(
        zipSync(
          Object.fromEntries(Object.entries(files).map(([k, v]) => [k, enc.encode(v)])),
        ),
      ).toString("base64");

    // 1. Create document with explicit trustTier downgrade (external_clip), slug, createdAt/updatedAt, dailyDate.
    const first = await services.importHub.commitImport(owner, {
      format: "obsidian",
      filename: "first.zip",
      payloadBase64: makeZip({
        "First.md": [
          "---",
          "title: First Note",
          "slug: shared-slug",
          "trustTier: external_clip",
          "createdAt: 2025-01-02T03:04:05.000Z",
          "updatedAt: 2025-02-03T04:05:06.000Z",
          "dailyDate: 2026-06-15",
          "---",
          "",
          "Body one",
        ].join("\n"),
      }),
      targetSpaceId: spaceId,
      conflictPolicy: "rename",
    });
    expect(first.createdDocumentIds).toHaveLength(1);
    const firstDoc = await kernel.proseTree.getDocumentById(
      owner.workspaceId,
      first.createdDocumentIds[0]!,
    );
    expect(firstDoc?.trustTier).toBe("external_clip");
    expect(firstDoc?.createdAt).toBe("2025-01-02T03:04:05.000Z");
    expect(firstDoc?.updatedAt).toBe("2025-02-03T04:05:06.000Z");
    expect(firstDoc?.dailyDate).toBe("2026-06-15");
    expect(firstDoc?.slug).toBe("shared-slug");

    // 2. Skip policy skips existing matching doc without creating a duplicate.
    const skipped = await services.importHub.commitImport(owner, {
      format: "obsidian",
      filename: "skip.zip",
      payloadBase64: makeZip({
        "First.md": "---\ntitle: First Note\n---\n\nChanged body\n",
      }),
      targetSpaceId: spaceId,
      conflictPolicy: "skip",
    });
    expect(skipped.createdDocumentIds).toHaveLength(0);
    expect(skipped.skippedCount).toBe(1);

    // 3. Rename policy on duplicate title + slug + occupied dailyDate succeeds cleanly without 409.
    const renamed = await services.importHub.commitImport(owner, {
      format: "obsidian",
      filename: "rename.zip",
      payloadBase64: makeZip({
        "First.md": [
          "---",
          "title: First Note",
          "slug: shared-slug",
          "dailyDate: 2026-06-15",
          "---",
          "",
          "Renamed body",
        ].join("\n"),
      }),
      targetSpaceId: spaceId,
      conflictPolicy: "rename",
    });
    expect(renamed.createdDocumentIds).toHaveLength(1);
    const renamedDoc = await kernel.proseTree.getDocumentById(
      owner.workspaceId,
      renamed.createdDocumentIds[0]!,
    );
    expect(renamedDoc?.title).toBe("First Note (2)");
    expect(renamedDoc?.dailyDate).toBeNull();
    expect(renamedDoc?.slug).not.toBe("shared-slug");

    // 4. Agent principal importing an outline passes actorType === "agent" to createOutlineNode.
    const origCreateNode = kernel.proseTree.createOutlineNode.bind(kernel.proseTree);
    const seenActorTypes: Array<string | undefined> = [];
    kernel.proseTree.createOutlineNode = (ws, input, options) => {
      seenActorTypes.push(options?.actorType);
      return origCreateNode(ws, input, options);
    };
    const agent = makeScopedPrincipal({
      permission: "write",
      spaceIds: [spaceId],
      includeDescendants: true,
      denyHardDelete: true,
    });
    try {
      const outlineImport = await services.importHub.commitImport(agent, {
        format: "obsidian",
        filename: "agent-outline.zip",
        payloadBase64: makeZip({
          "Agent Outline.md": [
            "---",
            "title: Agent Outline",
            "kind: outline",
            "---",
            "",
            "- Agent item",
          ].join("\n"),
        }),
        targetSpaceId: spaceId,
        conflictPolicy: "rename",
      });
      expect(outlineImport.createdDocumentIds).toHaveLength(1);
      expect(seenActorTypes).toEqual(["agent"]);
    } finally {
      kernel.proseTree.createOutlineNode = origCreateNode;
    }
  });
});
