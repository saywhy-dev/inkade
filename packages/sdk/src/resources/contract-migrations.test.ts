import { describe, expect, test } from "bun:test";
import { asAttachmentId, asBriefingJobId, asDocumentId, asProjectId, asSavedViewId, asSpaceId, asTemplateId } from "@inkade/core";
import { createBriefingsResource } from "./briefings.ts";
import { createClipsResource, createSavedViewsResource, createShareLinksResource, createTemplatesResource, createViewsResource } from "./clips.ts";
import { createDocumentsResource } from "./documents.ts";
import { createEntityAttachmentsResource } from "./entities.ts";
import { createIngestAudioResource } from "./ingest-pdf.ts";
import { InkadeHttpTransport, type FetchLike } from "../http-transport.ts";
import { jsonResponse } from "../test-helpers/index.ts";

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly body: string | undefined;
}

function makeRecorder(handler: (request: RecordedRequest) => unknown): {
  readonly requests: RecordedRequest[];
  readonly transport: InkadeHttpTransport;
} {
  const requests: RecordedRequest[] = [];
  const fetch: FetchLike = (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const request: RecordedRequest = {
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    requests.push(request);
    return Promise.resolve(jsonResponse(handler(request)));
  };
  return {
    requests,
    transport: new InkadeHttpTransport({ baseUrl: "http://127.0.0.1:4820", fetch }),
  };
}

function parseBody(request: RecordedRequest | undefined): unknown {
  return JSON.parse(request?.body ?? "{}");
}

describe("SDK contract migrations (templates, saved views, views, share links, viewer context, attachments)", () => {
  test("templates resource binds every descriptor path, params, and default payload", async () => {
    const { requests, transport } = makeRecorder((request) => {
      if (request.method === "GET") return { templates: [] };
      if (request.url.endsWith("/apply")) return { document: {}, nodes: [] };
      if (request.method === "DELETE") return { deleted: true, id: asTemplateId("tpl_1") };
      if (request.method === "POST") return { template: { id: asTemplateId("tpl_1") } };
      return { template: { id: asTemplateId("tpl_1") } };
    });
    const templates = createTemplatesResource(transport);

    await templates.list("article");
    expect(requests[0]?.url).toBe("http://127.0.0.1:4820/api/v1/templates?kind=article");

    await templates.create({ name: "Daily", kind: "article" });
    expect(requests[1]?.method).toBe("POST");
    expect(parseBody(requests[1])).toEqual({
      description: "",
      contentMarkdown: "",
      isDefaultDaily: false,
      name: "Daily",
      kind: "article",
    });

    await templates.update(asTemplateId("tpl_1"), { name: "Renamed" });
    expect(requests[2]?.url).toBe("http://127.0.0.1:4820/api/v1/templates/tpl_1");
    expect(requests[2]?.method).toBe("PATCH");
    expect(parseBody(requests[2])).toEqual({ name: "Renamed" });

    await templates.delete(asTemplateId("tpl_1"));
    expect(requests[3]?.method).toBe("DELETE");

    await templates.apply(asTemplateId("tpl_1"), {});
    expect(requests[4]?.url).toBe("http://127.0.0.1:4820/api/v1/templates/tpl_1/apply");
    expect(parseBody(requests[4])).toEqual({});
  });

  test("saved views, view query, and public share links stay on their contract descriptors", async () => {
    const { requests, transport } = makeRecorder((request) => {
      if (request.url.includes("/api/v1/saved-views")) return { savedViews: [], savedView: {} };
      if (request.url.includes("/api/v1/views/query")) {
        return {
          documents: [],
          totalCount: 0,
          limit: 50,
          offset: 0,
          schemaFields: [],
          numericAggregates: [],
        };
      }
      return { document: {}, shareToken: "tok" };
    });

    const savedViews = createSavedViewsResource(transport);
    await savedViews.list();
    expect(requests[0]?.url).toBe("http://127.0.0.1:4820/api/v1/saved-views");

    await savedViews.create({ name: "Inbox" });
    expect(parseBody(requests[1])).toEqual({ filter: {}, sortOrder: 0, name: "Inbox" });

    await savedViews.update(asSavedViewId("sv_1"), { name: "Renamed" });
    expect(requests[2]?.url).toBe("http://127.0.0.1:4820/api/v1/saved-views/sv_1");
    expect(requests[2]?.method).toBe("PATCH");

    await savedViews.delete(asSavedViewId("sv_1"));
    expect(requests[3]?.method).toBe("DELETE");

    // `ViewQueryRequestInput` admits omitted `limit`/`offset` defaults that the server fills in.
    const views = createViewsResource(transport);
    await views.query({ entityType: "document" });
    expect(requests[4]?.url).toBe("http://127.0.0.1:4820/api/v1/views/query");
    expect(requests[4]?.method).toBe("POST");
    expect(parseBody(requests[4])).toEqual({ entityType: "document" });

    const shareLinks = createShareLinksResource(transport);
    await shareLinks.getPublic("tok/with/slashes");
    expect(requests[5]?.url).toBe(
      "http://127.0.0.1:4820/api/v1/public/shares/tok%2Fwith%2Fslashes",
    );
    expect(requests[5]?.method).toBe("GET");
  });

  test("attachment bind/unbind bind the attachment contract descriptors", async () => {
    const { requests, transport } = makeRecorder(() => ({
      binding: { id: "att_1" },
      deleted: true,
      unbound: true,
    }));
    const attachments = createEntityAttachmentsResource(transport);

    await attachments.bind(asAttachmentId("att_1"), { entityType: "document", entityId: "doc_1" });
    expect(requests[0]?.url).toBe("http://127.0.0.1:4820/api/v1/attachments/att_1/bind");
    expect(requests[0]?.method).toBe("POST");
    expect(parseBody(requests[0])).toEqual({ entityType: "document", entityId: "doc_1" });

    await attachments.unbind(asAttachmentId("att_1"), {
      entityType: "document",
      entityId: "doc_1",
    });
    expect(requests[1]?.url).toBe("http://127.0.0.1:4820/api/v1/attachments/att_1/unbind");
    expect(requests[1]?.method).toBe("POST");
  });

  test("briefing updates accept partial sources/target without defaulted subfields", async () => {
    const { requests, transport } = makeRecorder(() => ({ job: {} }));
    const briefings = createBriefingsResource(transport);

    await briefings.updateJob(asBriefingJobId("brj_1"), {
      sources: { spaceIds: "*" },
      target: { mode: "daily_section" },
      enabled: false,
    });
    expect(requests[0]?.url).toBe("http://127.0.0.1:4820/api/v1/briefings/jobs/brj_1");
    expect(requests[0]?.method).toBe("PATCH");
    expect(parseBody(requests[0])).toEqual({
      sources: { spaceIds: "*" },
      target: { mode: "daily_section" },
      enabled: false,
    });
  });

  test("viewer context reads/writes bind the realtime contract descriptors", async () => {
    const { requests, transport } = makeRecorder((request) =>
      request.method === "POST"
        ? { cleared: false, context: null }
        : { context: null, document: null },
    );
    const resource = createDocumentsResource(transport);

    await resource.getViewerContext();
    expect(requests[0]?.url).toBe("http://127.0.0.1:4820/api/v1/viewer-context");
    expect(requests[0]?.method).toBe("GET");

    await resource.updateViewerContext({
      documentId: asDocumentId("doc_1"),
      viewMode: "reader",
    });
    expect(requests[1]?.url).toBe("http://127.0.0.1:4820/api/v1/viewer-context");
    expect(requests[1]?.method).toBe("POST");
    expect(parseBody(requests[1])).toEqual({ documentId: "doc_1", viewMode: "reader" });
  });

  test("X4 capture source filter, document handoff, clip ingestUrl, and audio ingest bind contract descriptors cleanly", async () => {
    const { requests, transport } = makeRecorder((request) => {
      if (request.url.includes("/documents/doc_cap/handoff")) {
        return {
          action: "move_to_target",
          sourceDocument: { id: asDocumentId("doc_cap") },
          targetDocument: null,
          createdNode: null,
          projectLink: null,
          sourceLink: null,
        };
      }
      if (request.url.includes("/clips/ingest-url")) {
        return { document: { id: asDocumentId("doc_clip") }, mirroredImages: 0 };
      }
      if (request.url.includes("/ingest/audio")) {
        return {
          text: "hello",
          language: "en",
          durationSec: 1,
          attachmentId: asAttachmentId("att_1"),
          assetId: "ast_1",
        };
      }
      return { documents: [], total: 0, hasMore: false };
    });

    const docs = createDocumentsResource(transport);
    await docs.list({ captureOriginGroup: "mobile", captureSource: "mobile_quick" });
    expect(requests[0]?.url).toContain("captureOriginGroup=mobile");
    expect(requests[0]?.url).toContain("captureSource=mobile_quick");

    await docs.handoff(asDocumentId("doc_cap"), {
      action: "move_to_target",
      targetSpaceId: asSpaceId("spc_research"),
      targetProjectId: asProjectId("prj_1"),
      expectedVersion: 1,
    });
    expect(requests[1]?.url).toBe("http://127.0.0.1:4820/api/v1/documents/doc_cap/handoff");
    expect(requests[1]?.method).toBe("POST");
    expect(parseBody(requests[1])).toEqual({
      action: "move_to_target",
      targetSpaceId: "spc_research",
      targetProjectId: "prj_1",
      expectedVersion: 1,
    });

    const clips = createClipsResource(transport);
    await clips.ingestUrl({
      url: "https://inkade.app/guide",
      captureSource: "mobile_share",
      captureClient: "inkade-mobile/ios",
    });
    expect(requests[2]?.url).toBe("http://127.0.0.1:4820/api/v1/clips/ingest-url");
    expect(parseBody(requests[2])).toMatchObject({
      url: "https://inkade.app/guide",
      captureSource: "mobile_share",
      captureClient: "inkade-mobile/ios",
    });

    const audio = createIngestAudioResource(transport);
    await audio.transcribe({
      filename: "memo.webm",
      mimeType: "audio/webm",
      contentBase64: "AQID",
      mode: "raw_only",
      captureSource: "mobile_voice",
      captureClient: "inkade-mobile/ios",
    });
    expect(requests[3]?.url).toBe("http://127.0.0.1:4820/api/v1/ingest/audio");
    expect(parseBody(requests[3])).toMatchObject({
      captureSource: "mobile_voice",
      captureClient: "inkade-mobile/ios",
    });

    let capturedForm: FormData | null = null;
    const multipartFetch: FetchLike = (_input, init) => {
      capturedForm = init?.body instanceof FormData ? init.body : null;
      return Promise.resolve(
        jsonResponse({
          text: "hi",
          language: null,
          durationSec: null,
          attachmentId: asAttachmentId("att_2"),
          assetId: "ast_2",
        }),
      );
    };
    const multipartTransport = new InkadeHttpTransport({
      baseUrl: "http://127.0.0.1:4820",
      fetch: multipartFetch,
    });
    const audioMultipart = createIngestAudioResource(multipartTransport);
    await audioMultipart.transcribe({
      file: new Blob(["abc"], { type: "audio/webm" }),
      captureSource: "mobile_voice",
      captureClient: "inkade-mobile/android",
    });
    expect(capturedForm).not.toBeNull();
    if (capturedForm) {
      expect((capturedForm as FormData).get("captureSource")).toBe("mobile_voice");
      expect((capturedForm as FormData).get("captureClient")).toBe("inkade-mobile/android");
    }
  });
});
