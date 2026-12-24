import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import { cleanupAllTestServers, startTestServer } from "../test/harness.ts";

const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

afterEach(cleanupAllTestServers);

describe("Public Share & Public Site scoped inline attachment downloads", () => {
  test("serves inline attachments referenced by active public shares and public sites while failing closed on unreferenced, revoked, or unauthenticated direct downloads", async () => {
    const { baseUrl } = await startTestServer({ localAutoAuth: false });

    // Initialize owner via bootstrap setup and extract session cookie.
    const setupRes = await fetch(`${baseUrl}/api/v1/bootstrap/setup`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Owner",
        email: "owner@example.com",
        password: "StrongPassword123!",
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookieHeader = setupRes.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .filter(Boolean)
      .join("; ");
    const authedFetch: FetchLike = (input, init) => {
      const headers = new Headers(init?.headers);
      headers.set("cookie", cookieHeader);
      return fetch(input, { ...init, headers });
    };
    const ownerSdk = createInkadeClient({
      baseUrl,
      fetch: authedFetch,
    });

    const sharedDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public Share With Diagram",
      tags: ["public"],
      contentMarkdown: "# Public Share With Diagram\n\nInitial body",
    });
    const privateDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Private Secret Doc",
      tags: ["private"],
      contentMarkdown: "# Secret",
    });

    const pngBytes = Uint8Array.from(Buffer.from(PNG_1X1_BASE64, "base64"));
    const sharedAtt = await ownerSdk.attachments.upload({
      documentId: sharedDoc.id,
      filename: "架构图.png",
      mimeType: "image/png",
      data: pngBytes,
    });
    // D5 red-team: uploaded without a binding, so its id appearing in text must not grant access.
    const unreferencedAtt = await ownerSdk.attachments.upload({
      filename: "unreferenced.png",
      mimeType: "image/png",
      data: pngBytes,
    });
    const privateAtt = await ownerSdk.attachments.upload({
      documentId: privateDoc.id,
      filename: "secret.png",
      mimeType: "image/png",
      data: pngBytes,
    });

    await ownerSdk.documents.update(sharedDoc.id, {
      contentMarkdown: `# Public Share With Diagram\n\n![架构图.png](/api/v1/attachments/${sharedAtt.attachment.id}/download)\n`,
    });

    // 1. Authenticated direct attachment endpoint stays closed to anonymous callers.
    const directAnon = await fetch(
      `${baseUrl}/api/v1/attachments/${sharedAtt.attachment.id}/download`,
    );
    expect(directAnon.status).toBe(401);

    // 2. Public share rewrites referenced attachment URL and serves exact PNG bytes anonymously.
    const shareLink = await ownerSdk.shareLinks.create({ documentId: sharedDoc.id });
    const shareRes = await fetch(`${baseUrl}/api/v1/public/shares/${shareLink.token}`);
    expect(shareRes.status).toBe(200);
    const shareJson = (await shareRes.json()) as {
      readonly document: { readonly contentMarkdown: string };
    };
    const expectedShareAttUrl = `/api/v1/public/shares/${shareLink.token}/attachments/${sharedAtt.attachment.id}`;
    expect(shareJson.document.contentMarkdown).toContain(expectedShareAttUrl);
    expect(shareJson.document.contentMarkdown).not.toContain(
      `/api/v1/attachments/${sharedAtt.attachment.id}/download`,
    );

    const shareAttRes = await fetch(`${baseUrl}${expectedShareAttUrl}`);
    expect(shareAttRes.status).toBe(200);
    expect(shareAttRes.headers.get("content-type")).toBe("image/png");
    expect(shareAttRes.headers.get("cache-control")).toBe("private, no-store");
    expect(new Uint8Array(await shareAttRes.arrayBuffer())).toEqual(pngBytes);

    const shareRangeRes = await fetch(`${baseUrl}${expectedShareAttUrl}`, {
      headers: { range: "bytes=0-7" },
    });
    expect(shareRangeRes.status).toBe(206);
    expect(shareRangeRes.headers.get("content-range")).toBe(
      `bytes 0-7/${pngBytes.byteLength}`,
    );
    expect(new Uint8Array(await shareRangeRes.arrayBuffer())).toEqual(pngBytes.slice(0, 8));

    // 3. Unreferenced attachment on the same doc & attachment on a private doc fail closed (404).
    const unrefRes = await fetch(
      `${baseUrl}/api/v1/public/shares/${shareLink.token}/attachments/${unreferencedAtt.attachment.id}`,
    );
    expect(unrefRes.status).toBe(404);
    const privateRes = await fetch(
      `${baseUrl}/api/v1/public/shares/${shareLink.token}/attachments/${privateAtt.attachment.id}`,
    );
    expect(privateRes.status).toBe(404);

    // 3b. >1 MiB attachment Range request returns 206 and EOF promptly without hanging.
    const bigBytes = new Uint8Array(1200 * 1024);
    bigBytes[0] = 0x41;
    bigBytes[99] = 0x5a;
    const bigDoc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Public Share Big Range Doc",
      tags: ["public"],
      contentMarkdown: "# Big Range",
    });
    const bigAtt = await ownerSdk.attachments.upload({
      documentId: bigDoc.id,
      filename: "big-range.txt",
      mimeType: "text/plain",
      data: bigBytes,
    });
    await ownerSdk.documents.update(bigDoc.id, {
      contentMarkdown: `# Big Range\n\n![big-range.txt](/api/v1/attachments/${bigAtt.attachment.id}/download)\n`,
    });
    const bigShareLink = await ownerSdk.shareLinks.create({ documentId: bigDoc.id });
    const bigRangeUrl = `/api/v1/public/shares/${bigShareLink.token}/attachments/${bigAtt.attachment.id}`;
    const bigRangeStarted = Date.now();
    const bigRangeRes = await fetch(`${baseUrl}${bigRangeUrl}`, {
      headers: { range: "bytes=0-99" },
      signal: AbortSignal.timeout(2_000),
    });
    expect(bigRangeRes.status).toBe(206);
    expect(bigRangeRes.headers.get("content-range")).toBe(
      `bytes 0-99/${bigBytes.byteLength}`,
    );
    const bigRangeBody = new Uint8Array(await bigRangeRes.arrayBuffer());
    expect(bigRangeBody.byteLength).toBe(100);
    expect(bigRangeBody[0]).toBe(0x41);
    expect(bigRangeBody[99]).toBe(0x5a);
    expect(Date.now() - bigRangeStarted).toBeLessThan(1_000);

    // 4. Public site (Digital Garden) rewrites & serves referenced attachments while failing closed on unreferenced ones.
    const site = await ownerSdk.publicSites.create({
      slug: "public-diagram-garden",
      title: "Diagram Garden",
      sourceType: "space",
      sourceId: DEFAULT_SPACE_IDS.research,
      enabled: true,
    });
    const siteDocRes = await fetch(
      `${baseUrl}/api/v1/public/sites/${site.slug}/docs/${sharedDoc.slug}`,
    );
    expect(siteDocRes.status).toBe(200);
    const siteDocJson = (await siteDocRes.json()) as {
      readonly document: { readonly contentMarkdown: string };
    };
    const expectedSiteAttUrl = `/api/v1/public/sites/${site.slug}/docs/${sharedDoc.slug}/attachments/${sharedAtt.attachment.id}`;
    expect(siteDocJson.document.contentMarkdown).toContain(expectedSiteAttUrl);

    const siteAttRes = await fetch(`${baseUrl}${expectedSiteAttUrl}`);
    expect(siteAttRes.status).toBe(200);
    expect(new Uint8Array(await siteAttRes.arrayBuffer())).toEqual(pngBytes);

    const siteRangeRes = await fetch(`${baseUrl}${expectedSiteAttUrl}`, {
      headers: { range: "bytes=4-11" },
    });
    expect(siteRangeRes.status).toBe(206);
    expect(siteRangeRes.headers.get("content-range")).toBe(
      `bytes 4-11/${pngBytes.byteLength}`,
    );
    expect(new Uint8Array(await siteRangeRes.arrayBuffer())).toEqual(pngBytes.slice(4, 12));

    const siteUnrefRes = await fetch(
      `${baseUrl}/api/v1/public/sites/${site.slug}/docs/${sharedDoc.slug}/attachments/${unreferencedAtt.attachment.id}`,
    );
    expect(siteUnrefRes.status).toBe(404);

    // 5. Revoking the share link immediately blocks anonymous attachment downloads (404).
    await ownerSdk.shareLinks.revoke(shareLink.id);
    const afterRevokeRes = await fetch(`${baseUrl}${expectedShareAttUrl}`);
    expect(afterRevokeRes.status).toBe(404);
  });
});
