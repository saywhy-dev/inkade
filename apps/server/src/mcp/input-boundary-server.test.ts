import { describe, expect, spyOn, test } from "bun:test";
import type { InkadeEvent } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../test/harness.ts";
import { resolveMcpToolWritePlan } from "./handlers/tool-command.ts";

registerAutoCleanup();

describe("MCP input boundary and lock-free patch_document_section", () => {
  test("invalid rawArgs with a real documentId never queries DB or publishes target-bearing agent.tool.started", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-mcp-parse-first-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Parse-First Target",
      contentMarkdown: "# Heading\n\nSecret body",
    });
    await instance.services.semanticSearch.drainPendingJobs();

    const events: InkadeEvent[] = [];
    const unlisten = instance.sseHub.onPublish((event) => {
      events.push(event);
    });
    const getDocSpy = spyOn(instance.kernel.proseTree, "getDocumentById");
    const getTaskSpy = spyOn(instance.kernel.work, "getTaskById");
    const getProjectSpy = spyOn(instance.kernel.work, "getProjectById");
    const token = await instance.services.token.createToken(owner, {
      name: "parse-first-token",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
    });

    try {
      const res = await instance.fetch(
        new Request("http://inkade.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token.rawToken}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "upsert_document_artifact",
              arguments: {
                documentId: doc.id,
              },
            },
          }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
      };
      expect(body.result?.isError).toBe(true);
      const payloadText = body.result?.content?.[0]?.text ?? "";
      expect(payloadText).toContain("VALIDATION_ERROR");

      expect(getDocSpy).toHaveBeenCalledTimes(0);
      expect(getTaskSpy).toHaveBeenCalledTimes(0);
      expect(getProjectSpy).toHaveBeenCalledTimes(0);
      expect(events.filter((e) => e.type === "agent.tool.started")).toHaveLength(0);
      const finished = events.filter((e) => e.type === "agent.tool.finished");
      for (const evt of finished) {
        expect(evt.spaceId).toBeNull();
        expect(evt.documentId).toBeUndefined();
        expect(evt.entityId).toBeUndefined();
      }
    } finally {
      getDocSpy.mockRestore();
      getTaskSpy.mockRestore();
      getProjectSpy.mockRestore();
      unlisten();
    }
  });

  test("patch_document_section runs preparePatchDocumentSection outside tx via CommandPipeline", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-mcp-patch-lock-free-",
      inMemory: true,
    });
    const owner = makeOwnerPrincipal();
    const doc = await instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Lock-Free Patch Target",
      contentMarkdown: "## Section A\n\nOriginal paragraph.\n",
    });

    const plan = resolveMcpToolWritePlan("patch_document_section", {}, true);
    expect(plan.lockFreeHandler).toBe(true);
    expect(plan.throughPipeline).toBe(true);

    const prepareInTx: boolean[] = [];
    const origPrepare = instance.services.document.preparePatchDocumentSection.bind(
      instance.services.document,
    );
    const prepareSpy = spyOn(
      instance.services.document,
      "preparePatchDocumentSection",
    ).mockImplementation((principal, documentId, input) => {
      prepareInTx.push(instance.kernel.tx.isInTransaction());
      return origPrepare(principal, documentId, input);
    });
    const token = await instance.services.token.createToken(owner, {
      name: "patch-lock-free-token",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
    });

    try {
      const res = await instance.fetch(
        new Request("http://inkade.test/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token.rawToken}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: {
              name: "patch_document_section",
              arguments: {
                documentId: doc.id,
                headingPath: "Section A",
                mode: "replace",
                markdown: "Updated via lock-free MCP split.",
              },
            },
          }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        result?: { isError?: boolean; content?: Array<{ text?: string }> };
      };
      expect(body.result?.isError).not.toBe(true);
      expect(prepareSpy).toHaveBeenCalledTimes(1);
      expect(prepareInTx).toEqual([false]);
      const updated = await instance.services.document.getDocument(owner, doc.id);
      expect(updated.contentMarkdown).toContain("Updated via lock-free MCP split.");
      expect(updated.version).toBe(doc.version + 1);
    } finally {
      prepareSpy.mockRestore();
    }
  });
});
