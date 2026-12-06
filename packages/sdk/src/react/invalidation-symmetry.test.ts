import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import {
  asDocumentId,
  asEventId,
  asHighlightId,
  asSpaceId,
  asWorkspaceId,
  type DocumentId,
  type InkadeEvent,
  type InkadeEventEnvelopeBase,
} from "@inkade/core";
import type { QueryClient } from "@tanstack/react-query";
import { inkadeInvalidations, inkadeQueryKeys } from "../query-keys.ts";
import { applyInkadeEventToQueryCache } from "./realtime.ts";

/** Records every `invalidateQueries` prefix so two code paths can be compared key for key. */
function recordingClient(): {
  readonly client: Pick<QueryClient, "invalidateQueries">;
  readonly keys: readonly (readonly unknown[])[];
} {
  const keys: (readonly unknown[])[] = [];
  const client = {
    invalidateQueries: (filters: { queryKey: readonly unknown[] }) => {
      keys.push(filters.queryKey);
      return Promise.resolve();
    },
  } as unknown as Pick<QueryClient, "invalidateQueries">;
  return { client, keys };
}

function makeEventBase(overrides: Partial<InkadeEventEnvelopeBase> = {}): InkadeEventEnvelopeBase {
  return {
    seq: 1,
    eventId: asEventId("evt_symmetry"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_1"),
    actorType: "agent",
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

function changedEvent(
  entity: "document" | "space" | "outline" | "thread_binding",
  overrides: Partial<InkadeEventEnvelopeBase> = {},
): InkadeEvent<"entity.changed"> {
  return {
    ...makeEventBase(overrides),
    type: "entity.changed",
    payload: { entity, action: "updated", entityId: overrides.documentId ?? "doc_1" },
  };
}

function sorted(keys: readonly (readonly unknown[])[]): readonly string[] {
  return [...new Set(keys.map((key) => JSON.stringify(key)))].sort();
}

function readSource(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

describe("inkadeInvalidations symmetry between mutations and live SSE events", () => {
  test("document change emits the same contract from both paths", () => {
    const docId = asDocumentId("doc_symmetry");
    const event = recordingClient();
    applyInkadeEventToQueryCache(
      event.client,
      changedEvent("document", { documentId: docId, documentKind: "article" }),
    );

    const mutation = recordingClient();
    inkadeInvalidations.documentChanged(mutation.client, { documentId: docId, kind: "article" });

    expect(sorted(event.keys)).toEqual(sorted(mutation.keys));
    expect(sorted(event.keys)).toContain(JSON.stringify(inkadeQueryKeys.document(docId)));
  });

  test("outline change emits the same contract from both paths", () => {
    const docId = asDocumentId("doc_outline");
    const event = recordingClient();
    applyInkadeEventToQueryCache(
      event.client,
      changedEvent("outline", { documentId: docId, documentKind: "outline" }),
    );

    const mutation = recordingClient();
    inkadeInvalidations.outlineChanged(mutation.client, docId);

    expect(sorted(event.keys)).toEqual(sorted(mutation.keys));
    expect(sorted(event.keys)).toContain(JSON.stringify(inkadeQueryKeys.outlineNodes(docId)));
  });

  test("space change emits the same contract from both paths", () => {
    const event = recordingClient();
    applyInkadeEventToQueryCache(event.client, changedEvent("space"));

    const mutation = recordingClient();
    inkadeInvalidations.spaceChanged(mutation.client);

    expect(sorted(event.keys)).toEqual(sorted(mutation.keys));
  });

  test("thread binding change emits the same contract from both paths", () => {
    const docId = asDocumentId("doc_binding");
    const event = recordingClient();
    applyInkadeEventToQueryCache(
      event.client,
      changedEvent("thread_binding", { documentId: docId }),
    );

    const mutation = recordingClient();
    inkadeInvalidations.threadBindingChanged(mutation.client);

    expect(sorted(event.keys)).toEqual(sorted(mutation.keys));
  });

  test("the document contract covers the workspace counters and graph it used to miss", () => {
    const docId: DocumentId = asDocumentId("doc_counters");
    const { client, keys } = recordingClient();
    inkadeInvalidations.documentChanged(client, { documentId: docId });

    expect(sorted(keys)).toContain(JSON.stringify(inkadeQueryKeys.workspaceSummary()));
    expect(sorted(keys)).toContain(JSON.stringify(inkadeQueryKeys.storageBuckets()));
    expect(sorted(keys)).toContain(JSON.stringify(["inkade", "workspace-graph"]));
    expect(sorted(keys)).toContain(JSON.stringify(["inkade", "search"]));
  });

  test("highlight change keeps document-scoped and workspace-wide shapes apart", () => {
    const docId = asDocumentId("doc_hl");
    const highlightId = asHighlightId("hlt_1");
    const scoped = recordingClient();
    inkadeInvalidations.highlightChanged(scoped.client, { documentId: docId, highlightId });
    expect(sorted(scoped.keys)).toContain(JSON.stringify(inkadeQueryKeys.highlights(docId)));
    expect(sorted(scoped.keys)).toContain(
      JSON.stringify(inkadeQueryKeys.highlightComments(highlightId)),
    );

    const wide = recordingClient();
    inkadeInvalidations.highlightChanged(wide.client);
    expect(sorted(wide.keys)).toContain(JSON.stringify(["inkade", "highlights"]));
    expect(sorted(wide.keys)).toContain(JSON.stringify(["inkade", "comment-threads"]));
  });

  test("no module but query-keys.ts writes a raw invalidation or __none__ query sentinel", () => {
    const reactFiles = [
      "./realtime.ts",
      ...readdirSync(new URL("./mutations/", import.meta.url))
        .filter((f) => f.endsWith(".ts"))
        .map((f) => `./mutations/${f}`),
      ...readdirSync(new URL("./queries/", import.meta.url))
        .filter((f) => f.endsWith(".ts"))
        .map((f) => `./queries/${f}`),
    ];
    for (const relative of reactFiles) {
      const source = readSource(relative);
      expect(source.includes("invalidateQueries(")).toBe(false);
      expect(source.includes("inkadeQueryKeys.all")).toBe(false);
      expect(source.includes('"__none__"')).toBe(false);
    }
  });
});
