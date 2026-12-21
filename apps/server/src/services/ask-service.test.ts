import { describe, expect, test } from "bun:test";
import { asApiTokenId, asWorkspaceId, type TokenScope } from "@inkade/core";
import type { Principal } from "../types.ts";
import { AskService } from "./ask-service.ts";
import type { AskServiceDeps } from "./ask/types.ts";
import type { AuditService } from "./audit-service.ts";

describe("AskService audit failure diagnostics", () => {
  test("logs warn and increments failure counter without breaking answer preparation when audit persistence fails", async () => {
    const scope: TokenScope = {
      spaceIds: "*",
      includeDescendants: true,
      permission: "read",
      denyHardDelete: true,
    };
    const principal: Principal = {
      kind: "token",
      tokenId: asApiTokenId("tok_ask_audit"),
      tokenName: "Ask Token",
      workspaceId: asWorkspaceId("ws_ask_audit"),
      scope,
      actorType: "agent",
      actorId: asApiTokenId("tok_ask_audit"),
    };
    const warnings: Array<{ obj: unknown; msg?: string | undefined }> = [];
    const auditErr = new Error("audit sqlite locked");
    const deps = {
      kernel: {
        getCachedWorkspaceSpaces: () => Promise.resolve([]),
        workspaceAuth: {
          listSpaces: () => Promise.resolve([]),
          getAiSettingsSecret: () =>
            Promise.resolve({
              enabled: false,
              provider: "openai",
              baseUrl: "",
              model: "",
              apiKey: "",
              temperature: 0.2,
            }),
        },
        object: {
          listDocuments: () => Promise.resolve([]),
        },
        work: {
          listTasks: () => Promise.resolve({ tasks: [], nextCursor: null }),
          listProjects: () => Promise.resolve([]),
        },
      },
      semanticSearch: {
        searchChunks: () => Promise.resolve([]),
      },
      viewQuery: {},
      logger: {
        warn: (obj: unknown, msg?: string) => {
          warnings.push({ obj, msg });
        },
      },
    } as unknown as AskServiceDeps;
    const audit = {
      recordPrincipalEvent: () => Promise.reject(auditErr),
    } as unknown as AuditService;

    const service = new AskService(deps, audit);
    const prepared = await service.prepareAsk(principal, {
      question: "What notes exist?",
      mode: "hybrid",
    });

    expect(prepared.fallbackMode).toBe(true);
    expect(prepared.citations).toEqual([]);
    expect(service.getAuditFailureCount()).toBe(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.msg).toContain("Failed to persist Ask audit event");
    expect((warnings[0]?.obj as { err?: unknown }).err).toBe(auditErr);
  });
});
