import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type PublishableInkadeEvent,
} from "@inkade/core";
import type { Principal } from "../types.ts";
import {
  documentEntityChanged,
  publishDocumentEntityChanged,
  publishSpaceEntityChanged,
  publishWorkspaceEntityChanged,
  spaceEntityChanged,
  workspaceEntityChanged,
} from "./entity-events.ts";

const principal = {
  kind: "user",
  userId: "usr_1",
  workspaceId: asWorkspaceId("ws_default"),
  scope: { permission: "admin", spaceIds: "*" },
  actorType: "human",
  actorId: "usr_1",
} as unknown as Principal;

const doc = {
  id: asDocumentId("doc_1"),
  spaceId: asSpaceId("spc_1"),
  kind: "outline" as const,
  tags: ["#alpha", "#beta"],
};

function publisher() {
  const published: PublishableInkadeEvent[] = [];
  const sseHub = {
    publish: <K extends PublishableInkadeEvent["type"]>(input: PublishableInkadeEvent<K>) => {
      published.push(input as PublishableInkadeEvent);
      return input as never;
    },
  } as unknown as Parameters<typeof publishDocumentEntityChanged>[0];
  return { sseHub, published };
}

describe("entity-events", () => {
  test("document events carry the full scope tuple that gates SSE visibility", () => {
    const event = documentEntityChanged(principal, doc, {
      entity: "outline",
      action: "updated",
      entityId: "nod_1",
      relatedDocumentId: doc.id,
    });

    expect(event.type).toBe("entity.changed");
    expect(event.spaceId).toBe(doc.spaceId);
    expect(event.documentId).toBe(doc.id);
    expect(event.documentKind).toBe("outline");
    expect(event.tags).toEqual(["#alpha", "#beta"]);
    expect(event.actorType).toBe("human");
    expect(event.payload).toEqual({
      entity: "outline",
      action: "updated",
      entityId: "nod_1",
      relatedDocumentId: doc.id,
    });
  });

  test("optional payload fields are omitted, never null-filled", () => {
    const event = documentEntityChanged(principal, doc, {
      entity: "document",
      action: "updated",
      entityId: doc.id,
    });
    expect(Object.keys(event.payload).sort()).toEqual(["action", "entity", "entityId"]);
  });

  test("document events always take the document id from the document ref", () => {
    const event = documentEntityChanged(principal, doc, {
      entity: "document",
      action: "updated",
      entityId: "other",
      documentId: asDocumentId("doc_ignored"),
    });
    expect(event.documentId).toBe(doc.id);
  });

  test("space events keep spaceId and never invent document fields", () => {
    const event = spaceEntityChanged(principal, asSpaceId("spc_2"), {
      entity: "space",
      action: "created",
      entityId: "spc_2",
    });
    expect(event.spaceId).toBe(asSpaceId("spc_2"));
    expect(event.documentId).toBeUndefined();
    expect(event.documentKind).toBeUndefined();
    expect(event.tags).toBeUndefined();
  });

  test("space events may name a document without claiming its scope tuple", () => {
    const event = spaceEntityChanged(principal, asSpaceId("spc_2"), {
      entity: "ingest_webhook",
      action: "ingested",
      entityId: "wh_1",
      documentId: asDocumentId("doc_9"),
    });
    expect(event.documentId).toBe(asDocumentId("doc_9"));
    expect(event.documentKind).toBeUndefined();
  });

  test("workspace events use a null space", () => {
    const event = workspaceEntityChanged(principal, {
      entity: "token",
      action: "revoked",
      entityId: "tok_1",
    });
    expect(event.spaceId).toBeNull();
    expect(event.payload.entity).toBe("token");
  });

  test("publishers forward exactly the envelope the builders produce", () => {
    const { sseHub, published } = publisher();

    publishDocumentEntityChanged(sseHub, principal, doc, {
      entity: "document",
      action: "trashed",
      entityId: doc.id,
    });
    publishSpaceEntityChanged(sseHub, principal, asSpaceId("spc_3"), {
      entity: "briefing_job",
      action: "updated",
      entityId: "bjob_1",
    });
    publishWorkspaceEntityChanged(sseHub, principal, {
      entity: "preferences",
      action: "updated",
      entityId: "pref_1",
      meta: { updatedAt: "2024-01-01T00:00:00.000Z" },
    });

    expect(published).toHaveLength(3);
    expect(published[0]).toEqual(
      documentEntityChanged(principal, doc, {
        entity: "document",
        action: "trashed",
        entityId: doc.id,
      }),
    );
    expect(published[1]).toEqual(
      spaceEntityChanged(principal, asSpaceId("spc_3"), {
        entity: "briefing_job",
        action: "updated",
        entityId: "bjob_1",
      }),
    );
    expect(published[2]).toEqual(
      workspaceEntityChanged(principal, {
        entity: "preferences",
        action: "updated",
        entityId: "pref_1",
        meta: { updatedAt: "2024-01-01T00:00:00.000Z" },
      }),
    );
  });

  test("a token principal publishes as an agent", () => {
    const tokenPrincipal = {
      ...principal,
      kind: "token",
      actorType: "agent",
    } as unknown as Principal;
    const event = documentEntityChanged(tokenPrincipal, doc, {
      entity: "document",
      action: "created",
      entityId: doc.id,
    });
    expect(event.actorType).toBe("agent");
  });
});
