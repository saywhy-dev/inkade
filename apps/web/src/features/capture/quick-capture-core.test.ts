import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId, asSpaceId, asWorkspaceId } from "@inkade/core";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { makeTestDoc, makeTestNode, makeTestSpace } from "../../test-utils/factories.ts";
import {
  appendDailyOutlineCapture,
  extractUrlHostname,
  inferCaptureTitle,
  ingestDroppedFileWithHandlers,
  isCaptureHttpUrl,
  parseCaptureTags,
  type QuickCaptureGateway,
} from "./quick-capture-core.ts";
import {
  createQuickCaptureOfflineBackend,
  enqueueOfflineQuickCaptureMutation,
  QUICK_CAPTURE_STORAGE_KEYS,
  readCachedCaptureSpaces,
} from "./quick-capture-offline.ts";

describe("quick-capture-core & offline Zod storage boundary", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("unifies tag parsing, title inference truncation, and URL validation helpers", () => {
    expect(parseCaptureTags("#alpha, Beta，#Alpha #gamma", "Body with #delta and #beta")).toEqual([
      "delta",
      "beta",
      "alpha",
      "gamma",
    ]);

    expect(inferCaptureTitle("# Heading Title\nsecond line", undefined, "Untitled", 12)).toBe(
      "Heading Tit…",
    );
    expect(inferCaptureTitle("   ", undefined, "Fallback", 40)).toBe("Fallback");
    expect(inferCaptureTitle("Body", "Explicit Longer Title", "Fallback", 10)).toBe("Explicit…");

    expect(isCaptureHttpUrl("https://www.example.com/docs?q=1")).toBe(true);
    expect(isCaptureHttpUrl("ftp://example.com")).toBe(false);
    expect(extractUrlHostname("https://www.inkade.dev/docs")).toBe("inkade.dev");
    expect(extractUrlHostname("not-a-url")).toBeNull();
  });

  it("returns typed primaryNodeId | null for structured vs single-line daily outline capture", async () => {
    const dailyDoc = makeTestDoc({ id: asDocumentId("doc_daily_1"), kind: "outline" });
    const createdNodeId = asOutlineNodeId("nod_created_1");
    let modeUsed = "";

    const gateway = {
      documents: {
        getDaily: () => Promise.resolve({ document: dailyDoc, nodes: [], created: false }),
      },
      outlineNodes: {
        create: () => {
          modeUsed = "create";
          return Promise.resolve(makeTestNode({ id: createdNodeId, documentId: dailyDoc.id }));
        },
        batch: () => {
          modeUsed = "batch";
          return Promise.resolve({
            documentId: dailyDoc.id,
            tempIdMap: {},
            created: [],
            updated: [],
            moved: [],
            deletedIds: [],
            nodes: [],
          });
        },
      },
    } as unknown as QuickCaptureGateway;

    const single = await appendDailyOutlineCapture(gateway, {
      markdown: "Single capture thought",
      dailyDate: "2026-12-06",
      isTodo: true,
    });
    expect(modeUsed).toBe("create");
    expect(single.primaryNodeId).toBe(createdNodeId);
    expect(single.isTodo).toBe(true);

    const multi = await appendDailyOutlineCapture(gateway, {
      markdown: "- Root item\n  - Nested child",
      dailyDate: "2026-12-06",
    });
    expect(modeUsed).toBe("batch");
    expect(multi.primaryNodeId).toBeNull();
  });

  it("validates cached spaces and queued offline mutations with Zod schemas", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    window.localStorage.setItem(
      QUICK_CAPTURE_STORAGE_KEYS.cachedSpaces,
      JSON.stringify([{ bad: true }]),
    );
    expect(readCachedCaptureSpaces()).toEqual([]);

    const validSpace = makeTestSpace({ id: asSpaceId("spc_valid"), name: "Valid" });
    window.localStorage.setItem(
      QUICK_CAPTURE_STORAGE_KEYS.cachedSpaces,
      JSON.stringify([validSpace]),
    );
    expect(readCachedCaptureSpaces().map((s) => s.id)).toEqual([asSpaceId("spc_valid")]);

    window.localStorage.setItem(
      QUICK_CAPTURE_STORAGE_KEYS.offlineQueue,
      JSON.stringify([{ kind: "corrupted_entry" }]),
    );
    const backend = createQuickCaptureOfflineBackend();
    expect(await backend.listMutations()).toEqual([]);

    await enqueueOfflineQuickCaptureMutation(backend, {
      kind: "daily_append",
      workspaceId: asWorkspaceId("ws_default"),
      date: "2026-12-06",
      input: { contentMarkdown: "Offline note" },
    });
    const list = await backend.listMutations();
    expect(list).toHaveLength(1);
    expect(list[0]?.kind).toBe("daily_append");
  });

  it("dispatches dropzone ingest handlers cleanly by file type and rejects unsupported types", async () => {
    const called: string[] = [];
    const gateway = {
      pdf: {
        upload: () => {
          called.push("pdf");
          return Promise.resolve({ document: makeTestDoc({ id: asDocumentId("doc_pdf") }) });
        },
      },
      ingestAudio: {
        transcribe: () => {
          called.push("audio");
          return Promise.resolve({ document: makeTestDoc({ id: asDocumentId("doc_audio") }), text: "ok" });
        },
      },
      documents: {
        importDocx: () => {
          called.push("docx");
          return Promise.resolve({ document: makeTestDoc({ id: asDocumentId("doc_docx") }) });
        },
        create: () => {
          called.push("doc-create");
          return Promise.resolve(makeTestDoc({ id: asDocumentId("doc_text") }));
        },
      },
      attachments: {
        upload: () => {
          called.push("attachment");
          return Promise.resolve({ downloadUrl: "/api/v1/attachments/att_1/download" });
        },
      },
    } as unknown as QuickCaptureGateway;

    const spaceId = asSpaceId("spc_inbox");
    expect(
      await ingestDroppedFileWithHandlers(
        {
          file: new File(["%PDF"], "spec.pdf", { type: "application/pdf" }),
          client: gateway,
          targetSpaceId: spaceId,
          noTargetSpaceError: "No space",
        },
        "Unsupported",
      ),
    ).toBe(asDocumentId("doc_pdf"));

    expect(
      await ingestDroppedFileWithHandlers(
        {
          file: new File(["hello"], "note.md", { type: "text/markdown" }),
          client: gateway,
          targetSpaceId: spaceId,
          noTargetSpaceError: "No space",
        },
        "Unsupported",
      ),
    ).toBe(asDocumentId("doc_text"));

    let unsupportedError: unknown = null;
    try {
      await ingestDroppedFileWithHandlers(
        {
          file: new File(["bin"], "archive.zip", { type: "application/zip" }),
          client: gateway,
          targetSpaceId: spaceId,
          noTargetSpaceError: "No space",
        },
        "Unsupported archive.zip",
      );
    } catch (err) {
      unsupportedError = err;
    }
    expect(unsupportedError).toBeInstanceOf(Error);
    expect((unsupportedError as Error).message).toBe("Unsupported archive.zip");
    expect(called).toEqual(["pdf", "doc-create"]);
  });
});
