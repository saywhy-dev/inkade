import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asAuditLogId,
  asDocumentId,
  asUserId,
  asWakeEventId,
  createClientDeterministicId,
  ERROR_METADATA,
  ID_PREFIXES,
  INKADE_ERROR_CATEGORIES,
  INKADE_ERROR_CODES,
  resolveScopeForWorkspaceRole,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MUTATION_STATUSES,
  type AuditLogRecord,
  type InkadeErrorCategory,
  type InkadeErrorCode,
  type ThreadBindingId,
  type WakeEnvelope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS, DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { createInkadeApp } from "../app.ts";
import { mcpFailure } from "../mcp/errors.ts";
import {
  projectAuditLogForMcp,
  projectWakeEventForMcp,
} from "../mcp/projections-docs.ts";
import { mapMutationErrorToRejectedResult } from "../services/sync/sync-push-aliases.ts";
import type { Principal } from "../types.ts";
import { observe } from "./helpers.ts";

const EXPECTED_ERROR_CODES: readonly InkadeErrorCode[] = INKADE_ERROR_CODES.values;

function makeOwner(): Principal {
  const userId = asUserId("usr_local_owner");
  return {
    kind: "user",
    userId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceRole: "owner",
    scope: resolveScopeForWorkspaceRole("owner"),
    actorType: "human",
    actorId: userId,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  if (raw.length === 0) return null;
  const parsed: unknown = JSON.parse(raw);
  return isRecord(parsed) ? parsed : null;
}

function readErrorCode(payload: Record<string, unknown> | null): string | undefined {
  if (!payload) return undefined;
  const err = payload.error;
  if (!isRecord(err)) return undefined;
  return typeof err.code === "string" ? err.code : undefined;
}

function containsAnyMarker(text: string, markers: readonly string[]): boolean {
  return markers.some((marker) => text.includes(marker));
}

async function withIsolatedApp<T>(
  dir: string,
  run: (instance: ReturnType<typeof createInkadeApp>) => Promise<T>,
): Promise<T> {
  const dataDir = join(dir, `diagnostics-localization-${randomUUID().slice(0, 8)}`);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const instance = createInkadeApp({
    dbPath: join(dataDir, "probe.sqlite"),
    dataDir,
    localAutoAuth: true,
    seedMode: "structure_only",
    authSecret: randomUUID(),
    basePath: "",
  });
  try {
    await instance.ready;
    return await run(instance);
  } finally {
    await instance.shutdown();
  }
}

async function verifyRestUnknownErrorRedacted(
  instance: ReturnType<typeof createInkadeApp>,
  docId: string,
  canaryMessage: string,
  markers: readonly string[],
): Promise<boolean> {
  const originalGet = instance.kernel.proseTree.getDocumentById.bind(instance.kernel.proseTree);
  instance.kernel.proseTree.getDocumentById = () => Promise.reject(new Error(canaryMessage));
  try {
    const res = await instance.fetch(
      new Request(`http://inkade.test/api/v1/documents/${docId}`),
    );
    const rawText = await res.text();
    const parsed = parseJsonRecord(rawText);
    const errObj = parsed && isRecord(parsed.error) ? parsed.error : null;
    const msg = errObj && typeof errObj.message === "string" ? errObj.message : undefined;
    return (
      res.status === 500 &&
      readErrorCode(parsed) === "INTERNAL_ERROR" &&
      msg === "Internal server error" &&
      !containsAnyMarker(rawText, markers)
    );
  } finally {
    instance.kernel.proseTree.getDocumentById = originalGet;
  }
}

function verifyMcpErrorAndWakeRedacted(
  docId: string,
  canaryMessage: string,
  markers: readonly string[],
): boolean {
  const mcpRes = mcpFailure(new Error(canaryMessage));
  const firstText = mcpRes.content[0]?.text;
  const mcpText = typeof firstText === "string" ? firstText : "";
  const mcpParsed = parseJsonRecord(mcpText);
  const mcpOk =
    mcpRes.isError &&
    readErrorCode(mcpParsed) === "INTERNAL_ERROR" &&
    mcpParsed?.executionStatus === "unknown" &&
    !containsAnyMarker(mcpText, markers);

  const wakeId = asWakeEventId(`wke_diag_${randomUUID().slice(0, 8)}`);
  const wakeCreatedAt = new Date().toISOString();
  const wake: WakeEnvelope = {
    id: wakeId,
    workspaceId: DEFAULT_WORKSPACE_ID,
    bindingId: `bnd_diag_${randomUUID().slice(0, 8)}` as ThreadBindingId,
    target: { entityType: "document", entityId: docId },
    targetTitle: "Probe Doc",
    commentId: null,
    rootWakeId: null,
    hop: 0,
    senderPrincipalId: null,
    targetTrashedAt: null,
    targetAdeKind: "cursor",
    targetExternalThreadId: "ext_diag",
    targetWorkspacePath: "/workspace",
    targetTokenId: null,
    senderKind: "owner",
    senderName: "Owner",
    reason: "steering",
    summary: "diag",
    formattedPromptText: "diag",
    sourcePayload: {
      kind: "inkade.wake.v2",
      wakeId,
      reason: "steering",
      senderKind: "owner",
      senderName: "Owner",
      senderPrincipalId: null,
      target: { entityType: "document", entityId: docId },
      targetTitle: "Probe Doc",
      nodeId: null,
      commentId: null,
      bindingId: null,
      rootWakeId: null,
      hop: 0,
      summary: "diag",
      createdAt: wakeCreatedAt,
    },
    deliveryStatus: "failed",
    attemptCount: 1,
    lastError: `UPSTREAM_401 ${canaryMessage}`,
    createdAt: wakeCreatedAt,
    deliveredAt: null,
    ackedAt: null,
  };
  const projectedWake = projectWakeEventForMcp(wake);
  const wakeErr = typeof projectedWake.lastError === "string" ? projectedWake.lastError : "";
  const wakeOk = wakeErr.includes("UPSTREAM_401") && !containsAnyMarker(wakeErr, markers);

  const log: AuditLogRecord = {
    id: asAuditLogId(`aud_diag_${randomUUID().slice(0, 8)}`),
    workspaceId: DEFAULT_WORKSPACE_ID,
    principalKind: "token",
    tokenId: null,
    tokenName: "probe",
    transport: "mcp",
    action: "document.update",
    resource: `document:${docId}`,
    spaceId: DEFAULT_SPACE_IDS.research,
    documentId: asDocumentId(docId),
    entityType: "document",
    entityId: docId,
    decision: "denied",
    reason: `scope_denied ${canaryMessage}`,
    summary: "denied",
    irreversibleReason: canaryMessage,
    diffPreview: {
      oldSnippet: canaryMessage,
      newSnippet: canaryMessage,
    },
    createdAt: new Date().toISOString(),
  };
  const projectedLog = projectAuditLogForMcp(log);
  const logReason = typeof projectedLog.reason === "string" ? projectedLog.reason : "";
  const logIrrev =
    typeof projectedLog.irreversibleReason === "string"
      ? projectedLog.irreversibleReason
      : "";
  const preview = isRecord(projectedLog.diffPreview) ? projectedLog.diffPreview : null;
  const oldSnap = preview && typeof preview.oldSnippet === "string" ? preview.oldSnippet : "";
  const newSnap = preview && typeof preview.newSnippet === "string" ? preview.newSnippet : "";
  const auditOk =
    logReason.includes("scope_denied") &&
    !containsAnyMarker(logReason, markers) &&
    !containsAnyMarker(logIrrev, markers) &&
    !containsAnyMarker(oldSnap, markers) &&
    !containsAnyMarker(newSnap, markers);

  return mcpOk && wakeOk && auditOk;
}

async function verifySyncUnknownErrorRedacted(
  instance: ReturnType<typeof createInkadeApp>,
  docId: string,
  token: string,
  canaryMessage: string,
  markers: readonly string[],
): Promise<boolean> {
  const unitRes = mapMutationErrorToRejectedResult(
    "mut_diag_unit",
    { op: "object.lifecycle", entityType: "document", entityId: asDocumentId(docId), transition: "trash" },
    new Error(canaryMessage),
  );
  const unitErrMsg = typeof unitRes.errorMessage === "string" ? unitRes.errorMessage : "";
  const unitOk =
    unitRes.status === SYNC_MUTATION_STATUSES.byKey.Rejected &&
    unitRes.errorCode === "INTERNAL_ERROR" &&
    unitErrMsg === "Internal server error" &&
    !containsAnyMarker(unitErrMsg, markers);

  const originalGet = instance.kernel.proseTree.getDocumentById.bind(instance.kernel.proseTree);
  instance.kernel.proseTree.getDocumentById = () => Promise.reject(new Error(canaryMessage));
  try {
    const clientId = `cli_diag_${randomUUID().slice(0, 8)}`;
    const res = await instance.fetch(
      new Request("http://inkade.test/api/v1/sync/push", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
          clientId,
          mutations: [
            {
              mutationId: `mut_diag_${randomUUID().slice(0, 8)}`,
              clientId,
              clientSeq: 1,
              partitionKey: `doc:${docId}`,
              createdAt: new Date().toISOString(),
              op: {
                op: "object.lifecycle",
                entityType: "document",
                entityId: docId,
                transition: "trash",
              },
            },
          ],
        }),
      }),
    );
    const rawText = await res.text();
    const parsed = parseJsonRecord(rawText);
    const results = parsed && Array.isArray(parsed.results) ? parsed.results : [];
    const first: unknown = results[0];
    const httpOk =
      isRecord(first) &&
      first.status === "rejected" &&
      first.errorCode === "INTERNAL_ERROR" &&
      !containsAnyMarker(rawText, markers);
    return unitOk && httpOk;
  } finally {
    instance.kernel.proseTree.getDocumentById = originalGet;
  }
}

function verifyStructuredErrorCategoriesAligned(): boolean {
  const actualCodes = Object.keys(ERROR_METADATA).sort();
  const expectedCodes = [...EXPECTED_ERROR_CODES].sort();
  if (actualCodes.length !== expectedCodes.length) return false;
  if (!actualCodes.every((code, idx) => code === expectedCodes[idx])) return false;

  const allowedCategories = new Set<InkadeErrorCategory>(INKADE_ERROR_CATEGORIES.values);
  if (allowedCategories.size !== 6) return false;
  const allCategorized = EXPECTED_ERROR_CODES.every((code) =>
    allowedCategories.has(ERROR_METADATA[code].category),
  );
  return allCategorized && ERROR_METADATA.INTERNAL_ERROR.outcomeMayBeUnknown === true;
}

/**
 * Verifies server-side R10 diagnostic redaction across REST, MCP (errors/wake/audit),
 * Sync V3 push, and `@inkade/core` `ERROR_METADATA` 6-category alignment.
 * `webDiagnosticsSeparatedAndLocalized` is intentionally merged by Integration Owner from Web DOM tests.
 */
export async function runDiagnosticsLocalizationProbe(dir: string) {
  return observe(() =>
    withIsolatedApp(dir, async (instance) => {
      const owner = makeOwner();
      const canarySecret = `CANARY_SQLITE_${randomUUID().slice(0, 8)}`;
      const canaryToken = `tok_${randomUUID().replace(/-/g, "")}`;
      const canaryPath = "/Users/secret/probe.sqlite";
      const markers = [canarySecret, canaryToken, canaryPath, "SQLITE_CONSTRAINT"];
      const canaryMessage =
        `SQLITE_CONSTRAINT ${canarySecret} Bearer ${canaryToken} SELECT secret FROM tokens WHERE id='1' at fail (${canaryPath}:12:3)`;

      // Positive control: normal document create/read + legal 404 NOT_FOUND + legal 409 VERSION_CONFLICT.
      const ctrlDoc = await instance.services.document.createDocument(owner, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Diagnostics Control",
        contentMarkdown: "v1",
      });
      const updatedDoc = await instance.services.document.updateDocument(owner, ctrlDoc.id, {
        contentMarkdown: "v2",
      });
      const getOk = await instance.fetch(
        new Request(`http://inkade.test/api/v1/documents/${ctrlDoc.id}`),
      );
      const missingId = createClientDeterministicId(ID_PREFIXES.document);
      const getMissing = await instance.fetch(
        new Request(`http://inkade.test/api/v1/documents/${missingId}`),
      );
      const stalePatch = await instance.fetch(
        new Request(`http://inkade.test/api/v1/documents/${ctrlDoc.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ contentMarkdown: "stale", expectedVersion: 1 }),
        }),
      );
      const tokenCreated = await instance.services.token.createToken(owner, {
        name: `diag-probe-${randomUUID().slice(0, 8)}`,
        scope: {
          permission: "write",
          spaceIds: [DEFAULT_SPACE_IDS.research],
          includeDescendants: true,
          denyHardDelete: true,
        },
      });
      const control =
        updatedDoc.version === 2 &&
        getOk.status === 200 &&
        getMissing.status === 404 &&
        readErrorCode(parseJsonRecord(await getMissing.text())) === "NOT_FOUND" &&
        stalePatch.status === 409 &&
        readErrorCode(parseJsonRecord(await stalePatch.text())) === "VERSION_CONFLICT" &&
        typeof tokenCreated.rawToken === "string";

      const restUnknownErrorRedacted = await verifyRestUnknownErrorRedacted(
        instance,
        ctrlDoc.id,
        canaryMessage,
        markers,
      );
      const mcpErrorAndWakeRedacted = verifyMcpErrorAndWakeRedacted(
        ctrlDoc.id,
        canaryMessage,
        markers,
      );
      const syncUnknownErrorRedacted =
        typeof tokenCreated.rawToken === "string"
          ? await verifySyncUnknownErrorRedacted(
              instance,
              ctrlDoc.id,
              tokenCreated.rawToken,
              canaryMessage,
              markers,
            )
          : false;
      const structuredErrorCategoriesAligned = verifyStructuredErrorCategoriesAligned();

      return {
        control,
        checks: {
          restUnknownErrorRedacted,
          mcpErrorAndWakeRedacted,
          syncUnknownErrorRedacted,
          structuredErrorCategoriesAligned,
        },
      };
    }),
  );
}

if (import.meta.main) {
  const timer = setTimeout(() => process.exit(124), 60_000);
  const dir = mkdtempSync(join(tmpdir(), "inkade-diagnostics-localization-probe-"));
  let exitCode = 0;
  try {
    const out = await runDiagnosticsLocalizationProbe(dir);
    console.log(JSON.stringify(out, null, 2));
    if (
      !isRecord(out) ||
      out.control !== true ||
      !isRecord(out.checks) ||
      !Object.values(out.checks).every((value) => value === true)
    ) {
      exitCode = 1;
    }
  } catch (err) {
    exitCode = 1;
    console.error("Diagnostics localization probe failed:", err instanceof Error ? err.name : "error");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    clearTimeout(timer);
    process.exit(exitCode);
  }
}
