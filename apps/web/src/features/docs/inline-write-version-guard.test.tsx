import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, type DocumentRecord, type DocumentAutosaveStatus } from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act, createElement, useRef, useState } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { QueryClient } from "@tanstack/react-query";
import {
  renderWithApp,
  type RenderedAppHandle,
} from "../../test-utils/render-with-app.tsx";
import type { DocumentConflictState } from "./useDocumentSaveAndOutlineMutations.ts";
import { useDocumentSaveAndOutlineMutations } from "./useDocumentSaveAndOutlineMutations.ts";
import { useDocumentMetaMutations } from "./useDocumentMetaMutations.ts";

const DOCUMENT_ID = asDocumentId("doc_inline_guard");
const SPACE_ID = asSpaceId("spc_inline_guard");

interface CapturedRequest {
  readonly method: string;
  readonly url: string;
  readonly body: Record<string, unknown> | null;
}

function captureBody(init: RequestInit | undefined): Record<string, unknown> | null {
  if (typeof init?.body !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(init.body);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function makeClient(options: {
  readonly requests: CapturedRequest[];
  readonly conflictOnWrite: boolean;
  readonly latestDoc: () => DocumentRecord;
}) {
  return createTestInkadeClient((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    options.requests.push({ method, url, body: captureBody(init) });
    if (method !== "GET" && options.conflictOnWrite) {
      return Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: "VERSION_CONFLICT", message: "stale version" } }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
      );
    }
    const document = options.latestDoc();
    return Promise.resolve(
      new Response(JSON.stringify({ document }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

const noTranslation = ((key: string) => key) as never;

describe("inline document writes carry expectedVersion", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("inline tags and properties send the cached version and converge on a 409", async () => {
    harness = installWebDomHarness({ url: "http://localhost/library", locale: "en-US" });
    const requests: CapturedRequest[] = [];
    // The server already moved to v8 while this tab still holds v7: the next inline write must
    // be rejected instead of overwriting the concurrent change.
    const serverDoc = makeTestDoc({ id: DOCUMENT_ID, spaceId: SPACE_ID, version: 8, tags: ["server"] });
    // `gcTime: Infinity` keeps unobserved cache entries alive so the test can assert on the
    // converged document after the conflict round-trip.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
    });
    queryClient.setQueryData(
      inkadeQueryKeys.document(DOCUMENT_ID),
      makeTestDoc({ id: DOCUMENT_ID, spaceId: SPACE_ID, version: 7, tags: ["old"] }),
    );
    const client = makeClient({
      requests,
      conflictOnWrite: true,
      latestDoc: () => serverDoc,
    });

    function Probe() {
      const { updateTagsMutation, updatePropsMutation } = useDocumentMetaMutations({
        t: noTranslation,
        documentId: DOCUMENT_ID,
      });
      return createElement(
        "div",
        null,
        createElement(
          "button",
          {
            "data-testid": "tags",
            onClick: () => updateTagsMutation.mutate(["old", "next"]),
          },
          "tags",
        ),
        createElement(
          "button",
          { "data-testid": "props", onClick: () => updatePropsMutation.mutate({ rank: 3 }) },
          "props",
        ),
      );
    }

    rendered = await renderWithApp(createElement(Probe), {
      client,
      container: harness.container,
      queryClient,
    });
    await act(async () => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="tags"]')!.click();
      await Promise.resolve();
    });
    await waitForCondition(
      () => requests.some((request) => request.method !== "GET"),
      { label: "tags write issued" },
    );
    const tagsWrite = requests.find((request) => request.method !== "GET");
    expect(tagsWrite?.body?.expectedVersion).toBe(7);
    expect(tagsWrite?.body?.tags).toEqual(["old", "next"]);

    // Stale write rejected -> the authoritative document is refetched instead of overwritten.
    await waitForCondition(
      () =>
        requests.some(
          (request) =>
            request.method === "GET" && request.url.includes(`/documents/${DOCUMENT_ID}`),
        ),
      { label: "conflict recovery refetch" },
    );
    await waitForCondition(
      () =>
        queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(DOCUMENT_ID))?.version === 8,
      { label: "cache converged to server version" },
    );

    requests.length = 0;
    await act(async () => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="props"]')!.click();
      await Promise.resolve();
    });
    await waitForCondition(() => requests.some((request) => request.method !== "GET"), {
      label: "properties write issued",
    });
    const propsWrite = requests.find((request) => request.method !== "GET");
    expect(propsWrite?.body?.expectedVersion).toBe(8);
    expect(propsWrite?.body?.properties).toEqual({ rank: 3 });
  });

  it("inline title commit sends the cached version", async () => {
    harness = installWebDomHarness({ url: "http://localhost/docs/doc_inline_guard", locale: "en-US" });
    const requests: CapturedRequest[] = [];
    const serverDoc = makeTestDoc({ id: DOCUMENT_ID, spaceId: SPACE_ID, version: 5, title: "New title" });
    // `gcTime: Infinity` keeps unobserved cache entries alive so the test can assert on the
    // converged document after the conflict round-trip.
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
    });
    const staleDoc = makeTestDoc({ id: DOCUMENT_ID, spaceId: SPACE_ID, version: 5, title: "Old title" });
    queryClient.setQueryData(inkadeQueryKeys.document(DOCUMENT_ID), staleDoc);
    const client = makeClient({ requests, conflictOnWrite: false, latestDoc: () => serverDoc });

    function Probe() {
      const latestDraftRef = useRef("");
      const [, setConflict] = useState<DocumentConflictState | null>(null);
      const [, setIsDirty] = useState(false);
      const [, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
      const { commitTitle } = useDocumentSaveAndOutlineMutations({
        t: noTranslation,
        documentId: DOCUMENT_ID,
        doc: staleDoc,
        splitDocId: null,
        latestDraftRef,
        setConflict,
        setIsDirty,
        setAutosaveStatus,
      });
      return createElement(
        "button",
        {
          "data-testid": "title",
          onClick: () => commitTitle({ title: "New title", syncBacklinks: false }),
        },
        "title",
      );
    }

    rendered = await renderWithApp(createElement(Probe), {
      client,
      container: harness.container,
      queryClient,
    });
    await act(async () => {
      harness!.container.querySelector<HTMLButtonElement>('[data-testid="title"]')!.click();
      await Promise.resolve();
    });
    await waitForCondition(() => requests.some((request) => request.method !== "GET"), {
      label: "title write issued",
    });
    const titleWrite = requests.find((request) => request.method !== "GET");
    expect(titleWrite?.body?.title).toBe("New title");
    expect(titleWrite?.body?.expectedVersion).toBe(5);
  });
});
