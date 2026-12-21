import { describe, expect, spyOn, test } from "bun:test";
import { Glob } from "bun";
import { resolve } from "node:path";
import ts from "typescript";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  computeSyncEntityChecksum,
  computeSyncNamespaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LEGACY_WIRE_PROTOCOL_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  sha256Hex,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncChecksumsResponse,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import {
  computeWorkerSafeSyncNamespaceId,
  resolveSyncNamespace,
} from "../browser/namespace-registry.ts";
import type {
  OutboxMutationRecord,
  ReplicaSyncMeta,
  StoredSyncEntity,
  SyncTransport,
} from "../types/index.ts";
import { AttachmentSyncManager } from "./attachment-gc.ts";
import { SyncEngine } from "./engine.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { computeSyncNamespace } from "./namespace.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const WS_ID = asWorkspaceId("ws_ver_boundary");
const SPC_ID = asSpaceId("spc_ver_boundary");
const DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5VB1");
const ATT_ID = asAttachmentId("att_01ARZ3NDEKTSV4RRFFQ69G5VB2");

const BUCKET_1_LOCAL_FILES = [
  "packages/core/src/sync/deterministic-ids.ts",
  "packages/sync-engine/src/core/namespace.ts",
  "packages/sync-engine/src/browser/namespace-registry.ts",
  "packages/sync-engine/src/sqlite/replica-mappers.ts",
  "packages/sync-engine/src/core/memory-replica-store.ts",
  "packages/sync-engine/src/core/protocol-mismatch-guard.ts",
  "packages/sync-engine/src/core/engine-helpers.ts",
  "packages/sync-engine/src/core/engine-lifecycle.ts",
  "apps/mobile/src/storage/sync-sqlite-store.ts",
  "apps/mobile/src/api/offline-sync-controller.ts",
  "apps/web/src/lib/sync-runtime/env-and-namespace.ts",
  "apps/web/src/lib/sync-runtime/runtime-methods.ts",
] as const;

const WIRE_PROTOCOL_IDENTIFIERS = new Set<string>([
  "SYNC_MIN_PROTOCOL_VERSION",
  "SYNC_MAX_PROTOCOL_VERSION",
  "SYNC_SCHEMA_VERSION",
  "SYNC_WIRE_PROTOCOL_VERSION",
  "LEGACY_WIRE_PROTOCOL_VERSION",
  "PROTOCOL_LITE_SYNC_PROTOCOL_VERSION",
]);

const BARE_PROTOCOL_VERSION_PROPS = new Set<string>([
  "protocolVersion",
  "namespaceProtocolVersion",
  "expectedProtocolVersion",
  "actualProtocolVersion",
  "activeNamespaceVersion",
  "minProtocolVersion",
  "maxProtocolVersion",
  "supportedMinProtocolVersion",
  "supportedMaxProtocolVersion",
]);

const TEST_SCHEMA_VERSION_EXACT_ALLOWANCE: Readonly<Record<string, number>> = {
  "packages/core/src/entity-registry.test.ts": 1,
};

const ENGINE_META_WRITE_FILES = [
  "packages/sync-engine/src/core/engine-bootstrap.ts",
  "packages/sync-engine/src/core/engine-pull-phase.ts",
  "packages/sync-engine/src/core/engine-push-phase.ts",
  "packages/sync-engine/src/core/engine-checksum-phase.ts",
] as const;

const PROTOCOL_EQUALITY_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
]);

const LOGICAL_VALUE_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
]);

function isExcludedScanPath(relPath: string): boolean {
  return (
    relPath.includes("/node_modules/") ||
    relPath.includes("/dist/") ||
    relPath.includes("/build/") ||
    relPath.endsWith(".d.ts")
  );
}

function containsLiteralThree(node: ts.Expression, includeArrays = false): boolean {
  if (
    ts.isAsExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  ) {
    return containsLiteralThree(node.expression, includeArrays);
  }
  if (ts.isNumericLiteral(node) && node.text === "3") {
    return true;
  }
  if (ts.isConditionalExpression(node)) {
    return (
      containsLiteralThree(node.whenTrue, includeArrays) ||
      containsLiteralThree(node.whenFalse, includeArrays)
    );
  }
  if (ts.isBinaryExpression(node) && LOGICAL_VALUE_OPERATORS.has(node.operatorToken.kind)) {
    return (
      containsLiteralThree(node.left, includeArrays) ||
      containsLiteralThree(node.right, includeArrays)
    );
  }
  if (includeArrays && ts.isArrayLiteralExpression(node)) {
    return node.elements.some((el) => !ts.isSpreadElement(el) && containsLiteralThree(el, true));
  }
  return false;
}

function getPropertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return null;
}

function isProtocolVersionExpr(node: ts.Expression): boolean {
  if (
    ts.isNonNullExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node)
  ) {
    return isProtocolVersionExpr(node.expression);
  }
  if (ts.isIdentifier(node)) {
    return BARE_PROTOCOL_VERSION_PROPS.has(node.text);
  }
  if (ts.isPropertyAccessExpression(node)) {
    return BARE_PROTOCOL_VERSION_PROPS.has(node.name.text);
  }
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) {
    return BARE_PROTOCOL_VERSION_PROPS.has(node.argumentExpression.text);
  }
  return false;
}

function isExpectCallOnProtocolVersion(node: ts.Expression): boolean {
  let target: ts.Expression = node;
  while (
    ts.isPropertyAccessExpression(target) &&
    (target.name.text === "not" ||
      target.name.text === "resolves" ||
      target.name.text === "rejects")
  ) {
    target = target.expression;
  }
  return (
    ts.isCallExpression(target) &&
    ts.isIdentifier(target.expression) &&
    target.expression.text === "expect" &&
    target.arguments.length >= 1 &&
    target.arguments[0] !== undefined &&
    isProtocolVersionExpr(target.arguments[0])
  );
}

function collectBareProtocolThreeViolations(sf: ts.SourceFile, relPath: string): string[] {
  const hits: string[] = [];
  const lineOf = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAssignment(node)) {
      const propName = getPropertyNameText(node.name);
      if (
        propName !== null &&
        BARE_PROTOCOL_VERSION_PROPS.has(propName) &&
        containsLiteralThree(node.initializer)
      ) {
        hits.push(`${relPath}:${lineOf(node)} (prop ${propName}: 3)`);
      }
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      BARE_PROTOCOL_VERSION_PROPS.has(node.name.text) &&
      node.initializer !== undefined &&
      containsLiteralThree(node.initializer, true)
    ) {
      hits.push(`${relPath}:${lineOf(node)} (var ${node.name.text} = 3)`);
    } else if (ts.isForOfStatement(node)) {
      const loopVar =
        ts.isVariableDeclarationList(node.initializer) &&
        node.initializer.declarations.length === 1 &&
        node.initializer.declarations[0] !== undefined &&
        ts.isIdentifier(node.initializer.declarations[0].name)
          ? node.initializer.declarations[0].name.text
          : ts.isIdentifier(node.initializer)
            ? node.initializer.text
            : null;
      if (
        loopVar !== null &&
        BARE_PROTOCOL_VERSION_PROPS.has(loopVar) &&
        containsLiteralThree(node.expression, true)
      ) {
        hits.push(`${relPath}:${lineOf(node)} (for-of ${loopVar} in [3])`);
      }
    } else if (
      ts.isBinaryExpression(node) &&
      PROTOCOL_EQUALITY_OPERATORS.has(node.operatorToken.kind) &&
      ((isProtocolVersionExpr(node.left) && containsLiteralThree(node.right)) ||
        (containsLiteralThree(node.left) && isProtocolVersionExpr(node.right)))
    ) {
      hits.push(`${relPath}:${lineOf(node)} (compare 3)`);
    } else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      (node.expression.name.text === "toBe" ||
        node.expression.name.text === "toEqual" ||
        node.expression.name.text === "toStrictEqual") &&
      node.arguments[0] !== undefined &&
      containsLiteralThree(node.arguments[0]) &&
      isExpectCallOnProtocolVersion(node.expression.expression)
    ) {
      hits.push(`${relPath}:${lineOf(node)} (expect 3)`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

function collectSchemaVersionUsageLines(sf: ts.SourceFile, relPath: string): string[] {
  const hits: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      node.text === "SYNC_SCHEMA_VERSION" &&
      !ts.isImportSpecifier(node.parent)
    ) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      hits.push(`${relPath}:${line}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

function collectEngineMetaProtocolViolations(sf: ts.SourceFile, relPath: string): string[] {
  const hits: string[] = [];
  const lineOf = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
  const checkMetaObj = (arg: ts.Expression | undefined, callLabel: string): void => {
    if (!arg || !ts.isObjectLiteralExpression(arg)) return;
    for (const prop of arg.properties) {
      if (ts.isPropertyAssignment(prop) && getPropertyNameText(prop.name) === "protocolVersion") {
        if (
          !ts.isIdentifier(prop.initializer) ||
          prop.initializer.text !== "LOCAL_SYNC_STORAGE_VERSION"
        ) {
          hits.push(`${relPath}:${lineOf(prop)} (${callLabel} writes ${prop.initializer.getText(sf)})`);
        }
      } else if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === "protocolVersion") {
        hits.push(`${relPath}:${lineOf(prop)} (${callLabel} shorthand protocolVersion)`);
      }
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      if (ts.isIdentifier(node.expression) && node.expression.text === "applyHydratedPullBatch") {
        checkMetaObj(node.arguments[2], "applyHydratedPullBatch");
      } else if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "putMeta"
      ) {
        checkMetaObj(node.arguments[0], "putMeta");
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

function collectReferencedIdentifiers(source: string, fileName: string): Set<string> {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      found.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function makeReadyMeta(overrides?: Partial<ReplicaSyncMeta>): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: "ep_vb",
    lastSeq: 10,
    scopeHash: "scope_vb",
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: 10,
    bootstrapCursor: null,
    lastChecksumAt: 999_999,
    lastPullAt: 1000,
    lastPushAt: 1000,
    serverInstanceId: "srv_vb",
    protocolVersion: LOCAL_SYNC_STORAGE_VERSION,
    workspaceSchemaVersion: 3,
    ...overrides,
  };
}

function makeSeedDoc(): StoredSyncEntity<Record<string, unknown>> {
  return {
    key: `document:${DOC_ID}`,
    entityType: "document",
    entityId: DOC_ID,
    spaceId: SPC_ID,
    scopeRootType: "document",
    scopeRootId: DOC_ID,
    syncSeq: 10,
    version: 1,
    updatedAt: "2026-12-20T00:00:00.000Z",
    data: {
      id: DOC_ID,
      spaceId: SPC_ID,
      title: "Preserved Doc",
      kind: "article",
      contentMarkdown: "Keep me intact",
    },
  };
}

function makeOutboxMutation(): OutboxMutationRecord {
  return {
    mutationId: "mut_vb_1",
    clientId: "cli_vb",
    clientSeq: 1,
    partitionKey: `doc:${DOC_ID}`,
    groupId: null,
    dependsOn: [],
    op: {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_ID,
      expectedVersion: 1,
      patch: { title: "Pending edit" },
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

async function seedPendingBlob(outbox: MemoryOutboxStore): Promise<void> {
  const bytes = new TextEncoder().encode("offline-attachment");
  await outbox.putPendingBlob({
    attachmentId: ATT_ID,
    documentId: DOC_ID,
    filename: "note.txt",
    mimeType: "text/plain",
    byteSize: bytes.byteLength,
    sha256: sha256Hex(bytes),
    bytes,
    status: "pending_upload",
    createdAt: "2026-12-20T00:00:00.000Z",
    orphanedAt: null,
  });
}

function makePullResponse(overrides?: Partial<SyncPullResponse>): SyncPullResponse {
  const base = {
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 3,
    serverInstanceId: "srv_vb",
    syncEpoch: "ep_vb",
    serverCurrentSeq: 10,
    bootstrapStartSeq: null,
    scopeHash: "scope_vb",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 10,
  };
  if (overrides?.rebootstrapRequired) {
    return {
      ...base,
      ...overrides,
      rebootstrapRequired: true,
      rebootstrapReason: overrides.rebootstrapReason ?? "epoch_mismatch",
    };
  }
  return {
    ...base,
    ...overrides,
    rebootstrapRequired: false,
    rebootstrapReason: null,
  };
}

function makePushResponse(
  req: SyncPushRequest,
  overrides?: Partial<SyncPushResponse>,
): SyncPushResponse {
  return {
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 3,
    syncEpoch: "ep_vb",
    serverCurrentSeq: 10,
    results: req.mutations.map((m) => ({
      mutationId: m.mutationId,
      status: "applied" as const,
      canonicalEntityId: DOC_ID,
      newVersion: 2,
      syncSeq: 11,
    })),
    ...overrides,
  };
}

function makeTransport(partial: {
  readonly push: SyncTransport["push"];
  readonly pull: SyncTransport["pull"];
  readonly checksums?: SyncTransport["checksums"];
}): SyncTransport {
  const unused = () => Promise.reject(new Error("unused in test"));
  return {
    push: partial.push,
    pull: partial.pull,
    checksums: partial.checksums ?? unused,
    uploadBlobChunk: unused,
    getOversizeEntity: unused,
    uploadAttachment: unused,
  };
}

describe("Red #8: Local vs Wire version isolation and parameterized namespace hashing", () => {
  test("Bucket 1 local production files have zero references to wire protocol constants", async () => {
    const violations: string[] = [];
    for (const relPath of BUCKET_1_LOCAL_FILES) {
      const content = await Bun.file(resolve(REPO_ROOT, relPath)).text();
      const identifiers = collectReferencedIdentifiers(content, relPath);
      for (const ident of WIRE_PROTOCOL_IDENTIFIERS) {
        if (identifiers.has(ident)) {
          violations.push(`${relPath}: references ${ident}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  test("namespace helpers preserve exact 32-hex / 24-hex formulas and default to v4", () => {
    expect(LOCAL_SYNC_STORAGE_VERSION).toBe(4);
    expect(LEGACY_LOCAL_SYNC_STORAGE_VERSION).toBe(3);

    const expected32V3 = sha256Hex(`https://notes.example.com|${WS_ID}|usr_1|v3`).slice(0, 32);
    const expected32V4 = sha256Hex(`https://notes.example.com|${WS_ID}|usr_1|v4`).slice(0, 32);
    const expected24V3 = sha256Hex(`3|srv_1|${WS_ID}|usr_1`).slice(0, 24);
    const expected24V4 = sha256Hex(`4|srv_1|${WS_ID}|usr_1`).slice(0, 24);

    expect(computeSyncNamespaceId("https://Notes.Example.com/", WS_ID, "usr_1")).toBe(expected32V4);
    expect(computeSyncNamespaceId("https://Notes.Example.com/", WS_ID, "usr_1", 3)).toBe(
      expected32V3,
    );
    expect(computeSyncNamespaceId("https://Notes.Example.com/", WS_ID, "usr_1", 4)).toBe(
      expected32V4,
    );
    expect(expected32V3).not.toBe(expected32V4);

    expect(computeWorkerSafeSyncNamespaceId("https://Notes.Example.com/", WS_ID, "usr_1")).toBe(
      expected32V4,
    );
    expect(computeWorkerSafeSyncNamespaceId("https://Notes.Example.com/", WS_ID, "usr_1", 3)).toBe(
      expected32V3,
    );

    expect(
      resolveSyncNamespace({
        serverOrigin: "https://Notes.Example.com/",
        serverInstanceId: null,
        workspaceId: WS_ID,
        principalId: "usr_1",
      }),
    ).toBe(expected32V4);
    expect(
      resolveSyncNamespace({
        serverOrigin: "https://Notes.Example.com/",
        serverInstanceId: null,
        workspaceId: WS_ID,
        principalId: "usr_1",
        storageVersion: 3,
      }),
    ).toBe(expected32V3);
    expect(
      resolveSyncNamespace({
        serverOrigin: "https://Notes.Example.com/",
        serverInstanceId: null,
        workspaceId: WS_ID,
        principalId: "usr_1",
        storageVersion: 4,
      }),
    ).toBe(expected32V4);

    expect(
      computeSyncNamespace({
        serverOrigin: "https://notes.example.com",
        serverInstanceId: "srv_1",
        workspaceId: WS_ID,
        principalId: "usr_1",
      }),
    ).toBe(expected24V4);
    expect(
      computeSyncNamespace({
        serverOrigin: "https://notes.example.com",
        serverInstanceId: "srv_1",
        workspaceId: WS_ID,
        principalId: "usr_1",
        storageVersion: 3,
      }),
    ).toBe(expected24V3);
    expect(
      computeSyncNamespace({
        serverOrigin: "https://notes.example.com",
        serverInstanceId: "srv_1",
        workspaceId: WS_ID,
        principalId: "usr_1",
        storageVersion: 4,
      }),
    ).toBe(expected24V4);
    expect(expected24V3).not.toBe(expected24V4);
  });
});

describe("Red #9: D5 fail-closed bidirectional protocol checks, workspace_schema_regression, and escape bundle drafts", () => {
  for (const badVersion of [SYNC_MIN_PROTOCOL_VERSION - 1, 99] as const) {
    test(`push blocks D5 fail-closed without wiping replica/outbox/blob on protocolVersion=${badVersion}`, async () => {
      const replica = new MemoryReplicaStore(`ns_vb_push_${badVersion}`);
      const outbox = new MemoryOutboxStore(`ns_vb_push_${badVersion}`);
      await replica.applyEntriesMonotonic([makeSeedDoc()], [], makeReadyMeta());
      await outbox.enqueue(makeOutboxMutation());
      await seedPendingBlob(outbox);
      let selfHealCalls = 0;
      const origReset = replica.selfHealReset.bind(replica);
      replica.selfHealReset = () => {
        selfHealCalls += 1;
        return origReset();
      };
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport({
          push: (req) => Promise.resolve(makePushResponse(req, { protocolVersion: badVersion })),
          pull: () => Promise.resolve(makePullResponse()),
        }),
        fallbackPullIntervalMs: 0,
      });
      await engine.start();
      await engine.syncNow();
      expect(selfHealCalls).toBe(0);
      expect(engine.getState().protocolMismatchBlocked).toBe(true);
      expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
      expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion).toBe(
        badVersion,
      );
      expect(await replica.getEntity("document", DOC_ID)).not.toBeNull();
      expect((await outbox.listMutations()).map((m) => [m.status, m.retryCount])).toEqual([
        ["pending", 0],
      ]);
      expect(await outbox.getPendingBlob(ATT_ID)).not.toBeNull();
      await engine.stop();
    });

    test(`pull blocks D5 fail-closed without wiping replica/outbox/blob on protocolVersion=${badVersion}`, async () => {
      const replica = new MemoryReplicaStore(`ns_vb_pull_${badVersion}`);
      const outbox = new MemoryOutboxStore(`ns_vb_pull_${badVersion}`);
      await replica.applyEntriesMonotonic([makeSeedDoc()], [], makeReadyMeta());
      await seedPendingBlob(outbox);
      let selfHealCalls = 0;
      const origReset = replica.selfHealReset.bind(replica);
      replica.selfHealReset = () => {
        selfHealCalls += 1;
        return origReset();
      };
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport({
          push: (req) => Promise.resolve(makePushResponse(req)),
          pull: () => Promise.resolve(makePullResponse({ protocolVersion: badVersion })),
        }),
        fallbackPullIntervalMs: 0,
      });
      await engine.start();
      await engine.syncNow();
      expect(selfHealCalls).toBe(0);
      expect(engine.getState().protocolMismatchBlocked).toBe(true);
      expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
      expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion).toBe(
        badVersion,
      );
      expect(await replica.getEntity("document", DOC_ID)).not.toBeNull();
      expect(await outbox.getPendingBlob(ATT_ID)).not.toBeNull();
      await engine.stop();
    });

    test(`checksum repair pull blocks D5 fail-closed without wiping replica on protocolVersion=${badVersion}`, async () => {
      const replica = new MemoryReplicaStore(`ns_vb_chk_${badVersion}`);
      const outbox = new MemoryOutboxStore(`ns_vb_chk_${badVersion}`);
      await replica.applyEntriesMonotonic(
        [makeSeedDoc()],
        [],
        makeReadyMeta({ lastChecksumAt: null }),
      );
      await seedPendingBlob(outbox);
      let selfHealCalls = 0;
      const origReset = replica.selfHealReset.bind(replica);
      replica.selfHealReset = () => {
        selfHealCalls += 1;
        return origReset();
      };
      const { bucket } = computeSyncEntityChecksum(DOC_ID, 10);
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport({
          push: (req) => Promise.resolve(makePushResponse(req)),
          pull: (req) => {
            if (req.bucketFilter) {
              return Promise.resolve(makePullResponse({ protocolVersion: badVersion }));
            }
            return Promise.resolve(makePullResponse());
          },
          checksums: () =>
            Promise.resolve({
              syncEpoch: "ep_vb",
              serverCurrentSeq: 10,
              stale: false,
              buckets: [
                { entityType: "document", bucket, count: 9, hashHiSum: 1, hashLoSum: 2 },
              ],
            } satisfies SyncChecksumsResponse),
        }),
        fallbackPullIntervalMs: 0,
        checksumCooldownMs: 0,
      });
      await engine.start();
      await engine.syncNow();
      expect(selfHealCalls).toBe(0);
      expect(engine.getState().protocolMismatchBlocked).toBe(true);
      expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
      expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion).toBe(
        badVersion,
      );
      expect(await replica.getEntity("document", DOC_ID)).not.toBeNull();
      expect(await outbox.getPendingBlob(ATT_ID)).not.toBeNull();
      await engine.stop();
    });

    for (const stage of ["hot", "full"] as const) {
      test(`bootstrap (${stage}) blocks D5 fail-closed on protocolVersion=${badVersion}`, async () => {
        const replica = new MemoryReplicaStore(`ns_vb_boot_${stage}_${badVersion}`);
        const outbox = new MemoryOutboxStore(`ns_vb_boot_${stage}_${badVersion}`);
        await outbox.enqueue(makeOutboxMutation());
        await seedPendingBlob(outbox);
        let selfHealCalls = 0;
        const origReset = replica.selfHealReset.bind(replica);
        replica.selfHealReset = () => {
          selfHealCalls += 1;
          return origReset();
        };
        const targetMode = stage === "hot" ? "bootstrap_hot" : "bootstrap_full";
        const engine = new SyncEngine({
          namespace: replica.namespace,
          replicaStore: replica,
          outboxStore: outbox,
          transport: makeTransport({
            push: () => Promise.reject(new Error("must not push when blocked")),
            pull: (req) =>
              Promise.resolve(
                makePullResponse({
                  protocolVersion: req.mode === targetMode ? badVersion : SYNC_MAX_PROTOCOL_VERSION,
                }),
              ),
          }),
          fallbackPullIntervalMs: 0,
        });
        await engine.start();
        await engine.syncNow();
        expect(selfHealCalls).toBe(0);
        expect(engine.getState().protocolMismatchBlocked).toBe(true);
        expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
        expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion).toBe(
          badVersion,
        );
        expect((await outbox.listMutations()).map((m) => [m.status, m.retryCount])).toEqual([
          ["pending", 0],
        ]);
        expect(await outbox.getPendingBlob(ATT_ID)).not.toBeNull();
        await engine.stop();
      });
    }
  }

  test("all 4 phases separate workspace_schema_regression from protocol_version_mismatch", async () => {
    for (const phase of [
      "bootstrap_hot",
      "bootstrap_full",
      "pull",
      "pull_cvr",
      "push",
      "checksum",
    ] as const) {
      const replica = new MemoryReplicaStore(`ns_vb_schema_${phase}`);
      const outbox = new MemoryOutboxStore(`ns_vb_schema_${phase}`);
      if (phase === "bootstrap_hot" || phase === "bootstrap_full") {
        await replica.putMeta(
          makeReadyMeta({
            bootstrapComplete: false,
            bootstrapPhase: phase === "bootstrap_hot" ? "hot" : "full",
            workspaceSchemaVersion: 3,
          }),
        );
      } else {
        await replica.applyEntriesMonotonic(
          [makeSeedDoc()],
          [],
          makeReadyMeta({
            workspaceSchemaVersion: 3,
            lastChecksumAt: phase === "checksum" ? null : 999_999,
          }),
        );
      }
      if (phase === "push") {
        await outbox.enqueue(makeOutboxMutation());
      }
      let selfHealCalls = 0;
      const origReset = replica.selfHealReset.bind(replica);
      replica.selfHealReset = () => {
        selfHealCalls += 1;
        return origReset();
      };
      const { bucket } = computeSyncEntityChecksum(DOC_ID, 10);
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport({
          push: (req) =>
            Promise.resolve(
              makePushResponse(req, {
                workspaceSchemaVersion: phase === "push" ? 2 : 3,
              }),
            ),
          pull: (req) => {
            if (phase === "pull_cvr" && req.mode === "delta") {
              return Promise.resolve(makePullResponse({ scopeHash: "scope_changed" }));
            }
            const shouldRegress =
              (phase === "bootstrap_hot" && req.mode === "bootstrap_hot") ||
              (phase === "bootstrap_full" && req.mode === "bootstrap_full") ||
              (phase === "pull" && req.mode === "delta") ||
              (phase === "pull_cvr" && req.mode === "cvr_reconcile") ||
              (phase === "checksum" && req.bucketFilter !== undefined);
            return Promise.resolve(
              makePullResponse({
                workspaceSchemaVersion: shouldRegress ? 2 : 3,
              }),
            );
          },
          checksums: () =>
            Promise.resolve({
              syncEpoch: "ep_vb",
              serverCurrentSeq: 10,
              stale: false,
              buckets: [
                { entityType: "document", bucket, count: 9, hashHiSum: 1, hashLoSum: 2 },
              ],
            } satisfies SyncChecksumsResponse),
        }),
        fallbackPullIntervalMs: 0,
        checksumCooldownMs: 0,
      });
      await engine.start();
      await engine.syncNow();
      expect(selfHealCalls, phase).toBe(0);
      const state = engine.getState();
      expect(state.protocolMismatchBlocked, phase).toBe(true);
      expect(state.blockedReason, phase).toBe("workspace_schema_regression");
      expect(state.protocolMismatch?.expectedProtocolVersion, phase).toBeNull();
      expect(state.protocolMismatch?.expectedWorkspaceSchemaVersion, phase).toBe(3);
      expect(state.protocolMismatch?.actualWorkspaceSchemaVersion, phase).toBe(2);
      expect((await replica.getMeta())?.workspaceSchemaVersion, phase).toBe(3);
      if (phase === "push") {
        expect((await outbox.listMutations()).map((m) => [m.status, m.retryCount])).toEqual([
          ["pending", 0],
        ]);
      }
      await engine.stop();
    }
  });

  test("exportEscapeBundle includes un-flushed in-memory pendingLocalDrafts while blocked without clearing or writing DB", async () => {
    const replica = new MemoryReplicaStore("ns_vb_escape_draft");
    const outbox = new MemoryOutboxStore("ns_vb_escape_draft");
    await replica.applyEntriesMonotonic([makeSeedDoc()], [], makeReadyMeta());
    let engineRef: SyncEngine | null = null;
    const engine = new SyncEngine({
      namespace: replica.namespace,
      replicaStore: replica,
      outboxStore: outbox,
      localDebounceMs: 60_000,
      fallbackPullIntervalMs: 0,
      transport: makeTransport({
        push: (req) => Promise.resolve(makePushResponse(req)),
        pull: () => {
          // User types in the editor while the pull request is in flight, right before
          // the server responds with an incompatible protocol version and blocks D5.
          engineRef?.enqueueDraftContent({
            documentId: DOC_ID,
            baseVersion: 1,
            baseContentSha256: "b".repeat(64),
            contentMarkdown: "Unsaved memory draft preserved on D5 block",
          });
          return Promise.resolve(makePullResponse({ protocolVersion: 2 }));
        },
      }),
    });
    engineRef = engine;
    await engine.start();
    await engine.syncNow();
    expect(engine.getState().protocolMismatchBlocked).toBe(true);
    expect(await outbox.listMutations()).toHaveLength(0);

    const bundle1 = await engine.exportEscapeBundle();
    const bundle2 = await engine.exportEscapeBundle();
    expect(await outbox.listMutations()).toHaveLength(0);

    const found1 = bundle1.mutations.find(
      (m) => m.op.op === "prose.patch" && m.op.documentId === DOC_ID,
    );
    const found2 = bundle2.mutations.find(
      (m) => m.op.op === "prose.patch" && m.op.documentId === DOC_ID,
    );
    expect(found1?.op.op).toBe("prose.patch");
    if (found1?.op.op === "prose.patch") {
      expect(found1.op.contentMarkdown).toBe("Unsaved memory draft preserved on D5 block");
    }
    expect(found2?.op.op).toBe("prose.patch");
    await engine.stop();
  });

  test("checksum D5 block stops cycle before orphan blob GC and preserves state.lastError", async () => {
    const replica = new MemoryReplicaStore("ns_vb_checksum_d5_gc");
    const outbox = new MemoryOutboxStore("ns_vb_checksum_d5_gc");
    await replica.applyEntriesMonotonic(
      [makeSeedDoc()],
      [],
      makeReadyMeta({ lastChecksumAt: null, workspaceSchemaVersion: 3 }),
    );
    await seedPendingBlob(outbox);

    const { bucket } = computeSyncEntityChecksum(DOC_ID, 10);
    const engine = new SyncEngine({
      namespace: replica.namespace,
      replicaStore: replica,
      outboxStore: outbox,
      transport: makeTransport({
        push: (req) => Promise.resolve(makePushResponse(req)),
        pull: (req) =>
          Promise.resolve(
            makePullResponse({
              protocolVersion: req.bucketFilter !== undefined ? 2 : SYNC_MAX_PROTOCOL_VERSION,
              workspaceSchemaVersion: 3,
            }),
          ),
        checksums: () =>
          Promise.resolve({
            syncEpoch: "ep_vb",
            serverCurrentSeq: 10,
            stale: false,
            buckets: [{ entityType: "document", bucket, count: 9, hashHiSum: 1, hashLoSum: 2 }],
          } satisfies SyncChecksumsResponse),
      }),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 0,
    });

    const gcSpy = spyOn(AttachmentSyncManager.prototype, "runOrphanBlobGc");
    try {
      await engine.start();
      await engine.syncNow();
      const state = engine.getState();
      expect(state.protocolMismatchBlocked).toBe(true);
      expect(state.blockedReason).toBe("protocol_version_mismatch");
      expect(gcSpy).not.toHaveBeenCalled();
      expect(state.lastError).toBeTruthy();
      expect(await outbox.getPendingBlob(ATT_ID)).not.toBeNull();
    } finally {
      gcSpy.mockRestore();
      await engine.stop();
    }
  });

  test("verifyAndRepairReplica aborts with PROTOCOL_MISMATCH_BLOCKED on push, pull, checksum, and stale-retry D5 blocks", async () => {
    for (const scenario of ["push", "pull", "checksum_pull", "stale_retry_pull"] as const) {
      const replica = new MemoryReplicaStore(`ns_vb_verify_${scenario}`);
      const outbox = new MemoryOutboxStore(`ns_vb_verify_${scenario}`);
      await replica.applyEntriesMonotonic(
        [makeSeedDoc()],
        [],
        makeReadyMeta({ lastChecksumAt: null, workspaceSchemaVersion: 3 }),
      );
      if (scenario === "push" || scenario === "pull") {
        await outbox.enqueue(makeOutboxMutation());
        await seedPendingBlob(outbox);
      }
      const { bucket } = computeSyncEntityChecksum(DOC_ID, 10);
      let checksumCalls = 0;
      const uploadSpy = spyOn(AttachmentSyncManager.prototype, "flushPendingBlobs");
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        fallbackPullIntervalMs: 0,
        checksumCooldownMs: 0,
        transport: makeTransport({
          push: (req) =>
            Promise.resolve(
              makePushResponse(req, {
                protocolVersion: scenario === "push" ? 2 : SYNC_MAX_PROTOCOL_VERSION,
                workspaceSchemaVersion: 3,
              }),
            ),
          pull: (req) => {
            const block =
              (scenario === "pull" && req.mode === "delta" && req.bucketFilter === undefined) ||
              (scenario === "checksum_pull" && req.bucketFilter !== undefined) ||
              (scenario === "stale_retry_pull" &&
                req.mode === "delta" &&
                req.bucketFilter === undefined);
            return Promise.resolve(
              makePullResponse({
                protocolVersion: block ? 2 : SYNC_MAX_PROTOCOL_VERSION,
                workspaceSchemaVersion: 3,
              }),
            );
          },
          checksums: () => {
            checksumCalls += 1;
            return Promise.resolve({
              syncEpoch: "ep_vb",
              serverCurrentSeq: 10,
              stale: scenario === "stale_retry_pull",
              buckets: [{ entityType: "document", bucket, count: 9, hashHiSum: 1, hashLoSum: 2 }],
            } satisfies SyncChecksumsResponse);
          },
        }),
      });
      await engine.start();
      try {
        let caught: unknown = null;
        try {
          await engine.verifyAndRepairReplica();
        } catch (err) {
          caught = err;
        }
        expect(caught, scenario).toBeInstanceOf(Error);
        expect((caught as { readonly code?: string }).code, scenario).toBe(
          "PROTOCOL_MISMATCH_BLOCKED",
        );
        expect(engine.getState().protocolMismatchBlocked, scenario).toBe(true);
        if (scenario === "push") {
          expect(uploadSpy, scenario).not.toHaveBeenCalled();
          expect(checksumCalls, scenario).toBe(0);
        } else if (scenario === "pull") {
          expect(checksumCalls, scenario).toBe(0);
        } else if (scenario === "stale_retry_pull") {
          expect(checksumCalls, scenario).toBe(1);
        }
      } finally {
        uploadSpy.mockRestore();
        await engine.stop();
      }
    }
  });
});

describe("Red #10: Zero bare protocolVersion=3, schema misuse, and engine meta wire-overwrite guards", () => {
  test("zero bare protocol version literal 3 across packages/, apps/, and e2e/", async () => {
    const glob = new Glob("{packages,apps,e2e}/**/*.{ts,tsx}");
    const violations: string[] = [];
    for await (const rawPath of glob.scan({ cwd: REPO_ROOT })) {
      const relPath = rawPath.replaceAll("\\", "/");
      if (isExcludedScanPath(relPath)) {
        continue;
      }
      const source = await Bun.file(resolve(REPO_ROOT, relPath)).text();
      if (!source.includes("3")) {
        continue;
      }
      const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
      const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, scriptKind);
      violations.push(...collectBareProtocolThreeViolations(sf, relPath));
    }
    expect(violations).toEqual([]);
  });

  test("zero test or release-probe misuse of SYNC_SCHEMA_VERSION", async () => {
    const glob = new Glob("{packages,apps,e2e}/**/*.{ts,tsx}");
    const violations: string[] = [];
    for await (const rawPath of glob.scan({ cwd: REPO_ROOT })) {
      const relPath = rawPath.replaceAll("\\", "/");
      const isTestOrProbe =
        /\.(test|spec)\.(ts|tsx)$/.test(relPath) ||
        relPath.startsWith("apps/server/src/release-probes/");
      if (!isTestOrProbe || isExcludedScanPath(relPath)) {
        continue;
      }
      const source = await Bun.file(resolve(REPO_ROOT, relPath)).text();
      if (!source.includes("SYNC_SCHEMA_VERSION")) {
        continue;
      }
      const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
      const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, scriptKind);
      const usageLines = collectSchemaVersionUsageLines(sf, relPath);
      const allowed = TEST_SCHEMA_VERSION_EXACT_ALLOWANCE[relPath] ?? 0;
      if (usageLines.length > allowed) {
        violations.push(...usageLines);
      }
    }
    expect(violations).toEqual([]);
  });

  test("engine bootstrap/pull/push/checksum phases persist LOCAL_SYNC_STORAGE_VERSION into replica meta", async () => {
    const violations: string[] = [];
    for (const relPath of ENGINE_META_WRITE_FILES) {
      const source = await Bun.file(resolve(REPO_ROOT, relPath)).text();
      const sf = ts.createSourceFile(relPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      violations.push(...collectEngineMetaProtocolViolations(sf, relPath));
    }
    expect(violations).toEqual([]);
  });

  test("frozen legacy constants and live wire alias preserve exact boundary semantics", () => {
    expect(LEGACY_WIRE_PROTOCOL_VERSION).toBe(3);
    expect(LEGACY_LOCAL_SYNC_STORAGE_VERSION).toBe(3);
    expect(SYNC_WIRE_PROTOCOL_VERSION).toBe(4);
    expect(LOCAL_SYNC_STORAGE_VERSION).toBe(4);
    expect(SYNC_WIRE_PROTOCOL_VERSION).toBe(SYNC_MAX_PROTOCOL_VERSION);
  });

  test("wire=4 with LOCAL_SYNC_STORAGE_VERSION=4 persists v4 local meta, mobile contract, and v4 hashes while keeping v3 explicit", async () => {
    const mobileStoreSource = await Bun.file(
      resolve(REPO_ROOT, "apps/mobile/src/storage/sync-sqlite-store.ts"),
    ).text();
    expect(mobileStoreSource).toContain("MOBILE_SYNC_CONTRACT_VALUE = `${LOCAL_SYNC_STORAGE_VERSION}:${ENTITY_TYPE_MANIFEST_HASH}`");
    expect(mobileStoreSource).not.toContain("SYNC_SCHEMA_VERSION");

    const v4Ns32 = computeSyncNamespaceId("https://notes.example.com", WS_ID, "usr_1");
    const v4Ns24 = computeSyncNamespace({
      serverOrigin: "https://notes.example.com",
      serverInstanceId: "srv_1",
      workspaceId: WS_ID,
      principalId: "usr_1",
    });
    const v3Ns32 = computeSyncNamespaceId(
      "https://notes.example.com",
      WS_ID,
      "usr_1",
      LEGACY_LOCAL_SYNC_STORAGE_VERSION,
    );
    const v3Ns24 = computeSyncNamespace({
      serverOrigin: "https://notes.example.com",
      serverInstanceId: "srv_1",
      workspaceId: WS_ID,
      principalId: "usr_1",
      storageVersion: LEGACY_LOCAL_SYNC_STORAGE_VERSION,
    });
    expect(v4Ns32).toBe(sha256Hex(`https://notes.example.com|${WS_ID}|usr_1|v4`).slice(0, 32));
    expect(v4Ns24).toBe(sha256Hex(`4|srv_1|${WS_ID}|usr_1`).slice(0, 24));
    expect(v3Ns32).toBe(sha256Hex(`https://notes.example.com|${WS_ID}|usr_1|v3`).slice(0, 32));
    expect(v3Ns24).toBe(sha256Hex(`3|srv_1|${WS_ID}|usr_1`).slice(0, 24));

    const replica = new MemoryReplicaStore(`ns_vb_v4_local_v4`);
    const outbox = new MemoryOutboxStore(`ns_vb_v4_local_v4`);
    await replica.applyEntriesMonotonic([makeSeedDoc()], [], makeReadyMeta());
    await outbox.enqueue(makeOutboxMutation());
    const engine = new SyncEngine({
      namespace: replica.namespace,
      replicaStore: replica,
      outboxStore: outbox,
      transport: makeTransport({
        push: (req) => {
          expect(req.protocolVersion).toBe(4);
          return Promise.resolve(makePushResponse(req, { protocolVersion: 4 }));
        },
        pull: (req) => {
          expect(req.minProtocolVersion).toBe(4);
          expect(req.maxProtocolVersion).toBe(4);
          return Promise.resolve(makePullResponse({ protocolVersion: 4 }));
        },
      }),
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    expect(engine.getState().protocolMismatchBlocked).toBe(false);
    await engine.syncNow();
    expect(engine.getState().protocolMismatchBlocked).toBe(false);
    expect((await replica.getMeta())?.protocolVersion).toBe(LOCAL_SYNC_STORAGE_VERSION);
    expect((await replica.getMeta())?.protocolVersion).toBe(4);
    await engine.stop();
  });

  test("push checks protocolVersion mismatch before workspaceSchemaVersion regression", async () => {
    for (const badVersion of [LEGACY_WIRE_PROTOCOL_VERSION, SYNC_MAX_PROTOCOL_VERSION + 1] as const) {
      const replica = new MemoryReplicaStore(`ns_vb_push_ver_first_${badVersion}`);
      const outbox = new MemoryOutboxStore(`ns_vb_push_ver_first_${badVersion}`);
      await replica.applyEntriesMonotonic(
        [makeSeedDoc()],
        [],
        makeReadyMeta({ workspaceSchemaVersion: 3 }),
      );
      await outbox.enqueue(makeOutboxMutation());
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport({
          push: (req) =>
            Promise.resolve(
              makePushResponse(req, {
                protocolVersion: badVersion,
                workspaceSchemaVersion: 1,
              }),
            ),
          pull: () => Promise.resolve(makePullResponse({ workspaceSchemaVersion: 3 })),
        }),
        fallbackPullIntervalMs: 0,
      });
      await engine.start();
      await engine.syncNow();
      expect(engine.getState().protocolMismatchBlocked).toBe(true);
      expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
      expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion).toBe(
        badVersion,
      );
      expect((await outbox.listMutations()).map((m) => [m.status, m.retryCount])).toEqual([
        ["pending", 0],
      ]);
      await engine.stop();
    }
  });

  test("push blocks D5 fail-closed on malformed future protocolVersion response missing results without throwing TypeError", async () => {
    const replica = new MemoryReplicaStore("ns_vb_push_malformed_future");
    const outbox = new MemoryOutboxStore("ns_vb_push_malformed_future");
    await replica.applyEntriesMonotonic([makeSeedDoc()], [], makeReadyMeta());
    await outbox.enqueue(makeOutboxMutation());
    const engine = new SyncEngine({
      namespace: replica.namespace,
      replicaStore: replica,
      outboxStore: outbox,
      transport: makeTransport({
        push: (req) => {
          const malformed = {
            ...makePushResponse(req, { protocolVersion: SYNC_MAX_PROTOCOL_VERSION + 1 }),
          };
          Reflect.deleteProperty(malformed, "results");
          return Promise.resolve(malformed);
        },
        pull: () => Promise.resolve(makePullResponse()),
      }),
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    await engine.syncNow();
    expect(engine.getState().protocolMismatchBlocked).toBe(true);
    expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
    expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion).toBe(
      SYNC_MAX_PROTOCOL_VERSION + 1,
    );
    expect((await outbox.listMutations()).map((m) => [m.status, m.retryCount])).toEqual([
      ["pending", 0],
    ]);
    await engine.stop();
  });

  test("push reverts in-flight batch and blocks D5 fail-closed when current protocolVersion response omits results array", async () => {
    const replica = new MemoryReplicaStore("ns_vb_push_missing_results");
    const outbox = new MemoryOutboxStore("ns_vb_push_missing_results");
    await replica.applyEntriesMonotonic([makeSeedDoc()], [], makeReadyMeta());
    await outbox.enqueue(makeOutboxMutation());
    const engine = new SyncEngine({
      namespace: replica.namespace,
      replicaStore: replica,
      outboxStore: outbox,
      transport: makeTransport({
        push: (req) => {
          const malformed = { ...makePushResponse(req) };
          Reflect.deleteProperty(malformed, "results");
          return Promise.resolve(malformed);
        },
        pull: () => Promise.resolve(makePullResponse()),
      }),
      fallbackPullIntervalMs: 0,
    });
    await engine.start();
    await engine.syncNow();
    expect(engine.getState().protocolMismatchBlocked).toBe(true);
    expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
    expect((await outbox.listMutations()).map((m) => [m.status, m.retryCount])).toEqual([
      ["pending", 0],
    ]);
    await engine.stop();
  });

  test("push blocks D5 fail-closed when direct transport returns non-integer or missing protocolVersion", async () => {
    const invalidVersions: readonly unknown[] = [Number.NaN, undefined, String(SYNC_MAX_PROTOCOL_VERSION), 3.5];
    for (const [idx, invalidVersion] of invalidVersions.entries()) {
      const replica = new MemoryReplicaStore(`ns_vb_push_bad_ver_${idx}`);
      const outbox = new MemoryOutboxStore(`ns_vb_push_bad_ver_${idx}`);
      await replica.applyEntriesMonotonic([makeSeedDoc()], [], makeReadyMeta());
      await outbox.enqueue(makeOutboxMutation());
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport({
          push: (req) =>
            Promise.resolve({
              ...makePushResponse(req),
              protocolVersion: invalidVersion as number,
            }),
          pull: () => Promise.resolve(makePullResponse()),
        }),
        fallbackPullIntervalMs: 0,
      });
      await engine.start();
      await engine.syncNow();
      expect(engine.getState().protocolMismatchBlocked).toBe(true);
      expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
      expect((await outbox.listMutations()).map((m) => [m.status, m.retryCount])).toEqual([
        ["pending", 0],
      ]);
      await engine.stop();
    }
  });
});
