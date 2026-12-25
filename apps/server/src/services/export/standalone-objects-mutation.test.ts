import { afterEach, describe, expect, test } from "bun:test";
import { asSpaceId, InkadeError, type Space } from "@inkade/core";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import { buildStandaloneObjectExport } from "./standalone-objects.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

const TYPE_ID = "custom:standalone_mut_asset";

describe("standalone-objects mutation hardening", () => {
  test("L96/L97 rethrows budget validation errors and L348 prefers resolveDownloadBlob over downloadAttachment", async () => {
    const harness = await createTestApp({ prefix: "inkade-exp-mut-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaces: readonly Space[] = await kernel.getCachedWorkspaceSpaces(ws);

    await kernel.object.createObjectType(ws, {
      typeId: TYPE_ID,
      name: "Mut Asset",
      pluralName: "Mut Assets",
      capabilities: ["attachments"],
    });
    const host = await kernel.object.createObject(ws, {
      typeId: TYPE_ID,
      title: "Host",
      spaceId: asSpaceId("spc_research"),
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "a.bin",
      mimeType: "application/octet-stream",
      bytes: new Uint8Array([1, 2, 3]),
    });
    await kernel.blob.bindObjectBlob(ws, {
      spaceId: asSpaceId("spc_research"),
      objectType: TYPE_ID,
      objectId: host.id,
      blobId: uploaded.attachment.id,
      role: "primary",
      source: "explicit",
    });
    await kernel.object.updateObject(ws, host.id, {
      coverBlobId: uploaded.attachment.id,
    });

    const origDownload = services.attachment.downloadAttachment.bind(services.attachment);
    const origResolve = services.attachment.resolveDownloadBlob.bind(services.attachment);
    const baseArgs = {
      kernel,
      principal: owner,
      attachmentService: services.attachment,
      allSpaces: spaces,
      spacePaths: new Map([[asSpaceId("spc_research"), "research"]]),
      exportedSpaceIds: new Set([asSpaceId("spc_research")]),
    };

    try {
      // L348: resolveDownloadBlob must be used instead of downloadAttachment.
      services.attachment.downloadAttachment = () => {
        throw new Error("downloadAttachment must not be called when resolveDownloadBlob exists");
      };
      const ok = await buildStandaloneObjectExport(baseArgs);
      expect(ok.manifest.completeness).toBe("complete");
      expect(ok.manifest.objects[0]?.files).toHaveLength(1);
      expect(ok.manifest.objects[0]?.coverBlobId).toBe(uploaded.attachment.id);

      // L97: maxEntries budget error must be rethrown, never swallowed as missing_file.
      services.attachment.resolveDownloadBlob = () =>
        Promise.reject(
          new InkadeError("VALIDATION_ERROR", "too many entries", { maxEntries: 1 }),
        );
      const maxEntriesErr = await buildStandaloneObjectExport(baseArgs).then(
        () => null,
        (err: unknown) => err,
      );
      expect(maxEntriesErr instanceof Error ? maxEntriesErr.message : String(maxEntriesErr)).toMatch(
        /too many entries/,
      );

      // L97: maxCompressedBytes budget error must also be rethrown.
      services.attachment.resolveDownloadBlob = () =>
        Promise.reject(
          new InkadeError("VALIDATION_ERROR", "too large compressed", {
            maxCompressedBytes: 1,
          }),
        );
      const maxCompressedErr = await buildStandaloneObjectExport(baseArgs).then(
        () => null,
        (err: unknown) => err,
      );
      expect(
        maxCompressedErr instanceof Error ? maxCompressedErr.message : String(maxCompressedErr),
      ).toMatch(/too large compressed/);

      // Non-budget VALIDATION_ERROR is downgraded to missing_file.
      services.attachment.resolveDownloadBlob = () =>
        Promise.reject(new InkadeError("VALIDATION_ERROR", "other validation err", { field: "x" }));
      const nonBudget = await buildStandaloneObjectExport(baseArgs);
      expect(nonBudget.manifest.completeness).toBe("partial");
      expect(nonBudget.manifest.missingFiles).toHaveLength(1);
    } finally {
      services.attachment.downloadAttachment = origDownload;
      services.attachment.resolveDownloadBlob = origResolve;
    }
  });
});
