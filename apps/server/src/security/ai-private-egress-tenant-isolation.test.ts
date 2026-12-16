import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  cleanupAllTestServers,
  createCookieFetch,
  startTestServer,
} from "../test/harness.ts";

afterEach(async () => {
  await cleanupAllTestServers();
});

function jsonHeaders(token?: string): Record<string, string> {
  return {
    "content-type": "application/json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

describe("AI private endpoint tenant isolation", () => {
  test("self-registered tenant owners cannot reach loopback AI endpoints through test-embedding", async () => {
    const hits: string[] = [];
    const internal = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => {
        hits.push(new URL(request.url).pathname);
        return Response.json({ embeddings: [[0.1, 0.2]] });
      },
    });
    const internalBase = `http://127.0.0.1:${internal.port}`;
    try {
      const { baseUrl } = await startTestServer({
        prefix: "inkade-ai-egress-tenant-",
        localAutoAuth: true,
        allowSignup: true,
      });
      const cookies = new Map<string, string>();
      const cookieFetch = createCookieFetch(cookies);
      const signUp = await cookieFetch(`${baseUrl}/api/auth/sign-up/email`, {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({
          name: "Tenant Owner",
          email: "tenant-owner@example.com",
          password: "tenant-owner-pass-12345",
        }),
      });
      expect(signUp.status).toBe(200);

      const workspacesResponse = await cookieFetch(`${baseUrl}/api/v1/workspaces`);
      expect(workspacesResponse.status).toBe(200);
      const workspacesBody = (await workspacesResponse.json()) as {
        readonly workspaces?: readonly {
          readonly workspaceId?: string;
          readonly id?: string;
        }[];
      };
      const workspaceId =
        workspacesBody.workspaces?.[0]?.workspaceId ?? workspacesBody.workspaces?.[0]?.id;
      if (!workspaceId) {
        throw new Error("expected a workspace for the self-registered tenant owner");
      }

      const before = hits.length;
      const response = await cookieFetch(`${baseUrl}/api/v1/ai/test-embedding`, {
        method: "POST",
        headers: {
          ...jsonHeaders(),
          "x-inkade-workspace": workspaceId,
        },
        body: JSON.stringify({
          embeddingProvider: "ollama",
          embeddingBaseUrl: internalBase,
          embeddingModel: "tenant-probe",
        }),
      });
      const body = (await response.json()) as { readonly error?: { readonly code?: string } };
      expect(response.status).toBe(403);
      expect(body.error?.code).toBe("FORBIDDEN");
      expect(hits.length - before).toBe(0);
    } finally {
      await internal.stop(true);
    }
  });

  test("persisted private AI settings fail closed across test-embedding, rewrite, ask and audio ingest", async () => {
    const hits: string[] = [];
    const internal = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => {
        hits.push(new URL(request.url).pathname);
        return Response.json({ embeddings: [[0.1, 0.2]] });
      },
    });
    const internalBase = `http://127.0.0.1:${internal.port}`;
    try {
      const { baseUrl, instance } = await startTestServer({
        prefix: "inkade-ai-egress-poison-",
      });

      const saveResponse = await fetch(`${baseUrl}/api/v1/ai/settings`, {
        method: "PUT",
        headers: jsonHeaders(),
        body: JSON.stringify({
          enabled: true,
          provider: "ollama",
          model: "poison-probe",
          baseUrl: internalBase,
          embeddingProvider: "ollama",
          embeddingModel: "poison-probe",
          embeddingBaseUrl: internalBase,
        }),
      });
      expect(saveResponse.status).toBe(403);

      // Simulate a row poisoned before the policy was tightened: bypass the REST validator.
      await instance.kernel.workspaceAuth.upsertAiSettings(DEFAULT_WORKSPACE_ID, {
        enabled: true,
        provider: "ollama",
        model: "poison-probe",
        baseUrl: internalBase,
        embeddingProvider: "ollama",
        embeddingModel: "poison-probe",
        embeddingBaseUrl: internalBase,
      });

      const sdk = createInkadeClient({ baseUrl });
      const minted = await sdk.tokens.create({
        name: "poison-write-token",
        scope: {
          permission: "write",
          spaceIds: [DEFAULT_SPACE_IDS.inbox],
          denyHardDelete: true,
        },
      });

      const before = hits.length;
      const testEmbedding = await fetch(`${baseUrl}/api/v1/ai/test-embedding`, {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({}),
      });
      expect(testEmbedding.status).toBe(403);

      const rewrite = await fetch(`${baseUrl}/api/v1/ai/rewrite/stream`, {
        method: "POST",
        headers: jsonHeaders(minted.rawToken),
        body: JSON.stringify({ selectedText: "rewrite me", action: "polish" }),
      });
      expect(rewrite.status).toBe(403);

      const ask = await fetch(`${baseUrl}/api/v1/ask`, {
        method: "POST",
        headers: jsonHeaders(minted.rawToken),
        body: JSON.stringify({ question: "poison probe" }),
      });
      expect(ask.status).toBe(403);

      const audio = await fetch(`${baseUrl}/api/v1/ingest/audio`, {
        method: "POST",
        headers: jsonHeaders(minted.rawToken),
        body: JSON.stringify({
          filename: "poison.webm",
          mimeType: "audio/webm",
          contentBase64: "AAAA",
          mode: "raw_only",
          spaceId: "spc_inbox",
        }),
      });
      expect(audio.status).toBe(403);

      expect(hits.length - before).toBe(0);
    } finally {
      await internal.stop(true);
    }
  });
});
