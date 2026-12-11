import {
  asDocumentId,
  asEventId,
  asSpaceId,
  asWorkspaceId,
  type DocumentRecord,
  type InkadeEventEnvelopeBase,
} from "@inkade/core";

export const FIXED_TEST_ISO = "2026-12-01T00:00:00.000Z";

export function makeTestDocument(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: asDocumentId("doc_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    title: "Test Doc",
    slug: "test-doc",
    dailyDate: null,
    contentMarkdown: "Body",
    contentText: "Body",
    excerpt: "Body",
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
    ...overrides,
  };
}

export function makeTestEventBase(
  overrides: Partial<InkadeEventEnvelopeBase> = {},
): InkadeEventEnvelopeBase {
  return {
    seq: 1,
    eventId: asEventId("evt_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_1"),
    actorType: "agent",
    timestamp: FIXED_TEST_ISO,
    ...overrides,
  };
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers?: ConstructorParameters<typeof Headers>[0],
): Response {
  const merged = new Headers(headers);
  if (!merged.has("content-type")) {
    merged.set("content-type", "application/json");
  }
  return new Response(JSON.stringify(body), { status, headers: merged });
}

export function apiErrorResponse(
  status: number,
  code: string,
  message = code,
  details?: unknown,
): Response {
  return jsonResponse(
    {
      error: {
        code,
        message,
        ...(details !== undefined ? { details } : {}),
      },
    },
    status,
  );
}

/**
 * Polls an in-memory predicate via microtasks/short timers until truthy or timeout.
 * Replaces arbitrary fixed `setTimeout(r, N)` sleeps in SDK tests.
 */
export async function waitForCondition<T>(
  predicate: () => T | Promise<T>,
  options: { readonly timeoutMs?: number | undefined; readonly intervalMs?: number | undefined; readonly label?: string | undefined } = {},
): Promise<NonNullable<T>> {
  const timeoutMs = options.timeoutMs ?? 2_000;
  const intervalMs = options.intervalMs ?? 5;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${options.label ?? "condition"}`);
}
