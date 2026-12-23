import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import {
  asDocumentId,
  asEntityCommentId,
  asEventId,
  type CustomEntityType,
  type DocumentId,
  type InkadeEvent,
  type InkadeEventEnvelopeBase,
  type OpenEntityType,
} from "@inkade/core";
import type { QueryClient } from "@tanstack/react-query";
import { inkadeInvalidations } from "@inkade/sdk";
import { inkadeQueryKeys } from "@inkade/sdk";
import { makeTestEventBase } from "./test-helpers/index.ts";
import { applyInkadeEventToQueryCache } from "./realtime.ts";
import { ObjectReplicaController } from "./controllers/object-replica.ts";
import {
  SYNCED_ENTITY_CACHE_REGISTRY,
  type SyncedEntityCacheDescriptor,
} from "./replica/synced-entity-registry.ts";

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

function changedEvent(
  entity: InkadeEvent<"entity.changed">["payload"]["entity"],
  overrides: Partial<InkadeEventEnvelopeBase> = {},
  payloadOverrides: Partial<InkadeEvent<"entity.changed">["payload"]> = {},
): InkadeEvent<"entity.changed"> {
  return {
    ...makeTestEventBase({ eventId: asEventId("evt_symmetry"), ...overrides }),
    type: "entity.changed",
    payload: { entity, action: "updated", entityId: overrides.documentId ?? "doc_1", entitySubtype: null, target: null, relatedDocumentId: null, commentId: null, taskId: null, projectId: null, targetTokenId: null, targetUserId: null, meta: null, ...payloadOverrides },
  };
}

function sorted(keys: readonly (readonly unknown[])[]): readonly string[] {
  return [...new Set(keys.map((key) => JSON.stringify(key)))].sort();
}

function readSource(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

/**
 * Lexically strips TypeScript comments (`//`, `/* ... *\/`) and string/template text
 * while preserving code inside `${...}` template expressions, so static contract checks
 * never false-positive on comments or log strings.
 */
function stripTsCommentsAndStrings(source: string): string {
  let out = "";
  let i = 0;
  const n = source.length;
  const templateBraceDepths: number[] = [];

  while (i < n) {
    const ch = source[i]!;
    const next = source[i + 1];

    // Line comment
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i += 1;
      out += " ";
      continue;
    }
    // Block comment
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) i += 1;
      i += 2;
      out += " ";
      continue;
    }
    // Single or double quoted string
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < n && source[i] !== quote) {
        if (source[i] === "\\") i += 2;
        else i += 1;
      }
      i += 1;
      out += " ";
      continue;
    }
    // Template literal start or resume after `}`
    if (ch === "`") {
      i += 1;
      while (i < n) {
        if (source[i] === "\\") {
          i += 2;
        } else if (source[i] === "`") {
          i += 1;
          break;
        } else if (source[i] === "$" && source[i + 1] === "{") {
          templateBraceDepths.push(0);
          i += 2;
          out += " ";
          break;
        } else {
          i += 1;
        }
      }
      out += " ";
      continue;
    }
    if (templateBraceDepths.length > 0) {
      if (ch === "{") {
        templateBraceDepths[templateBraceDepths.length - 1]! += 1;
      } else if (ch === "}") {
        const depth = templateBraceDepths[templateBraceDepths.length - 1]!;
        if (depth === 0) {
          templateBraceDepths.pop();
          i += 1;
          // Resume scanning template literal body
          while (i < n) {
            if (source[i] === "\\") {
              i += 2;
            } else if (source[i] === "`") {
              i += 1;
              break;
            } else if (source[i] === "$" && source[i + 1] === "{") {
              templateBraceDepths.push(0);
              i += 2;
              out += " ";
              break;
            } else {
              i += 1;
            }
          }
          out += " ";
          continue;
        }
        templateBraceDepths[templateBraceDepths.length - 1] = depth - 1;
      }
    }
    out += ch;
    i += 1;
  }
  return out;
}

function hasRawInvalidationCall(source: string): {
  readonly rawInvalidateQueries: boolean;
  readonly rawAllPrefix: boolean;
} {
  const code = stripTsCommentsAndStrings(source);
  return {
    rawInvalidateQueries: /\binvalidateQueries\s*\(/.test(code),
    rawAllPrefix: /\binkadeQueryKeys\s*\.\s*all\b/.test(code),
  };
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
      changedEvent("outline_node", { documentId: docId, documentKind: "outline" }),
    );

    const mutation = recordingClient();
    inkadeInvalidations.outlineChanged(mutation.client, docId);

    expect(sorted(event.keys)).toEqual(sorted(mutation.keys));
    expect(sorted(event.keys)).toContain(JSON.stringify(inkadeQueryKeys.outlineNodes(docId)));
  });

  test("space change emits the same contract from both paths", () => {
    const spaceId = "spc_symmetry" as never;
    const event = recordingClient();
    applyInkadeEventToQueryCache(event.client, {
      ...makeTestEventBase({ eventId: asEventId("evt_symmetry"), spaceId }),
      type: "entity.changed",
      payload: { entity: "space", action: "updated", entityId: spaceId , entitySubtype: null, target: null, relatedDocumentId: null, commentId: null, taskId: null, projectId: null, targetTokenId: null, targetUserId: null, meta: null },
    });

    const mutation = recordingClient();
    inkadeInvalidations.spaceChanged(mutation.client, spaceId);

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

  test("entity comment change keeps target-scoped and prefix invalidation shapes aligned", () => {
    const docId = asDocumentId("doc_hl");
    const commentId = asEntityCommentId("cmt_1");
    const scoped = recordingClient();
    inkadeInvalidations.entityCommentChanged(scoped.client, {
      targetType: "document",
      targetId: docId,
      commentId,
    });
    expect(sorted(scoped.keys)).toContain(
      JSON.stringify(inkadeQueryKeys.entityCommentThreadsPrefix("document", docId)),
    );
    expect(sorted(scoped.keys)).toContain(
      JSON.stringify(inkadeQueryKeys.entityComment(commentId)),
    );

    const customType: CustomEntityType = "custom:reading_note";
    const customEvent = recordingClient();
    applyInkadeEventToQueryCache(
      customEvent.client,
      changedEvent(customType, {}, { entityId: "obj_read_1" }),
    );
    const customMut = recordingClient();
    inkadeInvalidations.customObjectChanged(customMut.client);
    expect(sorted(customEvent.keys)).toEqual(sorted(customMut.keys));

    const objectTypeEvent = recordingClient();
    applyInkadeEventToQueryCache(
      objectTypeEvent.client,
      changedEvent("object_type", {}, { entityId: customType }),
    );
    const objectTypeMut = recordingClient();
    inkadeInvalidations.objectTypeChanged(objectTypeMut.client);
    expect(sorted(objectTypeEvent.keys)).toEqual(sorted(objectTypeMut.keys));

    const blobEvent = recordingClient();
    applyInkadeEventToQueryCache(
      blobEvent.client,
      changedEvent("object_blob", {}, { target: { entityType: "document", entityId: docId } }),
    );
    const blobMut = recordingClient();
    inkadeInvalidations.attachmentBound(blobMut.client, { entityType: "document", entityId: docId });
    expect(sorted(blobEvent.keys)).toEqual(sorted(blobMut.keys));

    const wide = recordingClient();
    inkadeInvalidations.entityCommentChanged(wide.client);
    expect(sorted(wide.keys)).toContain(JSON.stringify(["inkade", "entity-comments"]));
    expect(sorted(wide.keys)).toContain(JSON.stringify(["inkade", "entity-comment-threads"]));
    expect(sorted(wide.keys)).toContain(JSON.stringify(inkadeQueryKeys.entityCommentsPrefix()));
    expect(sorted(scoped.keys)).toContain(
      JSON.stringify(inkadeQueryKeys.entityCommentsPrefix()),
    );
  });

  test("SaaS multi-workspace, account, infinite documents, and unified search invalidations match key prefixes", () => {
    const ws = recordingClient();
    inkadeInvalidations.workspacesChanged(ws.client);
    expect(sorted(ws.keys)).toContain(JSON.stringify(inkadeQueryKeys.workspaces()));
    expect(sorted(ws.keys)).toContain(JSON.stringify(inkadeQueryKeys.whoami()));

    const members = recordingClient();
    inkadeInvalidations.workspaceMembersChanged(members.client, "ws_team" as never);
    expect(sorted(members.keys)).toContain(
      JSON.stringify(inkadeQueryKeys.workspaceMembers("ws_team" as never)),
    );
    expect(sorted(members.keys)).toContain(JSON.stringify(inkadeQueryKeys.workspaces()));

    const invites = recordingClient();
    inkadeInvalidations.workspaceInvitationsChanged(invites.client, "ws_team" as never, "tok_abc");
    expect(sorted(invites.keys)).toContain(
      JSON.stringify(inkadeQueryKeys.workspaceInvitations("ws_team" as never)),
    );
    expect(sorted(invites.keys)).toContain(
      JSON.stringify(inkadeQueryKeys.invitationPreview("tok_abc")),
    );

    const sessions = recordingClient();
    inkadeInvalidations.accountSessionsChanged(sessions.client);
    expect(sorted(sessions.keys)).toEqual([JSON.stringify(inkadeQueryKeys.accountSessions())]);

    const search = recordingClient();
    inkadeInvalidations.searchIndex(search.client);
    expect(sorted(search.keys)).toContain(JSON.stringify(inkadeQueryKeys.unifiedSearchPrefix()));

    // Infinite document keys share the ["inkade", "documents"] prefix invalidated by documentChanged.
    const infiniteKey = inkadeQueryKeys.infiniteDocuments({ kind: "article" });
    expect(infiniteKey.slice(0, 2)).toEqual([...inkadeQueryKeys.documentsPrefix()]);
    expect(infiniteKey[3]).toBe("infinite");
  });

  test("no module but query-keys.ts writes a raw invalidation or __none__ query sentinel (comment- and string-safe lexical check)", () => {
    // Sanity-check that comments/strings do not trigger false positives while real calls do.
    expect(
      hasRawInvalidationCall(
        `// invalidateQueries({ queryKey: inkadeQueryKeys.all })\nconst note = "invalidateQueries(x) inkadeQueryKeys.all";`,
      ),
    ).toEqual({ rawInvalidateQueries: false, rawAllPrefix: false });
    expect(
      hasRawInvalidationCall(`queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.all });`),
    ).toEqual({ rawInvalidateQueries: true, rawAllPrefix: true });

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
      const result = hasRawInvalidationCall(source);
      expect(result.rawInvalidateQueries).toBe(false);
      expect(result.rawAllPrefix).toBe(false);
      expect(source.includes('"__none__"')).toBe(false);
    }
  });

  test("ObjectReplicaController delegates directly to SYNCED_ENTITY_CACHE_REGISTRY with zero duplicate invalidator map", () => {
    const controllerSource = stripTsCommentsAndStrings(readSource("./controllers/object-replica.ts"));
    expect(controllerSource.includes("dispatchEntityInvalidation")).toBe(true);
    expect(/Readonly<\s*Record<\s*string\s*,\s*\(/.test(controllerSource)).toBe(false);

    const entries = Object.entries(SYNCED_ENTITY_CACHE_REGISTRY) as ReadonlyArray<
      readonly [string, SyncedEntityCacheDescriptor]
    >;
    expect(entries.length).toBe(26);

    for (const [entityType, descriptor] of entries) {
      const item = {
        entityType: entityType as OpenEntityType,
        entityId: "ent_sym_1",
        scopeRootId: "doc_sym_1",
        scopeRootType: "document" as const,
        data: { kind: "article", typeId: "custom:sym_type", blobId: "att_sym_1" },
      };

      const registryRec = recordingClient();
      descriptor.invalidateReplicaItem(registryRec.client, item);

      const controllerRec = recordingClient();
      const controller = new ObjectReplicaController({ invalidationSink: controllerRec.client });
      controller.handleReplicaChange({ upserts: [item] });

      expect(sorted(controllerRec.keys)).toEqual(sorted(registryRec.keys));

      for (const alias of descriptor.replicaAliases ?? []) {
        const aliasRec = recordingClient();
        const aliasController = new ObjectReplicaController({ invalidationSink: aliasRec.client });
        aliasController.handleReplicaChange({
          upserts: [{ ...item, entityType: alias as OpenEntityType }],
        });
        expect(sorted(aliasRec.keys)).toEqual(sorted(registryRec.keys));
      }
    }
  });
});
