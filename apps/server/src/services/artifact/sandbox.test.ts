import { describe, expect, test } from "bun:test";
import {
  asDocumentArtifactId,
  asDocumentId,
  asUserId,
  asWorkspaceId,
  InkadeError,
} from "@inkade/core";
import { sha256Hex } from "../../auth/tokens.ts";
import { EphemeralTicketStore } from "../../lib/ephemeral-ticket-store.ts";
import type { Principal } from "../../types.ts";
import { resolveArtifactSandboxRenderDataOp } from "./sandbox.ts";
import type { ArtifactServiceDeps, ArtifactServiceKernel, SandboxTicketEntry } from "./types.ts";

function makeTicketFixture() {
  const principal: Principal = {
    kind: "user",
    userId: asUserId("usr_sbx_1"),
    workspaceId: asWorkspaceId("ws_sbx_1"),
    workspaceRole: "owner",
    scope: {
      spaceIds: "*",
      includeDescendants: true,
      permission: "admin",
      denyHardDelete: false,
    },
    actorType: "human",
    actorId: asUserId("usr_sbx_1"),
  };
  const tickets = new EphemeralTicketStore<SandboxTicketEntry>({
    ttlMs: 60_000,
    maxEntries: 16,
  });
  return {
    principal,
    tickets,
    rawTicket: "sbx_test_ticket_token",
    entry: {
      principal,
      artifactId: asDocumentArtifactId("art_sbx_1"),
      documentId: asDocumentId("doc_sbx_1"),
      appOrigin: "https://app.inkade.test",
      sandboxOrigin: "https://sbx.inkade.test",
      mode: "dev_localhost" as const,
      sameSite: false,
    },
  };
}

describe("resolveArtifactSandboxRenderDataOp error classification", () => {
  test("returns null for expected NOT_FOUND and FORBIDDEN errors", async () => {
    for (const code of ["NOT_FOUND", "FORBIDDEN"] as const) {
      const fx = makeTicketFixture();
      const hash = await sha256Hex(fx.rawTicket);
      fx.tickets.set(hash, fx.entry);
      const kernel = {
        blob: {
          getDocumentArtifactById: () => Promise.reject(new InkadeError(code, `denied: ${code}`)),
        },
      } as unknown as ArtifactServiceKernel;
      const res = await resolveArtifactSandboxRenderDataOp({
        kernel,
        deps: {} as ArtifactServiceDeps,
        tickets: fx.tickets,
        rawTicket: fx.rawTicket,
      });
      expect(res).toBeNull();
    }
  });

  test("rethrows unexpected database or internal errors instead of masking them as null", async () => {
    const fx = makeTicketFixture();
    const hash = await sha256Hex(fx.rawTicket);
    fx.tickets.set(hash, fx.entry);
    const dbFailure = new Error("SQLITE_CORRUPT: disk image malformed");
    const kernel = {
      blob: {
        getDocumentArtifactById: () => Promise.reject(dbFailure),
      },
    } as unknown as ArtifactServiceKernel;

    let caught: unknown = null;
    try {
      await resolveArtifactSandboxRenderDataOp({
        kernel,
        deps: {} as ArtifactServiceDeps,
        tickets: fx.tickets,
        rawTicket: fx.rawTicket,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBe(dbFailure);
  });
});
