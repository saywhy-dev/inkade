import { Awareness, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import * as Y from "yjs";
import type { DocumentId, WorkspaceId } from "@inkade/core";
import type { YjsStateRepo } from "@inkade/db";
import type { ServerLogger } from "../logger.ts";
import type { Principal } from "../types.ts";
import {
  DB_BOOTSTRAP_ORIGIN,
  encodeYjsSyncMessage,
  PEER_CLOSE_ORIGIN,
  YJS_MSG_AWARENESS,
} from "./yjs-protocol.ts";

const DEFAULT_PERSIST_DEBOUNCE_MS = 500;
const DEFAULT_PERSIST_MAX_WAIT_MS = 3_000;
const MAX_PERSIST_RETRY_DELAY_MS = 30_000;

export type YjsRoomLifecycle = "active" | "closing" | "destroyed";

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
  lifecycle: YjsRoomLifecycle;
  dirty: boolean;
  persistFailures: number;
  pendingFlush: Promise<void> | null;
  persistCount: number;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  maxWaitTimer: ReturnType<typeof setTimeout> | null;
}

export interface YjsRoomStoreDeps {
  readonly yjsStateRepo: YjsStateRepo;
  readonly logger?: ServerLogger | undefined;
  readonly persistDebounceMs?: number | undefined;
  readonly persistMaxWaitMs?: number | undefined;
  readonly onUpdateBroadcast: (room: YjsRoom, update: Uint8Array, originPeerId?: string) => Promise<void>;
  readonly onAwarenessBroadcast: (room: YjsRoom, frame: Uint8Array, originPeerId?: string) => Promise<void>;
  readonly onAllRoomsEmptied?: (() => void) | undefined;
}

export function roomKeyOf(workspaceId: WorkspaceId, documentId: DocumentId): string {
  return `${workspaceId}:${documentId}`;
}

export class YjsRoomStore {
  private readonly rooms = new Map<string, YjsRoom>();
  private readonly roomLoadPromises = new Map<string, Promise<YjsRoom>>();
  private readonly roomBroadcastQueues = new WeakMap<YjsRoom, Promise<void>>();
  private readonly persistDebounceMs: number;
  private readonly persistMaxWaitMs: number;

  constructor(private readonly deps: YjsRoomStoreDeps) {
    this.persistDebounceMs = deps.persistDebounceMs ?? DEFAULT_PERSIST_DEBOUNCE_MS;
    this.persistMaxWaitMs = deps.persistMaxWaitMs ?? DEFAULT_PERSIST_MAX_WAIT_MS;
  }

  getRoom(workspaceId: WorkspaceId, documentId: DocumentId): YjsRoom | undefined {
    return this.rooms.get(roomKeyOf(workspaceId, documentId));
  }

  getActiveRoomCount(): number {
    return this.rooms.size;
  }

  values(): IterableIterator<YjsRoom> {
    return this.rooms.values();
  }

  getPendingBroadcastQueue(room: YjsRoom): Promise<void> | undefined {
    return this.roomBroadcastQueues.get(room);
  }

  enqueueRoomBroadcast(room: YjsRoom, task: () => Promise<void>): Promise<void> {
    const prev = this.roomBroadcastQueues.get(room) ?? Promise.resolve();
    const next = prev
      .catch(() => { /* keep persistence chain alive after prior flush failure */ })
      .then(async () => {
        if (room.lifecycle !== "active") return;
        await task();
      });
    this.roomBroadcastQueues.set(room, next);
    return next;
  }

  async getOrLoadRoom(workspaceId: WorkspaceId, documentId: DocumentId): Promise<YjsRoom> {
    const key = roomKeyOf(workspaceId, documentId);
    const existing = this.rooms.get(key);
    if (existing) return existing;

    const inflight = this.roomLoadPromises.get(key);
    if (inflight) return inflight;

    const loader = (async (): Promise<YjsRoom> => {
      const ydoc = new Y.Doc();
      const savedBase64 = await this.deps.yjsStateRepo.getDocumentYjsState(workspaceId, documentId);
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
        lifecycle: "active",
        dirty: false,
        persistFailures: 0,
        pendingFlush: null,
        persistCount: 0,
        debounceTimer: null,
        maxWaitTimer: null,
      };

      ydoc.on("update", (update: Uint8Array, origin: unknown) => {
        if (room.lifecycle === "destroyed" || origin === DB_BOOTSTRAP_ORIGIN) return;
        this.schedulePersistRoom(room);
        const originPeerId = typeof origin === "string" ? origin : undefined;
        void this.enqueueRoomBroadcast(room, () =>
          this.deps.onUpdateBroadcast(room, update, originPeerId),
        );
      });

      awareness.on(
        "update",
        (changes: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
          if (room.lifecycle === "destroyed") return;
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
          const frame = encodeYjsSyncMessage(YJS_MSG_AWARENESS, encodeAwarenessUpdate(awareness, changedClients));
          void this.enqueueRoomBroadcast(room, () =>
            this.deps.onAwarenessBroadcast(room, frame, originPeerId),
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

  clearRoomTimers(room: YjsRoom): void {
    if (room.debounceTimer !== null) {
      clearTimeout(room.debounceTimer);
      room.debounceTimer = null;
    }
    if (room.maxWaitTimer !== null) {
      clearTimeout(room.maxWaitTimer);
      room.maxWaitTimer = null;
    }
  }

  schedulePersistRoom(room: YjsRoom, delayOverrideMs?: number): void {
    if (room.lifecycle !== "active") return;
    room.dirty = true;
    if (room.debounceTimer !== null) {
      clearTimeout(room.debounceTimer);
    }
    const debounceMs = delayOverrideMs ?? this.persistDebounceMs;
    room.debounceTimer = setTimeout(() => {
      void this.flushRoom(room);
    }, debounceMs);

    if (room.maxWaitTimer === null) {
      room.maxWaitTimer = setTimeout(() => {
        void this.flushRoom(room);
      }, Math.max(this.persistMaxWaitMs, debounceMs));
    }
  }

  flushRoom(room: YjsRoom): Promise<void> {
    this.clearRoomTimers(room);
    if (room.lifecycle === "destroyed") return Promise.resolve();
    const previous = room.pendingFlush;
    if (!room.dirty) return previous ?? Promise.resolve();

    const flushLoop = async (waitFirst: Promise<void> | null): Promise<void> => {
      if (waitFirst) await waitFirst;
      while (room.dirty && room.lifecycle !== "destroyed") {
        room.dirty = false;
        room.persistCount++;
        const state = Y.encodeStateAsUpdate(room.ydoc);
        const stateBase64 = Buffer.from(state.buffer, state.byteOffset, state.byteLength).toString("base64");
        try {
          await this.deps.yjsStateRepo.upsertDocumentYjsState(room.workspaceId, room.documentId, stateBase64);
          room.persistFailures = 0;
        } catch (err) {
          room.dirty = true;
          room.persistFailures++;
          this.deps.logger?.error(
            { err, documentId: room.documentId, attempt: room.persistFailures },
            "Failed to persist Yjs room; scheduling retry",
          );
          if (room.lifecycle === "active") {
            const backoffMs = Math.min(
              this.persistDebounceMs * 2 ** Math.min(room.persistFailures - 1, 6),
              MAX_PERSIST_RETRY_DELAY_MS,
            );
            this.schedulePersistRoom(room, backoffMs);
          }
          break;
        }
      }
    };

    const runFlush = flushLoop(previous).finally(() => {
      if (room.pendingFlush === runFlush) room.pendingFlush = null;
    });
    room.pendingFlush = runFlush;
    return runFlush;
  }

  destroyRoom(key: string, room: YjsRoom): void {
    this.clearRoomTimers(room);
    if (room.lifecycle !== "destroyed") {
      room.lifecycle = "destroyed";
      room.awareness.destroy();
      room.ydoc.destroy();
    }
    this.rooms.delete(key);
    if (this.rooms.size === 0) {
      this.deps.onAllRoomsEmptied?.();
    }
  }

  async cleanupIfEmpty(room: YjsRoom, options?: { readonly flushFirst?: boolean | undefined }): Promise<void> {
    const key = roomKeyOf(room.workspaceId, room.documentId);
    if (room.peers.size > 0 || room.lifecycle !== "active" || this.rooms.get(key) !== room) return;
    if (options?.flushFirst) {
      await this.flushRoom(room);
      if (room.peers.size > 0 || room.lifecycle !== "active" || this.rooms.get(key) !== room) return;
    }
    this.destroyRoom(key, room);
  }

  async detachPeer(
    room: YjsRoom,
    peerId: string,
    options?: {
      readonly expectedPeer?: YjsPeerData | undefined;
      readonly closePeer?: { readonly code: number; readonly reason: string } | undefined;
      readonly flushIfEmpty?: boolean | undefined;
    },
  ): Promise<void> {
    const current = room.peers.get(peerId);
    if (options?.expectedPeer && current !== options.expectedPeer) return;
    room.peers.delete(peerId);
    if (current && current.awarenessClientIds.size > 0) {
      removeAwarenessStates(room.awareness, [...current.awarenessClientIds], PEER_CLOSE_ORIGIN);
      current.awarenessClientIds.clear();
    }
    if (options?.closePeer && current) {
      current.close(options.closePeer.code, options.closePeer.reason);
    }
    await this.cleanupIfEmpty(room, { flushFirst: options?.flushIfEmpty });
  }

  flushAllRooms(): Promise<void> {
    return Promise.all([...this.rooms.values()].map((room) => this.flushRoom(room))).then(() => undefined);
  }

  closeAllRooms(): Promise<void> {
    const entries = [...this.rooms.entries()];
    this.rooms.clear();
    return Promise.all(
      entries.map(([key, room]) => {
        room.lifecycle = "closing";
        this.clearRoomTimers(room);
        return this.flushRoom(room).finally(() => this.destroyRoom(key, room));
      }),
    ).then(() => undefined);
  }
}
