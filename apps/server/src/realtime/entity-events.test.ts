import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { makeOwnerPrincipal, makeScopedPrincipal } from "../test/harness.ts";
import {
  documentEntityChanged,
  spaceEntityChanged,
  workspaceEntityChanged,
} from "./entity-events.ts";

const principal = makeOwnerPrincipal({ userId: "usr_1" });

const doc = {
  id: asDocumentId("doc_1"),
  spaceId: asSpaceId("spc_1"),
  kind: "outline" as const,
  tags: ["#alpha", "#beta"],
};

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

  test("scoped token principals stamp agent actor identity alongside document scope metadata", () => {
    const scopedPrincipal = makeScopedPrincipal({
      permission: "write",
      spaceIds: [doc.spaceId],
      allowedKinds: ["outline"],
    });
    const event = documentEntityChanged(scopedPrincipal, doc, {
      entity: "document",
      action: "created",
      entityId: doc.id,
    });
    expect(event.actorType).toBe("agent");
    expect(event.workspaceId).toBe(scopedPrincipal.workspaceId);
    expect(event.spaceId).toBe(doc.spaceId);
    expect(event.documentKind).toBe("outline");
    expect(event.tags).toEqual(["#alpha", "#beta"]);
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
});
