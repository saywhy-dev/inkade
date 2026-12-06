import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import {
  messageYjsSyncStep1,
  messageYjsSyncStep2,
  messageYjsUpdate,
  readSyncMessage,
  writeSyncStep1,
  writeSyncStep2,
  writeUpdate,
} from "y-protocols/sync";
import * as Y from "yjs";
import {
  asApiTokenId,
  asDocumentId,
  evaluateScopeAccess,
  InkadeError,
  isInkadeError,
  safeDecodeUriComponent,
  type ApiTokenId,
  type DocumentId,
  type DocumentRecord,
  type InkadeEvent,
  type SpaceId,
  type TokenScope,
  type WorkspaceId,
} from "@inkade/core";
import type { DocumentRepo, SpaceRepo, TokenRuleRepo, YjsStateRepo } from "@inkade/db";
import {
  resolveCurrentPrincipalScope,
  resolvePrincipalFromRequest,
  type PrincipalResolverDeps,
} from "../auth/principal.ts";
import { sha256Hex } from "../auth/tokens.ts";
import { randomBase64Url } from "../lib/crypto-tokens.ts";
import { EphemeralTicketStore } from "../lib/ephemeral-ticket-store.ts";
import { sanitizeLogUrl, type ServerLogger } from "../logger.ts";
import type { Principal } from "../types.ts";

export const YJS_MSG_SYNC_STEP_1 = messageYjsSyncStep1;
export const YJS_MSG_SYNC_STEP_2 = messageYjsSyncStep2;
export const YJS_MSG_UPDATE = messageYjsUpdate;
export const YJS_MSG_AWARENESS = 3;
export const YJS_MSG_ERROR = 4;

const DEFAULT_PERSIST_DEBOUNCE_MS = 500;
const DEFAULT_PERSIST_MAX_WAIT_MS = 3_000;
const DEFAULT_SYNC_TICKET_TTL_MS = 30_000;
const DEFAULT_MAX_SYNC_TICKETS = 10_000;
const DEFAULT_REVALIDATION_INTERVAL_MS = 30_000;
const DB_BOOTSTRAP_ORIGIN = "db-bootstrap";
const PEER_CLOSE_ORIGIN = "peer-close";

export interface SyncTicketRecord {
  readonly workspaceId: WorkspaceId;
  readonly documentId: DocumentId;
  readonly principal: Principal;
  readonly tokenId: ApiTokenId | null;
}

export interface YjsSyncTicketResult {
  readonly ticket: string;
  readonly expiresAt: string;
}

export interface YjsUpgradeAuditEvent {
  readonly principal: Principal;
  readonly documentId: DocumentId;
  readonly spaceId: SpaceId | null;
  readonly decision: "allowed" | "denied";
  readonly action: string;
  readonly resource: string;
  readonly summary: string;
  readonly reason?: string | undefined;
}

const yjsHubBindings = new WeakMap<object, YjsSyncHub>();
const yjsPublishUnsubscribers = new WeakMap<YjsSyncHub, Set<() => void>>();

/**
 * Associates a `YjsSyncHub` with a shared app dependency key (e.g. `SseHub`) so route handlers
 * can issue sync tickets without changing `ApiV1RouterDeps`.
 */
export function bindYjsSyncHub(key: object, hub: YjsSyncHub): void {
  yjsHubBindings.set(key, hub);
  const maybeOnPublish = (
    key as { readonly onPublish?: ((listener: (envelope: InkadeEvent) => void) => () => void) | undefined }
  ).onPublish;
  if (typeof maybeOnPublish === "function") {
    const unsubscribe = maybeOnPublish.call(key, (envelope: InkadeEvent) => {
      if (envelope.type === "entity.changed") {
        if (envelope.payload.entity === "token" && envelope.payload.entityId) {
          void hub.revalidatePeers(asApiTokenId(envelope.payload.entityId));
        } else if (envelope.payload.entity === "document" && envelope.documentId) {
          void hub.revalidateDocumentPeers(envelope.workspaceId, envelope.documentId);
        } else if (envelope.payload.entity === "space") {
          void hub.revalidatePeers();
        }
      } else if (envelope.type === "audit.rolled_back" && envelope.documentId) {
        void hub.revalidateDocumentPeers(envelope.workspaceId, envelope.documentId);
      } else if (envelope.type === "audit.batch_rolled_back") {
        void hub.revalidatePeers();
      }
    });
    let set = yjsPublishUnsubscribers.get(hub);
    if (!set) {
      set = new Set();
      yjsPublishUnsubscribers.set(hub, set);
    }
    set.add(unsubscribe);
  }
}

/**
 * Resolves the `YjsSyncHub` associated with a shared app dependency key.
 */
export function resolveYjsSyncHub(key: object): YjsSyncHub | undefined {
  return yjsHubBindings.get(key);
}

function isDefaultSameOrigin(rawOrigin: string, reqUrl: URL): boolean {
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return trimmed.toLowerCase() === parsed.origin.toLowerCase() && parsed.origin === reqUrl.origin;
  } catch {
    return false;
  }
}

export type YjsWsJsonMessage =
  | { readonly type: "sync-step-1"; readonly stateVectorBase64?: string | undefined }
  | { readonly type: "sync-step-2"; readonly updateBase64: string }
  | { readonly type: "update"; readonly updateBase64: string }
  | { readonly type: "error"; readonly code: string; readonly message: string };

export interface YjsPeerData {
  readonly peerId: string;
  readonly documentId: DocumentId;
  readonly principal: Principal;
  readonly sendBinary: (bytes: Uint8Array) => void;
  readonly sendText: (text: string) => void;
  readonly close: (code?: number, reason?: string) => void;
  readonly awarenessClientIds: Set<number>;
  prefersJson?: boolean;
}

export interface YjsRoom {
  readonly documentId: DocumentId;
  readonly workspaceId: WorkspaceId;
  readonly ydoc: Y.Doc;
  readonly awareness: Awareness;
  readonly peers: Map<string, YjsPeerData>;
  dirty: boolean;
  destroyed: boolean;
  closing: boolean;
  pendingFlush: Promise<void> | null;
  persistCount: number;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  maxWaitTimer: ReturnType<typeof setTimeout> | null;
}

export interface BunWebSocketUpgradeServer {
  upgrade(req: Request, options?: { data?: YjsWsSocketData }): boolean;
}

export interface YjsWebSocketSocket {
  readonly data: YjsWsSocketData;
  send(data: string | Uint8Array | ArrayBuffer): unknown;
  close(code?: number, reason?: string): void;
}

export interface YjsWsSocketData {
  readonly peerId: string;
  readonly documentId: DocumentId;
  readonly principal: Principal;
}

export interface YjsSyncHubDeps {
  readonly documentRepo: DocumentRepo;
  readonly yjsStateRepo: YjsStateRepo;
  readonly spaceRepo: SpaceRepo;
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly principalDeps: PrincipalResolverDeps;
  readonly logger?: ServerLogger | undefined;
  readonly persistDebounceMs?: number | undefined;
  readonly persistMaxWaitMs?: number | undefined;
  readonly syncTicketTtlMs?: number | undefined;
  readonly revalidationIntervalMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly isAllowedOrigin?: ((origin: string, req: Request) => boolean) | undefined;
  readonly onUpgradeAudit?: ((event: YjsUpgradeAuditEvent) => void | Promise<void>) | undefined;
}

export function encodeYjsSyncMessage(msgType: number, payload: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, msgType);
  encoding.writeVarUint8Array(enc, payload);
  return encoding.toUint8Array(enc);
}

const STRICT_BASE64_REGEX = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function decodeStrictBase64(value: unknown, options?: { readonly allowEmpty?: boolean }): Uint8Array | null {
  if (typeof value !== "string") return null;
  const normalized = value.replace(/\s+/g, "");
  if (normalized.length === 0) {
    return options?.allowEmpty ? new Uint8Array(0) : null;
  }
  if (normalized.length % 4 !== 0 || !STRICT_BASE64_REGEX.test(normalized)) {
    return null;
  }
  const bytes = new Uint8Array(Buffer.from(normalized, "base64"));
  if (bytes.length === 0 && !options?.allowEmpty) {
    return null;
  }
  return bytes;
}

export function decodeYjsSyncMessage(
  bytes: Uint8Array,
): { readonly msgType: number; readonly payload: Uint8Array } | null {
  try {
    const dec = decoding.createDecoder(bytes);
    const msgType = decoding.readVarUint(dec);
    const payload = decoding.readVarUint8Array(dec);
    return { msgType, payload };
  } catch {
    return null;
  }
}

const SYNC_ROUTE_REGEX = /^\/api\/v1\/sync\/([^/]+)$/;

export function parseSyncRouteDocumentId(pathname: string): DocumentId | null {
  const match = SYNC_ROUTE_REGEX.exec(pathname);
  if (!match || !match[1]) return null;
  return asDocumentId(safeDecodeUriComponent(match[1]));
}

export class YjsSyncHub {
  private readonly rooms = new Map<string, YjsRoom>();
  private readonly roomLoadPromises = new Map<string, Promise<YjsRoom>>();
  private readonly roomBroadcastQueues = new WeakMap<YjsRoom, Promise<void>>();
  private readonly syncTickets: EphemeralTicketStore<SyncTicketRecord>;
  private readonly persistDebounceMs: number;
  private readonly persistMaxWaitMs: number;
  private readonly revalidationIntervalMs: number;
  private revalidationTimer: ReturnType<typeof setInterval> | null = null;
  private revalidationInFlight = false;
  private closed = false;

  constructor(private readonly deps: YjsSyncHubDeps) {
    this.persistDebounceMs = deps.persistDebounceMs ?? DEFAULT_PERSIST_DEBOUNCE_MS;
    this.persistMaxWaitMs = deps.persistMaxWaitMs ?? DEFAULT_PERSIST_MAX_WAIT_MS;
    this.revalidationIntervalMs = Math.max(
      10,
      deps.revalidationIntervalMs ?? DEFAULT_REVALIDATION_INTERVAL_MS,
    );
    this.syncTickets = new EphemeralTicketStore<SyncTicketRecord>({
      ttlMs: deps.syncTicketTtlMs ?? DEFAULT_SYNC_TICKET_TTL_MS,
      maxEntries: DEFAULT_MAX_SYNC_TICKETS,
      pruneThrottleMs: 60_000,
      now: deps.now,
    });
  }

  private ensureRevalidationTimer(): void {
    if (this.closed || this.revalidationTimer !== null) return;
    this.revalidationTimer = setInterval(() => {
      if (this.closed || this.revalidationInFlight) return;
      this.revalidationInFlight = true;
      void this.revalidatePeers().finally(() => {
        this.revalidationInFlight = false;
      });
    }, this.revalidationIntervalMs);
    if (typeof this.revalidationTimer === "object" && "unref" in this.revalidationTimer) {
      this.revalidationTimer.unref();
    }
  }

  private stopRevalidationTimer(): void {
    if (this.revalidationTimer !== null) {
      clearInterval(this.revalidationTimer);
      this.revalidationTimer = null;
    }
  }

  async issueSyncTicket(
    principal: Principal,
    documentId: DocumentId,
  ): Promise<YjsSyncTicketResult> {
    const authz = await this.authorizeDocumentAccess(principal, documentId, "read");
    if (!authz.doc) {
      if (!authz.scope) {
        throw new InkadeError("UNAUTHORIZED", authz.reason ?? "Token is revoked or expired");
      }
      throw new InkadeError("NOT_FOUND", authz.reason ?? `Document "${documentId}" not found`);
    }
    if (!authz.allowed) {
      throw new InkadeError("FORBIDDEN", authz.reason ?? "Access denied");
    }

    const ticket = `ytk_${randomBase64Url(24)}`;
    const hash = await sha256Hex(ticket);
    const { expiresAtMs } = this.syncTickets.set(hash, {
      workspaceId: principal.workspaceId,
      documentId,
      principal,
      tokenId: principal.kind === "token" ? principal.tokenId : null,
    });
    return {
      ticket,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  async revalidatePeers(filterTokenId?: ApiTokenId): Promise<void> {
    const roomsSnapshot = [...this.rooms.values()];
    for (const room of roomsSnapshot) {
      if (room.destroyed || room.closing) continue;
      const peersSnapshot = [...room.peers.values()];
      for (const peer of peersSnapshot) {
        if (filterTokenId !== undefined) {
          if (peer.principal.kind !== "token" || peer.principal.tokenId !== filterTokenId) {
            continue;
          }
        }
        const authz = await this.authorizeDocumentAccess(
          peer.principal,
          room.documentId,
          "read",
        );
        if (!authz.allowed) {
          await this.evictRevokedPeer(room, peer, "Access revoked");
        }
      }
    }
  }

  async revalidateDocumentPeers(workspaceId: WorkspaceId, documentId: DocumentId): Promise<void> {
    const room = this.rooms.get(`${workspaceId}:${documentId}`);
    if (!room || room.destroyed || room.closing) return;
    const peersSnapshot = [...room.peers.values()];
    for (const peer of peersSnapshot) {
      const authz = await this.authorizeDocumentAccess(
        peer.principal,
        room.documentId,
        "read",
      );
      if (!authz.allowed) {
        await this.evictRevokedPeer(room, peer, "Access revoked");
      }
    }
  }

  getRoom(workspaceId: WorkspaceId, documentId: DocumentId): YjsRoom | undefined {
    return this.rooms.get(`${workspaceId}:${documentId}`);
  }

  getActiveRoomCount(): number {
    return this.rooms.size;
  }

  private async getOrLoadRoom(workspaceId: WorkspaceId, documentId: DocumentId): Promise<YjsRoom> {
    const key = `${workspaceId}:${documentId}`;
    const existing = this.rooms.get(key);
    if (existing) return existing;

    const inflight = this.roomLoadPromises.get(key);
    if (inflight) return inflight;

    const loader = (async (): Promise<YjsRoom> => {
      const ydoc = new Y.Doc();
      const savedBase64 = await this.deps.yjsStateRepo.getDocumentYjsState(
        workspaceId,
        documentId,
      );
      if (savedBase64) {
        const buf = Buffer.from(savedBase64, "base64");
        const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
        if (bytes.byteLength > 0) {
          Y.applyUpdate(ydoc, bytes, DB_BOOTSTRAP_ORIGIN);
        }
      }

      const awareness = new Awareness(ydoc);
      awareness.setLocalState(null);

      const room: YjsRoom = {
        documentId,
        workspaceId,
        ydoc,
        awareness,
        peers: new Map(),
        dirty: false,
        destroyed: false,
        closing: false,
        pendingFlush: null,
        persistCount: 0,
        debounceTimer: null,
        maxWaitTimer: null,
      };

      ydoc.on("update", (update: Uint8Array, origin: unknown) => {
        if (room.destroyed || origin === DB_BOOTSTRAP_ORIGIN) return;
        this.schedulePersistRoom(room);
        const originPeerId = typeof origin === "string" ? origin : undefined;
        void this.enqueueRoomBroadcast(room, () =>
          this.broadcastAuthorizedUpdate(room, update, originPeerId),
        );
      });

      awareness.on(
        "update",
        (
          changes: { added: number[]; updated: number[]; removed: number[] },
          origin: unknown,
        ) => {
          if (room.destroyed) return;
          const originPeerId = typeof origin === "string" ? origin : undefined;
          if (originPeerId && originPeerId !== PEER_CLOSE_ORIGIN) {
            const originPeer = room.peers.get(originPeerId);
            if (originPeer) {
              for (const id of changes.added) originPeer.awarenessClientIds.add(id);
              for (const id of changes.updated) originPeer.awarenessClientIds.add(id);
              for (const id of changes.removed) originPeer.awarenessClientIds.delete(id);
            }
          }
          const changedClients = [...changes.added, ...changes.updated, ...changes.removed];
          if (changedClients.length === 0) return;
          const awarenessBytes = encodeAwarenessUpdate(awareness, changedClients);
          const frame = encodeYjsSyncMessage(YJS_MSG_AWARENESS, awarenessBytes);
          void this.enqueueRoomBroadcast(room, () =>
            this.broadcastAuthorizedBinaryFrame(room, frame, originPeerId),
          );
        },
      );

      this.rooms.set(key, room);
      return room;
    })();

    this.roomLoadPromises.set(key, loader);
    try {
      return await loader;
    } finally {
      this.roomLoadPromises.delete(key);
    }
  }

  private async authorizeDocumentAccess(
    principal: Principal,
    documentId: DocumentId,
    action: "read" | "write",
  ): Promise<{
    readonly allowed: boolean;
    readonly doc: DocumentRecord | null;
    readonly scope: TokenScope | null;
    readonly reason?: string | undefined;
  }> {
    const scope = await resolveCurrentPrincipalScope(
      principal,
      this.deps.tokenRuleRepo,
    );
    if (!scope) {
      return { allowed: false, doc: null, scope: null, reason: "Token is revoked or expired" };
    }

    const doc = await this.deps.documentRepo.getDocumentById(principal.workspaceId, documentId);
    if (!doc || doc.trashedAt !== null) {
      return { allowed: false, doc: null, scope, reason: `Document "${documentId}" not found` };
    }

    const allSpaces = await this.deps.spaceRepo.listSpaces(principal.workspaceId, {
      includeArchived: true,
    });
    const decision = evaluateScopeAccess(
      scope,
      action,
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    );

    return { allowed: decision.allowed, doc, scope, reason: decision.reason };
  }

  private clearRoomTimers(room: YjsRoom): void {
    if (room.debounceTimer !== null) {
      clearTimeout(room.debounceTimer);
      room.debounceTimer = null;
    }
    if (room.maxWaitTimer !== null) {
      clearTimeout(room.maxWaitTimer);
      room.maxWaitTimer = null;
    }
  }

  private schedulePersistRoom(room: YjsRoom): void {
    room.dirty = true;
    if (room.debounceTimer !== null) {
      clearTimeout(room.debounceTimer);
    }
    room.debounceTimer = setTimeout(() => {
      void this.flushRoom(room);
    }, this.persistDebounceMs);

    if (room.maxWaitTimer === null) {
      room.maxWaitTimer = setTimeout(() => {
        void this.flushRoom(room);
      }, this.persistMaxWaitMs);
    }
  }

  flushRoom(room: YjsRoom): Promise<void> {
    this.clearRoomTimers(room);
    if (room.destroyed) {
      return Promise.resolve();
    }
    const previous = room.pendingFlush;
    if (!room.dirty) {
      return previous ?? Promise.resolve();
    }

    const flushLoop = async (waitFirst: Promise<void> | null): Promise<void> => {
      if (waitFirst) {
        await waitFirst;
      }
      while (room.dirty && !room.destroyed) {
        room.dirty = false;
        room.persistCount++;
        const state = Y.encodeStateAsUpdate(room.ydoc);
        const stateBase64 = Buffer.from(state.buffer, state.byteOffset, state.byteLength).toString(
          "base64",
        );
        try {
          await this.deps.yjsStateRepo.upsertDocumentYjsState(
            room.workspaceId,
            room.documentId,
            stateBase64,
          );
        } catch (err) {
          room.dirty = true;
          this.deps.logger?.error({ err, documentId: room.documentId }, "Failed to persist Yjs room");
          break;
        }
      }
    };

    const runFlush = flushLoop(previous).finally(() => {
      if (room.pendingFlush === runFlush) {
        room.pendingFlush = null;
      }
    });
    room.pendingFlush = runFlush;
    return runFlush;
  }

  private enqueueRoomBroadcast(room: YjsRoom, task: () => Promise<void>): Promise<void> {
    const prev = this.roomBroadcastQueues.get(room) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        if (room.destroyed || room.closing) return;
        await task();
      });
    this.roomBroadcastQueues.set(room, next);
    return next;
  }

  private async broadcastToAuthorizedPeers(
    room: YjsRoom,
    originPeerId: string | undefined,
    sendToPeer: (peer: YjsPeerData) => void,
  ): Promise<void> {
    const candidates = [...room.peers.values()].filter((p) => p.peerId !== originPeerId);
    if (candidates.length === 0) return;

    const [doc, allSpaces] = await Promise.all([
      this.deps.documentRepo.getDocumentById(room.workspaceId, room.documentId),
      this.deps.spaceRepo.listSpaces(room.workspaceId, { includeArchived: true }),
    ]);
    const activeDoc = doc && doc.trashedAt === null ? doc : null;
    const scopeCache = new Map<string, TokenScope | null>();

    for (const peer of candidates) {
      if (room.destroyed || room.closing) break;
      if (room.peers.get(peer.peerId) !== peer) continue;

      let allowed = false;
      if (activeDoc) {
        const cacheKey =
          peer.principal.kind === "token"
            ? `token:${peer.principal.tokenId}`
            : `user:${peer.principal.userId}`;
        let scope: TokenScope | null;
        if (scopeCache.has(cacheKey)) {
          scope = scopeCache.get(cacheKey) ?? null;
        } else {
          scope = await resolveCurrentPrincipalScope(peer.principal, this.deps.tokenRuleRepo);
          scopeCache.set(cacheKey, scope);
        }
        if (scope) {
          allowed = evaluateScopeAccess(
            scope,
            "read",
            { spaceId: activeDoc.spaceId, kind: activeDoc.kind, tags: activeDoc.tags },
            allSpaces,
          ).allowed;
        }
      }

      if (!allowed) {
        await this.evictRevokedPeer(room, peer, "Access revoked");
        continue;
      }
      if (room.destroyed || room.closing || room.peers.get(peer.peerId) !== peer) {
        continue;
      }
      try {
        sendToPeer(peer);
      } catch {
        // Ignore send failures on closing sockets
      }
    }
  }

  private async broadcastAuthorizedBinaryFrame(
    room: YjsRoom,
    frame: Uint8Array,
    originPeerId?: string,
  ): Promise<void> {
    await this.broadcastToAuthorizedPeers(room, originPeerId, (peer) => {
      peer.sendBinary(frame);
    });
  }

  private async broadcastAuthorizedUpdate(
    room: YjsRoom,
    update: Uint8Array,
    originPeerId?: string,
  ): Promise<void> {
    const enc = encoding.createEncoder();
    writeUpdate(enc, update);
    const binFrame = encoding.toUint8Array(enc);
    let jsonFrame: string | null = null;

    await this.broadcastToAuthorizedPeers(room, originPeerId, (peer) => {
      if (peer.prefersJson) {
        jsonFrame ??= JSON.stringify({
          type: "update",
          updateBase64: Buffer.from(update.buffer, update.byteOffset, update.byteLength).toString(
            "base64",
          ),
        } satisfies YjsWsJsonMessage);
        peer.sendText(jsonFrame);
      } else {
        peer.sendBinary(binFrame);
      }
    });
  }

  private logUpgradeOutcome(params: {
    readonly requestId: string;
    readonly req: Request;
    readonly url: URL;
    readonly documentId: DocumentId;
    readonly status: number;
    readonly startMs: number;
    readonly origin?: string | null | undefined;
    readonly principal?: Principal | undefined;
    readonly peerId?: string | undefined;
    readonly reason?: string | undefined;
  }): void {
    const durationMs = Number((performance.now() - params.startMs).toFixed(2));
    const payload = {
      requestId: params.requestId,
      method: params.req.method,
      path: params.url.pathname,
      url: sanitizeLogUrl(params.req.url),
      status: params.status,
      durationMs,
      documentId: params.documentId,
      ...(params.origin != null ? { origin: params.origin } : {}),
      ...(params.principal ? { principalKind: params.principal.kind } : {}),
      ...(params.peerId ? { peerId: params.peerId } : {}),
      ...(params.reason ? { reason: params.reason } : {}),
    };
    if (params.status >= 400) {
      this.deps.logger?.warn(payload, "ws upgrade rejected");
    } else {
      this.deps.logger?.info(payload, "ws upgrade");
    }
  }

  private emitUpgradeAudit(event: YjsUpgradeAuditEvent): void {
    if (!this.deps.onUpgradeAudit) return;
    try {
      const pending = this.deps.onUpgradeAudit(event);
      if (pending && typeof pending === "object" && "catch" in pending) {
        void pending.catch(() => {});
      }
    } catch {
      // Never let audit callback failure break WebSocket upgrade flow
    }
  }

  async handleHttpUpgrade(
    req: Request,
    server?: BunWebSocketUpgradeServer,
  ): Promise<Response | undefined> {
    const url = new URL(req.url);
    const documentId = parseSyncRouteDocumentId(url.pathname);
    if (!documentId) return undefined;

    const startMs = performance.now();
    const incomingId = req.headers.get("x-request-id")?.trim();
    const requestId = incomingId && incomingId.length > 0 ? incomingId : crypto.randomUUID();
    const origin = req.headers.get("origin");

    const jsonError = (status: number, code: string, message: string): Response =>
      new Response(JSON.stringify({ error: { code, message } }), {
        status,
        headers: {
          "content-type": "application/json",
          "x-request-id": requestId,
        },
      });

    // 1. Origin whitelist check (CSWSH defense)
    if (origin !== null) {
      const originAllowed = this.deps.isAllowedOrigin
        ? this.deps.isAllowedOrigin(origin, req)
        : isDefaultSameOrigin(origin, url);
      if (!originAllowed) {
        this.logUpgradeOutcome({
          requestId,
          req,
          url,
          documentId,
          status: 403,
          startMs,
          origin,
          reason: "origin_rejected",
        });
        return jsonError(403, "FORBIDDEN", "Cross-origin WebSocket upgrade rejected");
      }
    }

    // 2. Reject long-lived bearer token in URL query string (?token=)
    if (url.searchParams.has("token")) {
      this.logUpgradeOutcome({
        requestId,
        req,
        url,
        documentId,
        status: 401,
        startMs,
        origin,
        reason: "query_token_rejected",
      });
      return jsonError(
        401,
        "UNAUTHORIZED",
        "Bearer token in WebSocket URL query is not allowed; use a single-use sync ticket",
      );
    }

    // 3. Resolve principal via single-use ?ticket= OR standard Authorization / cookie session
    let principal: Principal;
    if (url.searchParams.has("ticket")) {
      const rawTicket = url.searchParams.get("ticket")?.trim() ?? "";
      if (!rawTicket) {
        this.logUpgradeOutcome({
          requestId,
          req,
          url,
          documentId,
          status: 401,
          startMs,
          origin,
          reason: "empty_ticket",
        });
        return jsonError(401, "UNAUTHORIZED", "Invalid or expired sync ticket");
      }
      const ticketHash = await sha256Hex(rawTicket);
      const ticketRecord = this.syncTickets.take(ticketHash);
      if (!ticketRecord || ticketRecord.documentId !== documentId) {
        this.logUpgradeOutcome({
          requestId,
          req,
          url,
          documentId,
          status: 401,
          startMs,
          origin,
          reason: ticketRecord ? "ticket_document_mismatch" : "invalid_or_expired_ticket",
        });
        return jsonError(401, "UNAUTHORIZED", "Invalid, expired, or mismatched sync ticket");
      }
      principal = ticketRecord.principal;
    } else {
      try {
        principal = await resolvePrincipalFromRequest(req, this.deps.principalDeps);
      } catch (error) {
        const msg = isInkadeError(error) ? error.message : "Unauthorized";
        this.logUpgradeOutcome({
          requestId,
          req,
          url,
          documentId,
          status: 401,
          startMs,
          origin,
          reason: "unauthorized",
        });
        return jsonError(401, "UNAUTHORIZED", msg);
      }
    }

    const authz = await this.authorizeDocumentAccess(principal, documentId, "read");
    if (!authz.doc) {
      const status = authz.scope ? 404 : 401;
      this.logUpgradeOutcome({
        requestId,
        req,
        url,
        documentId,
        status,
        startMs,
        origin,
        principal,
        reason: authz.scope ? "document_not_found" : "token_revoked_or_expired",
      });
      if (!authz.scope) {
        this.emitUpgradeAudit({
          principal,
          documentId,
          spaceId: null,
          decision: "denied",
          action: "WS /api/v1/sync/:docId",
          resource: url.pathname,
          summary: `WS upgrade denied: ${authz.reason ?? "Token revoked or expired"}`,
          reason: authz.reason ?? "Token revoked or expired",
        });
      }
      return jsonError(
        status,
        authz.scope ? "NOT_FOUND" : "UNAUTHORIZED",
        authz.reason ?? "Document not found",
      );
    }
    if (!authz.allowed) {
      this.logUpgradeOutcome({
        requestId,
        req,
        url,
        documentId,
        status: 403,
        startMs,
        origin,
        principal,
        reason: "scope_forbidden",
      });
      this.emitUpgradeAudit({
        principal,
        documentId,
        spaceId: authz.doc.spaceId,
        decision: "denied",
        action: "WS /api/v1/sync/:docId",
        resource: url.pathname,
        summary: `WS upgrade denied: ${authz.reason ?? "Access denied"}`,
        reason: authz.reason ?? "Access denied",
      });
      return jsonError(403, "FORBIDDEN", authz.reason ?? "Access denied");
    }

    if (!server) {
      this.logUpgradeOutcome({
        requestId,
        req,
        url,
        documentId,
        status: 426,
        startMs,
        origin,
        principal,
        reason: "upgrade_required",
      });
      return jsonError(
        426,
        "UPGRADE_REQUIRED",
        "WebSocket upgrade server is required for /api/v1/sync/:docId",
      );
    }

    const peerId = `peer_${crypto.randomUUID()}`;
    const upgraded = server.upgrade(req, { data: { peerId, documentId, principal } });
    if (!upgraded) {
      this.logUpgradeOutcome({
        requestId,
        req,
        url,
        documentId,
        status: 400,
        startMs,
        origin,
        principal,
        reason: "upgrade_failed",
      });
      return new Response("WebSocket upgrade failed", {
        status: 400,
        headers: { "x-request-id": requestId },
      });
    }

    this.logUpgradeOutcome({
      requestId,
      req,
      url,
      documentId,
      status: 101,
      startMs,
      origin,
      principal,
      peerId,
    });
    this.emitUpgradeAudit({
      principal,
      documentId,
      spaceId: authz.doc.spaceId,
      decision: "allowed",
      action: "WS /api/v1/sync/:docId",
      resource: url.pathname,
      summary: `WS /api/v1/sync/${documentId} -> 101`,
    });
    return undefined;
  }

  async handlePeerOpen(peer: YjsPeerData): Promise<void> {
    if (this.closed) {
      peer.close(1001, "Server closing");
      return;
    }
    const authz = await this.authorizeDocumentAccess(peer.principal, peer.documentId, "read");
    if (!authz.allowed) {
      peer.close(4001, "Access revoked");
      return;
    }

    const room = await this.getOrLoadRoom(peer.principal.workspaceId, peer.documentId);
    if (this.closed || room.destroyed || room.closing) {
      peer.close(1001, "Server closing");
      return;
    }
    const recheck = await this.authorizeDocumentAccess(peer.principal, peer.documentId, "read");
    if (!recheck.allowed) {
      peer.close(4001, "Access revoked");
      const key = `${room.workspaceId}:${room.documentId}`;
      if (room.peers.size === 0 && !room.closing && this.rooms.get(key) === room) {
        this.destroyRoom(key, room);
      }
      return;
    }
    room.peers.set(peer.peerId, peer);
    this.ensureRevalidationTimer();

    const enc2 = encoding.createEncoder();
    writeSyncStep2(enc2, room.ydoc);
    peer.sendBinary(encoding.toUint8Array(enc2));

    const enc1 = encoding.createEncoder();
    writeSyncStep1(enc1, room.ydoc);
    peer.sendBinary(encoding.toUint8Array(enc1));

    const awarenessClients = Array.from(room.awareness.getStates().keys());
    if (awarenessClients.length > 0) {
      const awBytes = encodeAwarenessUpdate(room.awareness, awarenessClients);
      peer.sendBinary(encodeYjsSyncMessage(YJS_MSG_AWARENESS, awBytes));
    }
  }

  async handlePeerMessage(
    peer: YjsPeerData,
    rawMessage: string | Uint8Array | ArrayBuffer,
  ): Promise<void> {
    const key = `${peer.principal.workspaceId}:${peer.documentId}`;
    const room = this.rooms.get(key);
    if (!room || room.destroyed || room.closing || room.peers.get(peer.peerId) !== peer) {
      return;
    }

    if (typeof rawMessage === "string") {
      peer.prefersJson = true;
      let parsed: YjsWsJsonMessage | null = null;
      try {
        const candidate = JSON.parse(rawMessage) as unknown;
        if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
          throw new Error("Expected JSON object");
        }
        parsed = candidate as YjsWsJsonMessage;
      } catch {
        this.sendJsonValidationError(peer, "Invalid JSON sync message");
        return;
      }

      if (parsed.type === "sync-step-1") {
        if (!(await this.ensurePeerCanRead(peer, room))) return;
        let sv: Uint8Array | undefined;
        if (parsed.stateVectorBase64 !== undefined) {
          const decodedSv = decodeStrictBase64(parsed.stateVectorBase64, { allowEmpty: true });
          if (decodedSv === null) {
            this.sendJsonValidationError(peer, "Malformed base64 state vector");
            return;
          }
          sv = decodedSv.length > 0 ? decodedSv : undefined;
        }
        try {
          const diff = Y.encodeStateAsUpdate(room.ydoc, sv);
          peer.sendText(
            JSON.stringify({
              type: "sync-step-2",
              updateBase64: Buffer.from(diff.buffer, diff.byteOffset, diff.byteLength).toString(
                "base64",
              ),
            } satisfies YjsWsJsonMessage),
          );
        } catch {
          this.sendJsonValidationError(peer, "Malformed Yjs state vector");
        }
        return;
      }

      if (parsed.type === "update" || parsed.type === "sync-step-2") {
        if (!(await this.ensurePeerCanWrite(peer, room))) return;
        const decodedUpdate = decodeStrictBase64(parsed.updateBase64);
        if (!decodedUpdate) {
          this.sendJsonValidationError(peer, "Malformed base64 Yjs update");
          return;
        }
        try {
          Y.applyUpdate(room.ydoc, decodedUpdate, peer.peerId);
        } catch {
          this.sendJsonValidationError(peer, "Malformed Yjs update payload");
          return;
        }
        await (this.roomBroadcastQueues.get(room) ?? Promise.resolve());
        return;
      }

      this.sendJsonValidationError(peer, "Unsupported JSON sync message type");
      return;
    }

    const bytes = rawMessage instanceof Uint8Array ? rawMessage : new Uint8Array(rawMessage);
    const decoded = decodeYjsSyncMessage(bytes);
    if (!decoded) {
      this.sendBinaryValidationError(peer, "Malformed binary Yjs frame");
      return;
    }

    if (decoded.msgType === YJS_MSG_AWARENESS) {
      if (!(await this.ensurePeerCanRead(peer, room))) return;
      try {
        applyAwarenessUpdate(room.awareness, decoded.payload, peer.peerId);
      } catch {
        this.sendBinaryValidationError(peer, "Malformed Yjs awareness payload");
        return;
      }
      await (this.roomBroadcastQueues.get(room) ?? Promise.resolve());
      return;
    }

    if (decoded.msgType === YJS_MSG_SYNC_STEP_1) {
      if (!(await this.ensurePeerCanRead(peer, room))) return;
      const replyEncoder = encoding.createEncoder();
      try {
        readSyncMessage(
          decoding.createDecoder(bytes),
          replyEncoder,
          room.ydoc,
          peer.peerId,
          (err) => {
            throw err;
          },
        );
      } catch {
        this.sendBinaryValidationError(peer, "Malformed binary Yjs sync payload");
        return;
      }
      if (encoding.length(replyEncoder) > 0) {
        peer.sendBinary(encoding.toUint8Array(replyEncoder));
      }
      return;
    }

    if (decoded.msgType === YJS_MSG_SYNC_STEP_2 || decoded.msgType === YJS_MSG_UPDATE) {
      if (!(await this.ensurePeerCanWrite(peer, room))) return;
      try {
        Y.applyUpdate(room.ydoc, decoded.payload, peer.peerId);
      } catch {
        this.sendBinaryValidationError(peer, "Malformed binary Yjs sync payload");
        return;
      }
      await (this.roomBroadcastQueues.get(room) ?? Promise.resolve());
      return;
    }

    this.sendBinaryValidationError(peer, "Unsupported binary Yjs message type");
  }

  private sendJsonValidationError(peer: YjsPeerData, message: string): void {
    peer.sendText(
      JSON.stringify({
        type: "error",
        code: "VALIDATION_ERROR",
        message,
      } satisfies YjsWsJsonMessage),
    );
  }

  private sendBinaryValidationError(peer: YjsPeerData, message: string): void {
    const payload = JSON.stringify({
      type: "error",
      code: "VALIDATION_ERROR",
      message,
    } satisfies YjsWsJsonMessage);
    peer.sendBinary(encodeYjsSyncMessage(YJS_MSG_ERROR, new TextEncoder().encode(payload)));
  }

  private async evictRevokedPeer(room: YjsRoom, peer: YjsPeerData, reason: string): Promise<void> {
    if (room.peers.get(peer.peerId) !== peer) {
      return;
    }
    room.peers.delete(peer.peerId);
    if (peer.awarenessClientIds.size > 0) {
      removeAwarenessStates(
        room.awareness,
        [...peer.awarenessClientIds],
        PEER_CLOSE_ORIGIN,
      );
      peer.awarenessClientIds.clear();
    }
    peer.close(4001, reason);

    const key = `${room.workspaceId}:${room.documentId}`;
    if (room.peers.size === 0 && !room.closing && this.rooms.get(key) === room) {
      await this.flushRoom(room);
      if (room.peers.size === 0 && !room.closing && this.rooms.get(key) === room) {
        this.destroyRoom(key, room);
      }
    }
  }

  private async ensurePeerCanRead(peer: YjsPeerData, room: YjsRoom): Promise<boolean> {
    const authz = await this.authorizeDocumentAccess(peer.principal, peer.documentId, "read");
    if (!authz.allowed) {
      await this.evictRevokedPeer(room, peer, "Access revoked");
      return false;
    }
    return true;
  }

  private async ensurePeerCanWrite(peer: YjsPeerData, room: YjsRoom): Promise<boolean> {
    const authz = await this.authorizeDocumentAccess(peer.principal, peer.documentId, "write");
    if (!authz.allowed) {
      if (!authz.scope || !authz.doc) {
        await this.evictRevokedPeer(room, peer, "Access revoked");
        return false;
      }
      const readAuthz = await this.authorizeDocumentAccess(
        peer.principal,
        peer.documentId,
        "read",
      );
      if (!readAuthz.allowed) {
        await this.evictRevokedPeer(room, peer, "Access revoked");
        return false;
      }
      peer.sendText(
        JSON.stringify({
          type: "error",
          code: "FORBIDDEN",
          message: authz.reason ?? "Write permission is required to mutate document",
        } satisfies YjsWsJsonMessage),
      );
      return false;
    }
    return true;
  }

  private destroyRoom(key: string, room: YjsRoom): void {
    this.clearRoomTimers(room);
    if (!room.destroyed) {
      room.destroyed = true;
      room.awareness.destroy();
      room.ydoc.destroy();
    }
    this.rooms.delete(key);
    if (this.rooms.size === 0) {
      this.stopRevalidationTimer();
    }
  }

  async handlePeerClose(
    peer: Pick<YjsPeerData, "peerId" | "documentId" | "principal">,
  ): Promise<void> {
    const key = `${peer.principal.workspaceId}:${peer.documentId}`;
    const room = this.rooms.get(key);
    if (!room) return;

    const fullPeer = room.peers.get(peer.peerId);
    room.peers.delete(peer.peerId);
    if (fullPeer && fullPeer.awarenessClientIds.size > 0) {
      removeAwarenessStates(
        room.awareness,
        [...fullPeer.awarenessClientIds],
        PEER_CLOSE_ORIGIN,
      );
    }

    if (room.peers.size === 0) {
      await this.flushRoom(room);
      if (room.peers.size === 0 && !room.closing && this.rooms.get(key) === room) {
        this.destroyRoom(key, room);
      }
    }
  }

  flushAllRooms(): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const room of this.rooms.values()) {
      pending.push(this.flushRoom(room));
    }
    return Promise.all(pending).then(() => undefined);
  }

  close(): Promise<void> {
    this.closed = true;
    this.stopRevalidationTimer();
    const unsubs = yjsPublishUnsubscribers.get(this);
    if (unsubs) {
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // Ignore unsubscribe errors on shutdown
        }
      }
      unsubs.clear();
    }
    const entries = [...this.rooms.entries()];
    this.rooms.clear();
    const pending: Promise<void>[] = [];
    for (const [key, room] of entries) {
      room.closing = true;
      this.clearRoomTimers(room);
      pending.push(
        this.flushRoom(room).finally(() => {
          this.destroyRoom(key, room);
        }),
      );
    }
    return Promise.all(pending).then(() => undefined);
  }

  async connectProgrammaticPeer(
    principal: Principal,
    documentId: DocumentId,
    handlers: {
      readonly onBinary: (bytes: Uint8Array) => void;
      readonly onText: (text: string) => void;
      readonly onClose?: ((code?: number, reason?: string) => void) | undefined;
    },
  ): Promise<{
    readonly peerId: string;
    send: (msg: string | Uint8Array) => Promise<void>;
    close: () => void;
  }> {
    const authz = await this.authorizeDocumentAccess(principal, documentId, "read");
    if (!authz.doc) throw new Error(authz.reason ?? "Document not found");
    if (!authz.allowed) throw new Error(authz.reason ?? "FORBIDDEN");

    const peerId = `peer_${crypto.randomUUID()}`;
    const peer: YjsPeerData = {
      peerId,
      documentId,
      principal,
      sendBinary: handlers.onBinary,
      sendText: handlers.onText,
      awarenessClientIds: new Set<number>(),
      close: (code, reason) => {
        void this.handlePeerClose(peer);
        handlers.onClose?.(code, reason);
      },
    };
    await this.handlePeerOpen(peer);

    return {
      peerId,
      send: (msg) => this.handlePeerMessage(peer, msg),
      close: () => {
        void this.handlePeerClose(peer);
      },
    };
  }

  createBunWebSocketHandlers() {
    const activePeers = new Map<string, YjsPeerData>();

    return {
      open: async (ws: YjsWebSocketSocket) => {
        const peer: YjsPeerData = {
          peerId: ws.data.peerId,
          documentId: ws.data.documentId,
          principal: ws.data.principal,
          awarenessClientIds: new Set<number>(),
          sendBinary: (bytes) => {
            ws.send(bytes);
          },
          sendText: (text) => {
            ws.send(text);
          },
          close: (code, reason) => {
            ws.close(code, reason);
          },
        };
        activePeers.set(ws.data.peerId, peer);
        await this.handlePeerOpen(peer);
      },
      message: async (ws: YjsWebSocketSocket, message: string | Uint8Array | ArrayBuffer) => {
        const peer = activePeers.get(ws.data.peerId);
        if (!peer) return;
        await this.handlePeerMessage(peer, message);
      },
      close: (ws: YjsWebSocketSocket) => {
        const peer = activePeers.get(ws.data.peerId);
        if (peer) {
          activePeers.delete(ws.data.peerId);
          void this.handlePeerClose(peer);
        } else {
          void this.handlePeerClose(ws.data);
        }
      },
    };
  }
}
