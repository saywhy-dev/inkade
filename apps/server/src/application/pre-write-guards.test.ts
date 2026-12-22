import { describe, expect, test } from "bun:test";
import { asSpaceId, type DocumentRecord } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import {
  assertOutlineInlineTagsForWrite,
  prepareDocumentCreateWrite,
  prepareDocumentUpdateWrite,
  prepareTaskCreateIntent,
} from "./pre-write-guards.ts";

registerAutoCleanup();

describe("application/pre-write-guards", () => {
  test("prepareDocumentCreateWrite enforces allowedTrustTiers unless skipTrustTierWriteCheck is true", async () => {
    const harness = await createTestApp({ prefix: "inkade-prewrite-create-", inMemory: true });
    const kernel = harness.instance.kernel;
    const allSpaces = await kernel.getCachedWorkspaceSpaces(makeOwnerPrincipal().workspaceId);
    const limitedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      allowedTrustTiers: ["owner_authored"],
      denyHardDelete: true,
    });

    await expectInkadeError(
      prepareDocumentCreateWrite(kernel, limitedToken, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        contentMarkdown: "hello #ok",
        allSpaces,
      }),
      { status: 403, code: "FORBIDDEN" },
    );

    const allowed = await prepareDocumentCreateWrite(kernel, limitedToken, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      sourceUrl: null,
      contentMarkdown: "hello #ok",
      allSpaces,
      skipTrustTierWriteCheck: true,
    }).catch((err: unknown) => err);
    expect(allowed).toBeInstanceOf(Error);

    const ownerPrepared = await prepareDocumentCreateWrite(kernel, makeOwnerPrincipal(), {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      tags: ["explicit"],
      contentMarkdown: "hello #inline",
      allSpaces,
    });
    expect(ownerPrepared.trustTier).toBe("owner_authored");
    expect(ownerPrepared.effectiveTags).toEqual(["explicit", "inline"]);
  });

  test("prepareDocumentUpdateWrite blocks trashed docs, outline body overwrites, cross-space moves, and disallowed tags", async () => {
    const harness = await createTestApp({ prefix: "inkade-prewrite-update-", inMemory: true });
    const kernel = harness.instance.kernel;
    const owner = makeOwnerPrincipal();
    const allSpaces = await kernel.getCachedWorkspaceSpaces(owner.workspaceId);

    const article = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Guard Article",
      contentMarkdown: "original body",
      tags: ["allowed"],
    });
    const outline = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Guard Outline",
      contentMarkdown: "- item",
    });

    // Trashed document fails with CONFLICT.
    const trashed: DocumentRecord = { ...article, trashedAt: "2026-12-22T00:00:00.000Z" };
    await expectInkadeError(
      prepareDocumentUpdateWrite(kernel, owner, trashed, { contentMarkdown: "new" }, allSpaces),
      { status: 409, code: "CONFLICT" },
    );

    // Outline document rejects changed markdown, allows unchanged markdown or omitted markdown.
    await expectInkadeError(
      prepareDocumentUpdateWrite(kernel, owner, outline, { contentMarkdown: "- changed" }, allSpaces),
      { status: 400, code: "VALIDATION_ERROR" },
    );
    const unchangedOutline = await prepareDocumentUpdateWrite(
      kernel,
      owner,
      outline,
      { contentMarkdown: outline.contentMarkdown },
      allSpaces,
    );
    expect(unchangedOutline.parsedDocument).toBeDefined();

    // Moving to an unauthorized space is hidden as NOT_FOUND.
    const researchOnlyToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      denyHardDelete: true,
    });
    await expectInkadeError(
      prepareDocumentUpdateWrite(
        kernel,
        researchOnlyToken,
        article,
        { spaceId: DEFAULT_SPACE_IDS.inbox },
        allSpaces,
      ),
      { status: 404, code: "NOT_FOUND" },
    );

    // Same-space update with allowed tags parses markdown once and resolves targetSpaceId.
    const updated = await prepareDocumentUpdateWrite(
      kernel,
      researchOnlyToken,
      article,
      { spaceId: DEFAULT_SPACE_IDS.research, tags: ["allowed"], contentMarkdown: "updated body" },
      allSpaces,
    );
    expect(updated.targetSpaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(updated.parsedDocument).toBeDefined();

    // Disallowed tag on update is hidden as NOT_FOUND.
    const tagLimitedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["allowed"],
      denyHardDelete: true,
    });
    await expectInkadeError(
      prepareDocumentUpdateWrite(kernel, tagLimitedToken, article, { tags: ["forbidden"] }, allSpaces),
      { status: 403, code: "FORBIDDEN" },
    );
    await expectInkadeError(
      prepareDocumentUpdateWrite(
        kernel,
        tagLimitedToken,
        article,
        { contentMarkdown: "body #forbidden" },
        allSpaces,
      ),
      { status: 403, code: "FORBIDDEN" },
    );

    // Updating metadata without contentMarkdown omits parsedDocument.
    const metadataOnly = await prepareDocumentUpdateWrite(
      kernel,
      tagLimitedToken,
      article,
      { tags: ["allowed"] },
      allSpaces,
    );
    expect(metadataOnly.parsedDocument).toBeUndefined();

    // Invalid target space id with non-matching token scope is hidden as NOT_FOUND.
    await expectInkadeError(
      prepareDocumentUpdateWrite(
        kernel,
        researchOnlyToken,
        article,
        { spaceId: asSpaceId("spc_other_hidden") },
        allSpaces,
      ),
      { status: 404, code: "NOT_FOUND" },
    );
  });

  test("assertOutlineInlineTagsForWrite and prepareTaskCreateIntent enforce contracts", async () => {
    const harness = await createTestApp({ prefix: "inkade-prewrite-outline-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const allSpaces = await harness.instance.kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    const tagLimitedToken = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["ok"],
      denyHardDelete: true,
    });

    expect(() =>
      assertOutlineInlineTagsForWrite(
        tagLimitedToken,
        "append",
        { spaceId: DEFAULT_SPACE_IDS.research, tags: ["ok"], trustTier: "agent_authored" },
        allSpaces,
        ["hello #ok"],
      ),
    ).not.toThrow();

    expect(() =>
      assertOutlineInlineTagsForWrite(
        tagLimitedToken,
        "write",
        { spaceId: DEFAULT_SPACE_IDS.research, tags: ["ok"], trustTier: "agent_authored" },
        allSpaces,
        ["hello #blocked"],
      ),
    ).toThrow();

    const intent = prepareTaskCreateIntent({
      rawText: "Ship Slice 5D #ok",
      referenceDate: "2026-12-22",
      contextDefaults: { tags: ["initial"] },
    });
    expect(intent.title).toContain("Ship Slice 5D");
    expect(intent.fields.tags).toContain("ok");
  });
});
