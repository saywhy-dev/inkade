import { describe, expect, test } from "bun:test";
import { parseDocumentOnce } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";

registerAutoCleanup();

describe("VerifiedParsedDocument fail-closed integrity guard", () => {
  test("updateDocument rejects mismatched VerifiedParsedDocument with INTERNAL_ERROR and leaves document unchanged", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-verified-parsed-doc-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Integrity Subject",
      contentMarkdown: "Original body",
    });
    const staleParsed = parseDocumentOnce("Different markdown #stale");

    await expectInkadeError(
      instance.services.document.updateDocument(
        owner,
        doc.id,
        { contentMarkdown: "Intended body #fresh" },
        undefined,
        { markdown: "Different markdown #stale", parsed: staleParsed },
      ),
      { code: "INTERNAL_ERROR" },
    );

    const persisted = await instance.services.document.getDocument(owner, doc.id);
    expect(persisted.contentMarkdown).toBe("Original body");
    expect(persisted.version).toBe(doc.version);
  });

  test("updateDocument accepts matching VerifiedParsedDocument and persists update", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-verified-parsed-ok-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Integrity Match",
      contentMarkdown: "Original body",
    });
    const nextMarkdown = "Matched body #verified";
    const updated = await instance.services.document.updateDocument(
      owner,
      doc.id,
      { contentMarkdown: nextMarkdown },
      undefined,
      { markdown: nextMarkdown, parsed: parseDocumentOnce(nextMarkdown) },
    );
    expect(updated.contentMarkdown).toBe(nextMarkdown);
    expect(updated.version).toBe(doc.version + 1);
  });
});
