import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asAttachmentId, asDocumentId } from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import { QueryClient } from "@tanstack/react-query";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../test-utils/factories.ts";
import { bindQuickCaptureAttachments, formatUninsertedAttachmentLinks } from "./quick-capture/quick-capture-types.ts";
import { attachCaptureAdeBinding } from "./useQuickCaptureMutations.ts";

describe("attachCaptureAdeBinding", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  function makeClient(result: "resolve" | "reject"): {
    readonly client: InkadeClient;
    readonly calls: Array<Record<string, unknown>>;
  } {
    const calls: Array<Record<string, unknown>> = [];
    const client = createTestInkadeClient();
    Object.defineProperty(client.threadBindings, "upsert", {
      configurable: true,
      value: (input: Record<string, unknown>) => {
        calls.push(input);
        return result === "resolve"
          ? Promise.resolve({ id: "thb_capture_1" })
          : Promise.reject(new Error("thread-bindings unavailable"));
      },
    });
    return { client, calls };
  }

  test("a failed binding is reported as soft failure and never throws", async () => {
    const { client, calls } = makeClient("reject");
    const queryClient = new QueryClient();

    const bound = await attachCaptureAdeBinding({
      client,
      queryClient,
      input: {
        docId: asDocumentId("doc_capture_1"),
        nodeId: null,
        title: "Captured note",
        excerpt: "Body excerpt",
      },
    });

    expect(bound).toBe(false);
    expect(calls).toHaveLength(1);
  });

  test("a successful binding queues the document for ADE pickup", async () => {
    const { client, calls } = makeClient("resolve");
    const queryClient = new QueryClient();

    const bound = await attachCaptureAdeBinding({
      client,
      queryClient,
      input: {
        docId: asDocumentId("doc_capture_2"),
        nodeId: null,
        title: "Captured note",
        excerpt: "Body excerpt",
      },
    });

    expect(bound).toBe(true);
    expect(calls[0]).toMatchObject({
      target: { entityType: "document", entityId: "doc_capture_2" },
      adeKind: "any",
      status: "queued",
      title: "Captured note",
      unreadResult: false,
    });
  });

  test("formats uninserted attachment markdown links and binds all ready attachments safely", async () => {
    const links = formatUninsertedAttachmentLinks([
      {
        localId: "1",
        attachmentId: asAttachmentId("att_1"),
        filename: "pic.png",
        mimeType: "image/png",
        byteSize: 100,
        downloadUrl: "/api/v1/attachments/att_1/download",
        insertedInline: true,
      },
      {
        localId: "2",
        attachmentId: asAttachmentId("att_2"),
        filename: "spec.pdf",
        mimeType: "application/pdf",
        byteSize: 512,
        downloadUrl: "/api/v1/attachments/att_2/download",
        insertedInline: false,
      },
    ]);
    expect(links).toBe("[spec.pdf](/api/v1/attachments/att_2/download)");

    const bound: string[] = [];
    const client = createTestInkadeClient();
    client.entityAttachments.bind = (attId, input) => {
      bound.push(`${attId}->${input.entityType}:${input.entityId}`);
      if (attId === asAttachmentId("att_2")) return Promise.reject(new Error("fail"));
      return Promise.resolve({} as Awaited<ReturnType<typeof client.entityAttachments.bind>>);
    };
    const failures = await bindQuickCaptureAttachments(
      client,
      { entityType: "document", entityId: asDocumentId("doc_1") },
      [
        {
          localId: "1",
          attachmentId: asAttachmentId("att_1"),
          filename: "pic.png",
          mimeType: "image/png",
          byteSize: 100,
          downloadUrl: "/api/v1/attachments/att_1/download",
          insertedInline: false,
        },
        {
          localId: "2",
          attachmentId: asAttachmentId("att_2"),
          filename: "spec.pdf",
          mimeType: "application/pdf",
          byteSize: 512,
          downloadUrl: "/api/v1/attachments/att_2/download",
          insertedInline: false,
        },
      ],
    );
    expect(bound).toEqual(["att_1->document:doc_1", "att_2->document:doc_1"]);
    expect(failures).toBe(1);
  });
});
