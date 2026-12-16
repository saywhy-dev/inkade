import { afterEach, describe, expect, test } from "bun:test";
import { type TokenScope } from "@inkade/core";
import { createInkadeClient } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  createCookieFetch,
  startTestServer,
} from "../test/harness.ts";

afterEach(cleanupAllTestServers);

const DEVICE_SCOPE: TokenScope = {
  permission: "write",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
};

const OWNER_PAT_SCOPE: TokenScope = {
  permission: "admin",
  spaceIds: "*",
  includeDescendants: true,
  denyHardDelete: true,
  allowGovernanceMutation: true,
};

function bearerFetch(token: string): typeof fetch {
  return ((input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    return fetch(input, { ...init, headers });
  }) as typeof fetch;
}

describe("P1-16 — real server mobile sign-out credential contract", () => {
  test("admin governance stays 403, self-revoke only affects the presented token, and owner PAT self-revoke is refused", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-p116-http-" });
    const owner = createInkadeClient({ baseUrl });
    const device = await owner.tokens.create({
      name: "p116-device-session",
      scope: DEVICE_SCOPE,
    });
    const other = await owner.tokens.create({
      name: "p116-other-token",
      scope: DEVICE_SCOPE,
    });
    const ownerPat = await owner.tokens.create({
      name: "p116-owner-pat",
      scope: OWNER_PAT_SCOPE,
    });

    const deviceFetch = bearerFetch(device.rawToken);
    const adminRevokeOther = await deviceFetch(
      `${baseUrl}/api/v1/tokens/${other.token.id}/revoke`,
      { method: "POST" },
    );
    expect(adminRevokeOther.status).toBe(403);
    const adminRevokeSelf = await deviceFetch(
      `${baseUrl}/api/v1/tokens/${device.token.id}/revoke`,
      { method: "POST" },
    );
    expect(adminRevokeSelf.status).toBe(403);
    expect((await deviceFetch(`${baseUrl}/api/v1/whoami`)).status).toBe(200);

    const patFetch = bearerFetch(ownerPat.rawToken);
    const patSelfRevoke = await patFetch(`${baseUrl}/api/v1/tokens/self/revoke`, {
      method: "POST",
    });
    expect(patSelfRevoke.status).toBe(403);
    const patBody = (await patSelfRevoke.json()) as {
      readonly error: {
        readonly code: string;
        readonly details?: { readonly requiresOwner?: boolean };
      };
    };
    expect(patBody.error.code).toBe("FORBIDDEN");
    expect(patBody.error.details?.requiresOwner).toBe(true);
    expect((await patFetch(`${baseUrl}/api/v1/whoami`)).status).toBe(200);

    const selfRevoke = await deviceFetch(`${baseUrl}/api/v1/tokens/self/revoke`, {
      method: "POST",
    });
    expect(selfRevoke.status).toBe(200);
    const selfRevokeBody = (await selfRevoke.json()) as {
      readonly revoked: boolean;
      readonly tokenId: string;
    };
    expect(selfRevokeBody).toEqual({ revoked: true, tokenId: device.token.id });
    expect((await deviceFetch(`${baseUrl}/api/v1/whoami`)).status).toBe(401);
    expect(
      (await bearerFetch(other.rawToken)(`${baseUrl}/api/v1/whoami`)).status,
    ).toBe(200);

    await owner.tokens.revoke(ownerPat.token.id);
  });

  test("an authenticated user session sign-out really invalidates that session cookie", async () => {
    const { baseUrl } = await startTestServer({
      prefix: "inkade-p116-session-",
      localAutoAuth: false,
      allowSignup: true,
    });
    const cookies = new Map<string, string>();
    const cookieFetch = createCookieFetch(cookies);
    const signUp = await cookieFetch(`${baseUrl}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "P116 User",
        email: "p116-user@example.com",
        password: "P116Password123!",
      }),
    });
    expect(signUp.status).toBe(200);
    expect((await cookieFetch(`${baseUrl}/api/v1/whoami`)).status).toBe(200);

    const sessionClient = createInkadeClient({ baseUrl, fetch: cookieFetch });
    await sessionClient.auth.signOut();
    expect((await cookieFetch(`${baseUrl}/api/v1/whoami`)).status).toBe(401);
  }, 30_000);
});
