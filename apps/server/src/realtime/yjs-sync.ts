import * as encoding from "lib0/encoding";
import { writeUpdate } from "y-protocols/sync";
import { asApiTokenId, type ApiTokenId, type DocumentId, type WorkspaceId } from "@inkade/core";
import type { DocumentRepo, SpaceRepo, TokenRuleRepo, YjsStateRepo } from "@inkade/db";
import type { PrincipalResolverDeps } from "../auth/principal.ts";
import type { ServerLogger } from "../logger.ts";
import type { Principal } from "../types.ts";
import type { SseHub } from "./sse-hub.ts";
import { YjsAuthzService } from "./yjs-authz.ts";
import {
  decodeYjsSyncMessage, dispatchYjsPeerMessage, encodeYjsErrorJson, encodeYjsJsonUpdate,
  encodeYjsSyncMessage, MAX_YJS_WS_PAYLOAD_BYTES, parseSyncRouteDocumentId, sendInitialYjsSyncFrames,
  YJS_MSG_AWARENESS, YJS_MSG_ERROR, YJS_MSG_SYNC_STEP_1, YJS_MSG_SYNC_STEP_2, YJS_MSG_UPDATE,
  yjsWsJsonMessageSchema,
  type BunWebSocketUpgradeServer, type SyncTicketRecord, type YjsSyncTicketResult,
  type YjsUpgradeAuditEvent, type YjsWebSocketSocket, type YjsWsJsonMessage, type YjsWsSocketData,
} from "./yjs-protocol.ts";
import { YjsRoomStore, type YjsPeerData, type YjsRoom, type YjsRoomLifecycle } from "./yjs-room-store.ts";

export {
  YJS_MSG_SYNC_STEP_1, YJS_MSG_SYNC_STEP_2, YJS_MSG_UPDATE, YJS_MSG_AWARENESS, YJS_MSG_ERROR,
  encodeYjsSyncMessage, decodeYjsSyncMessage, parseSyncRouteDocumentId, yjsWsJsonMessageSchema,
  type YjsWsJsonMessage, type BunWebSocketUpgradeServer, type SyncTicketRecord,
  type YjsSyncTicketResult, type YjsUpgradeAuditEvent, type YjsWebSocketSocket,
  type YjsWsSocketData, type YjsPeerData, type YjsRoom, type YjsRoomLifecycle,
};

const DEFAULT_REVALIDATION_INTERVAL_MS = 30_000;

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

export class YjsSyncHub {
  private readonly authz: YjsAuthzService;
  private readonly roomStore: YjsRoomStore;
  private readonly revalidationIntervalMs: number;
  private revalidationTimer: ReturnType<typeof setInterval> | null = null;
  private revalidationInFlight = false;
  private closed = false;

  constructor(deps: YjsSyncHubDeps) {
    this.revalidationIntervalMs = Math.max(10, deps.revalidationIntervalMs ?? DEFAULT_REVALIDATION_INTERVAL_MS);
    this.authz = new YjsAuthzService(deps);
    this.roomStore = new YjsRoomStore({
      yjsStateRepo: deps.yjsStateRepo,
      logger: deps.logger,
      persistDebounceMs: deps.persistDebounceMs,
      persistMaxWaitMs: deps.persistMaxWaitMs,
      onUpdateBroadcast: (room, update, originPeerId) => this.broadcastAuthorizedUpdate(room, update, originPeerId),
      onAwarenessBroadcast: (room, frame, originPeerId) =>
        this.broadcastToAuthorizedPeers(room, originPeerId, (peer) => peer.sendBinary(frame)),
      onAllRoomsEmptied: () => this.stopRevalidationTimer(),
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

  observeSseEvents(sseHub: Pick<SseHub, "onPublish">): () => void {
    return sseHub.onPublish((envelope) => {
      if (envelope.type === "entity.changed") {
        if (envelope.payload.entity === "token" && envelope.payload.entityId) {
          void this.revalidatePeers(asApiTokenId(envelope.payload.entityId));
        } else if (envelope.payload.entity === "document" && envelope.documentId) {
          void this.revalidateDocumentPeers(envelope.workspaceId, envelope.documentId);
        } else if (envelope.payload.entity === "space") {
          void this.revalidatePeers();
        }
      } else if (envelope.type === "audit.rolled_back" && envelope.documentId) {
        void this.revalidateDocumentPeers(envelope.workspaceId, envelope.documentId);
      } else if (envelope.type === "audit.batch_rolled_back") {
        void this.revalidatePeers();
      }
    });
  }

  issueSyncTicket(principal: Principal, documentId: DocumentId): Promise<YjsSyncTicketResult> {
    return this.authz.issueSyncTicket(principal, documentId);
  }

  private async revalidateRoomPeers(room: YjsRoom, filterTokenId?: ApiTokenId): Promise<void> {
    if (room.lifecycle !== "active") return;
    await this.authz.revalidatePeerAccess(
      [...room.peers.values()],
      (peer) => this.evictRevokedPeer(room, peer, "Access revoked"),
      filterTokenId,
    );
  }

  async revalidatePeers(filterTokenId?: ApiTokenId): Promise<void> {
    for (const room of [...this.roomStore.values()]) await this.revalidateRoomPeers(room, filterTokenId);
  }

  async revalidateDocumentPeers(workspaceId: WorkspaceId, documentId: DocumentId): Promise<void> {
    const room = this.roomStore.getRoom(workspaceId, documentId);
    if (room) await this.revalidateRoomPeers(room);
  }

  getRoom(workspaceId: WorkspaceId, documentId: DocumentId): YjsRoom | undefined {
    return this.roomStore.getRoom(workspaceId, documentId);
  }

  getActiveRoomCount(): number {
    return this.roomStore.getActiveRoomCount();
  }

  flushRoom(room: YjsRoom): Promise<void> {
    return this.roomStore.flushRoom(room);
  }

  flushAllRooms(): Promise<void> {
    return this.roomStore.flushAllRooms();
  }

  private async broadcastToAuthorizedPeers(
    room: YjsRoom,
    originPeerId: string | undefined,
    sendToPeer: (peer: YjsPeerData) => void,
  ): Promise<void> {
    const candidates = [...room.peers.values()].filter((p) => p.peerId !== originPeerId);
    if (candidates.length === 0) return;
    await this.authz.filterAuthorizedBroadcastPeers(
      room.workspaceId,
      room.documentId,
      candidates,
      (peer) => room.lifecycle === "active" && room.peers.get(peer.peerId) === peer,
      (peer) => this.evictRevokedPeer(room, peer, "Access revoked"),
      (peer) => {
        try {
          sendToPeer(peer);
        } catch {
          // Ignore send failures on closing sockets
        }
      },
    );
  }

  private async broadcastAuthorizedUpdate(room: YjsRoom, update: Uint8Array, originPeerId?: string): Promise<void> {
    const enc = encoding.createEncoder();
    writeUpdate(enc, update);
    const binFrame = encoding.toUint8Array(enc);
    let jsonFrame: string | null = null;
    await this.broadcastToAuthorizedPeers(room, originPeerId, (peer) => {
      if (peer.prefersJson) {
        jsonFrame ??= encodeYjsJsonUpdate("update", update);
        peer.sendText(jsonFrame);
      } else {
        peer.sendBinary(binFrame);
      }
    });
  }

  handleHttpUpgrade(req: Request, server?: BunWebSocketUpgradeServer): Promise<Response | undefined> {
    return this.authz.handleHttpUpgrade(req, server);
  }

  async handlePeerOpen(peer: YjsPeerData): Promise<void> {
    if (this.closed) {
      peer.close(1001, "Server closing");
      return;
    }
    const room = await this.roomStore.getOrLoadRoom(peer.principal.workspaceId, peer.documentId);
    if (this.closed || room.lifecycle !== "active") {
      peer.close(1001, "Server closing");
      return;
    }
    const recheck = await this.authz.authorizeDocumentAccess(peer.principal, peer.documentId, "read");
    if (!recheck.allowed) {
      peer.close(4001, "Access revoked");
      await this.roomStore.cleanupIfEmpty(room);
      return;
    }
    room.peers.set(peer.peerId, peer);
    this.ensureRevalidationTimer();
    sendInitialYjsSyncFrames(peer, room.ydoc, room.awareness);
  }

  async handlePeerMessage(peer: YjsPeerData, rawMessage: string | Uint8Array | ArrayBuffer): Promise<void> {
    const room = this.roomStore.getRoom(peer.principal.workspaceId, peer.documentId);
    if (!room || room.lifecycle !== "active" || room.peers.get(peer.peerId) !== peer) return;

    await dispatchYjsPeerMessage(
      {
        peerId: peer.peerId,
        ydoc: room.ydoc,
        awareness: room.awareness,
        sendBinary: peer.sendBinary,
        sendText: peer.sendText,
        ensureCanRead: () => this.ensurePeerCanRead(peer, room),
        ensureCanWrite: () => this.ensurePeerCanWrite(peer, room),
        awaitBroadcast: () => this.roomStore.getPendingBroadcastQueue(room) ?? Promise.resolve(),
        markPrefersJson: () => {
          peer.prefersJson = true;
        },
      },
      rawMessage,
    );
  }

  private evictRevokedPeer(room: YjsRoom, peer: YjsPeerData, reason: string): Promise<void> {
    return this.roomStore.detachPeer(room, peer.peerId, {
      expectedPeer: peer,
      closePeer: { code: 4001, reason },
      flushIfEmpty: true,
    });
  }

  private async ensurePeerCanRead(peer: YjsPeerData, room: YjsRoom): Promise<boolean> {
    const authz = await this.authz.authorizeDocumentAccess(peer.principal, peer.documentId, "read");
    if (authz.allowed) return true;
    await this.evictRevokedPeer(room, peer, "Access revoked");
    return false;
  }

  private async ensurePeerCanWrite(peer: YjsPeerData, room: YjsRoom): Promise<boolean> {
    const authz = await this.authz.authorizeDocumentAccess(peer.principal, peer.documentId, "write");
    if (authz.allowed) return true;
    if (!authz.scope || !authz.doc || !this.authz.evaluateReadAccessInMemory(authz.scope, authz.doc, authz.allSpaces)) {
      await this.evictRevokedPeer(room, peer, "Access revoked");
      return false;
    }
    peer.sendText(encodeYjsErrorJson("FORBIDDEN", authz.reason ?? "Write permission is required to mutate document"));
    return false;
  }

  async handlePeerClose(peer: Pick<YjsPeerData, "peerId" | "documentId" | "principal">): Promise<void> {
    const room = this.roomStore.getRoom(peer.principal.workspaceId, peer.documentId);
    if (room) await this.roomStore.detachPeer(room, peer.peerId, { flushIfEmpty: true });
  }

  close(): Promise<void> {
    this.closed = true;
    this.stopRevalidationTimer();
    return this.roomStore.closeAllRooms();
  }

  async connectProgrammaticPeer(
    principal: Principal,
    documentId: DocumentId,
    handlers: {
      readonly onBinary: (bytes: Uint8Array) => void;
      readonly onText: (text: string) => void;
      readonly onClose?: ((code?: number, reason?: string) => void) | undefined;
    },
  ): Promise<{ readonly peerId: string; send: (msg: string | Uint8Array) => Promise<void>; close: () => void }> {
    const authz = await this.authz.authorizeDocumentAccess(principal, documentId, "read");
    if (!authz.doc) throw new Error(authz.reason ?? "Document not found");
    if (!authz.allowed) throw new Error(authz.reason ?? "FORBIDDEN");

    const peerId = `peer_${crypto.randomUUID()}`;
    const peer: YjsPeerData = {
      peerId, documentId, principal,
      sendBinary: handlers.onBinary, sendText: handlers.onText,
      awarenessClientIds: new Set<number>(),
      close: (code, reason) => {
        void this.handlePeerClose(peer);
        handlers.onClose?.(code, reason);
      },
    };
    await this.handlePeerOpen(peer);
    return { peerId, send: (msg) => this.handlePeerMessage(peer, msg), close: () => { void this.handlePeerClose(peer); } };
  }

  createBunWebSocketHandlers() {
    const activePeers = new Map<string, YjsPeerData>();
    return {
      maxPayloadLength: MAX_YJS_WS_PAYLOAD_BYTES,
      open: async (ws: YjsWebSocketSocket) => {
        const peer: YjsPeerData = {
          peerId: ws.data.peerId, documentId: ws.data.documentId, principal: ws.data.principal,
          awarenessClientIds: new Set<number>(),
          sendBinary: (bytes) => ws.send(bytes), sendText: (text) => ws.send(text),
          close: (code, reason) => ws.close(code, reason),
        };
        activePeers.set(ws.data.peerId, peer);
        await this.handlePeerOpen(peer);
      },
      message: async (ws: YjsWebSocketSocket, message: string | Uint8Array | ArrayBuffer) => {
        const peer = activePeers.get(ws.data.peerId);
        if (peer) await this.handlePeerMessage(peer, message);
      },
      close: (ws: YjsWebSocketSocket) => {
        const peer = activePeers.get(ws.data.peerId);
        activePeers.delete(ws.data.peerId);
        void this.handlePeerClose(peer ?? ws.data);
      },
    };
  }
}
