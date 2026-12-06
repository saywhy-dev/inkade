import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { IndexeddbPersistence } from "y-indexeddb";
import * as ySyncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import type { DocumentId } from "@inkade/core";
import {
  computeExponentialBackoffMs,
  normalizeBaseUrl,
  parseApiErrorFromResponse,
  type FetchCredentials,
  type FetchLike,
} from "./http-transport.ts";

export const YJS_SYNC_MSG_STEP_1 = ySyncProtocol.messageYjsSyncStep1;
export const YJS_SYNC_MSG_STEP_2 = ySyncProtocol.messageYjsSyncStep2;
export const YJS_SYNC_MSG_UPDATE = ySyncProtocol.messageYjsUpdate;
export const YJS_SYNC_MSG_AWARENESS = 3;

export type YjsSyncConnectionStatus = "disconnected" | "connecting" | "connected" | "offline";

export interface YjsDocumentSyncClientOptions {
  readonly docId: DocumentId;
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly credentials?: FetchCredentials | undefined;
  readonly fetch?: FetchLike | typeof fetch | undefined;
  readonly ydoc?: Y.Doc | undefined;
  readonly enableIndexedDb?: boolean | undefined;
  readonly indexedDbPrefix?: string | undefined;
  readonly WebSocketImpl?: typeof WebSocket | undefined;
  readonly initialRetryDelayMs?: number | undefined;
  readonly maxRetryDelayMs?: number | undefined;
  readonly onSync?: (() => void) | undefined;
  readonly onError?: ((err: { readonly code: string; readonly message: string }) => void) | undefined;
}

const REMOTE_YJS_ORIGIN = "inkade-yjs-remote";

function encodeSyncStep1(doc: Y.Doc): Uint8Array {
  const encoder = encoding.createEncoder();
  ySyncProtocol.writeSyncStep1(encoder, doc);
  return encoding.toUint8Array(encoder);
}

function encodeSyncUpdate(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  ySyncProtocol.writeUpdate(encoder, update);
  return encoding.toUint8Array(encoder);
}

function toHttpBaseUrl(baseUrl: string): string {
  const cleanBase = normalizeBaseUrl(baseUrl);
  if (cleanBase.startsWith("wss://")) return `https://${cleanBase.slice("wss://".length)}`;
  if (cleanBase.startsWith("ws://")) return `http://${cleanBase.slice("ws://".length)}`;
  return cleanBase;
}

function toWebSocketSyncUrl(baseUrl: string, docId: DocumentId, ticket: string): string {
  const cleanBase = normalizeBaseUrl(baseUrl);
  const wsBase = cleanBase.startsWith("https://")
    ? `wss://${cleanBase.slice("https://".length)}`
    : cleanBase.startsWith("http://")
      ? `ws://${cleanBase.slice("http://".length)}`
      : cleanBase;
  return `${wsBase}/api/v1/sync/${encodeURIComponent(docId)}?ticket=${encodeURIComponent(ticket)}`;
}

/**
 * Stateful Yjs collaborative WebSocket & IndexedDB persistence sync client (`@inkade/sdk/sync` only).
 */
export class YjsDocumentSyncClient {
  readonly docId: DocumentId;
  readonly ydoc: Y.Doc;
  private readonly baseUrl: string | undefined;
  private readonly token: string | undefined;
  private readonly credentials: FetchCredentials | undefined;
  private readonly fetchFn: FetchLike;
  private readonly enableIndexedDb: boolean;
  private readonly indexedDbPrefix: string;
  private readonly WebSocketImpl: typeof WebSocket | undefined;
  private readonly initialRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly onSyncCallback: (() => void) | undefined;
  private readonly onErrorCallback:
    | ((err: { readonly code: string; readonly message: string }) => void)
    | undefined;

  private status: YjsSyncConnectionStatus = "disconnected";
  private syncedState = false;
  private closed = false;
  private attempt = 0;
  private ws: WebSocket | null = null;
  private idbPersistence: IndexeddbPersistence | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly statusListeners = new Set<(status: YjsSyncConnectionStatus) => void>();

  private readonly handleDocUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === REMOTE_YJS_ORIGIN) return;
    if (this.ws && this.ws.readyState === 1) {
      this.ws.send(encodeSyncUpdate(update));
    }
  };

  constructor(options: YjsDocumentSyncClientOptions) {
    this.docId = options.docId;
    this.ydoc = options.ydoc ?? new Y.Doc();
    this.baseUrl = options.baseUrl ? normalizeBaseUrl(options.baseUrl) : undefined;
    this.token = options.token;
    this.credentials = options.credentials;
    this.fetchFn =
      options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.enableIndexedDb = options.enableIndexedDb ?? true;
    this.indexedDbPrefix = options.indexedDbPrefix ?? "inkade-yjs:";
    this.WebSocketImpl = options.WebSocketImpl ?? globalThis.WebSocket;
    this.initialRetryDelayMs = options.initialRetryDelayMs ?? 250;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 10_000;
    this.onSyncCallback = options.onSync;
    this.onErrorCallback = options.onError;

    this.ydoc.on("update", this.handleDocUpdate);
  }

  get synced(): boolean {
    return this.syncedState;
  }

  getStatus(): YjsSyncConnectionStatus {
    return this.status;
  }

  subscribeStatus(listener: (status: YjsSyncConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  private setStatus(next: YjsSyncConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const listener of this.statusListeners) {
      listener(next);
    }
  }

  async connect(): Promise<void> {
    this.closed = false;

    if (this.enableIndexedDb && typeof globalThis.indexedDB !== "undefined" && !this.idbPersistence) {
      this.idbPersistence = new IndexeddbPersistence(
        `${this.indexedDbPrefix}${this.docId}`,
        this.ydoc,
      );
      await this.idbPersistence.whenSynced;
    }

    if (!this.baseUrl || !this.WebSocketImpl) {
      this.setStatus("offline");
      return;
    }

    await this.openSocket();
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer) return;
    const delay = computeExponentialBackoffMs(this.attempt + 1, {
      initialDelayMs: this.initialRetryDelayMs,
      maxDelayMs: this.maxRetryDelayMs,
    });
    this.attempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.openSocket();
    }, delay);
  }

  private async requestSyncTicket(): Promise<{
    readonly ticket: string | null;
    readonly retryable: boolean;
  }> {
    if (!this.baseUrl) return { ticket: null, retryable: false };
    const httpBase = toHttpBaseUrl(this.baseUrl);
    const headers = new Headers({ "content-type": "application/json" });
    if (this.token) {
      headers.set("authorization", `Bearer ${this.token}`);
    }
    const resolvedCredentials = this.credentials ?? (this.token ? undefined : "include");
    try {
      const response = await this.fetchFn(
        `${httpBase}/api/v1/sync/${encodeURIComponent(this.docId)}/ticket`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({}),
          ...(resolvedCredentials !== undefined ? { credentials: resolvedCredentials } : {}),
        },
      );
      if (!response.ok) {
        const apiErr = await parseApiErrorFromResponse(
          response,
          `Sync ticket request failed with status ${response.status}`,
        );
        this.onErrorCallback?.({ code: apiErr.code, message: apiErr.message });
        const permanentAuthFailure =
          response.status === 401 || response.status === 403 || response.status === 404;
        return { ticket: null, retryable: !permanentAuthFailure };
      }
      const payload = (await response.json()) as { ticket?: unknown };
      if (typeof payload.ticket !== "string" || payload.ticket.length === 0) {
        this.onErrorCallback?.({
          code: "INVALID_TICKET",
          message: "Sync ticket endpoint returned an empty ticket",
        });
        return { ticket: null, retryable: true };
      }
      return { ticket: payload.ticket, retryable: false };
    } catch (error) {
      this.onErrorCallback?.({
        code: "NETWORK_ERROR",
        message: error instanceof Error ? error.message : "Failed to request sync ticket",
      });
      return { ticket: null, retryable: true };
    }
  }

  private async openSocket(): Promise<void> {
    if (this.closed || !this.baseUrl || !this.WebSocketImpl) {
      return;
    }

    this.setStatus("connecting");
    const { ticket, retryable } = await this.requestSyncTicket();
    if (this.closed) {
      this.setStatus("disconnected");
      return;
    }
    if (!ticket) {
      this.setStatus("offline");
      if (retryable) this.scheduleReconnect();
      return;
    }

    const url = toWebSocketSyncUrl(this.baseUrl, this.docId, ticket);

    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const socket = new this.WebSocketImpl!(url);
      socket.binaryType = "arraybuffer";
      this.ws = socket;

      socket.addEventListener("open", () => {
        if (this.closed) {
          socket.close();
          finish();
          return;
        }
        this.attempt = 0;
        this.setStatus("connected");
        // Send SyncStep1 so server replies with missing updates and reconciles offline edits.
        socket.send(encodeSyncStep1(this.ydoc));
        finish();
      });

      socket.addEventListener("message", (event: MessageEvent<unknown>) => {
        const data = event.data;
        if (typeof data === "string") {
          try {
            const parsed = JSON.parse(data) as {
              type?: string;
              code?: string;
              message?: string;
            };
            if (parsed.type === "error") {
              this.onErrorCallback?.({
                code: parsed.code ?? "SYNC_ERROR",
                message: parsed.message ?? "Yjs sync error",
              });
            }
          } catch {
            // Non-JSON text frames (e.g. plain heartbeat acks) are ignored intentionally.
          }
          return;
        }

        const bytes =
          data instanceof ArrayBuffer
            ? new Uint8Array(data)
            : data instanceof Uint8Array
              ? data
              : null;
        if (!bytes) return;

        try {
          const decoder = decoding.createDecoder(bytes);
          const msgType = decoding.peekVarUint(decoder);
          if (msgType === YJS_SYNC_MSG_AWARENESS) return;
          const replyEncoder = encoding.createEncoder();
          const handledType = ySyncProtocol.readSyncMessage(
            decoder,
            replyEncoder,
            this.ydoc,
            REMOTE_YJS_ORIGIN,
          );
          if (encoding.length(replyEncoder) > 0) {
            socket.send(encoding.toUint8Array(replyEncoder));
          }
          if (
            (handledType === YJS_SYNC_MSG_STEP_2 || handledType === YJS_SYNC_MSG_UPDATE) &&
            !this.syncedState
          ) {
            this.syncedState = true;
            this.onSyncCallback?.();
          }
        } catch {
          // Malformed binary frames must not wedge the active socket loop.
        }
      });

      socket.addEventListener("error", () => {
        if (!this.closed) this.setStatus("offline");
        finish();
      });

      socket.addEventListener("close", (evt) => {
        if (this.ws === socket) this.ws = null;
        finish();
        if (this.closed) {
          this.setStatus("disconnected");
          return;
        }
        this.setStatus("offline");
        if (evt.code === 4001 || evt.code === 4003) return;
        this.scheduleReconnect();
      });
    });
  }

  async disconnect(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ydoc.off("update", this.handleDocUpdate);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // WebSocket may already be closed/closing during unmount teardown.
      }
      this.ws = null;
    }
    if (this.idbPersistence) {
      await this.idbPersistence.destroy();
      this.idbPersistence = null;
    }
    this.setStatus("disconnected");
  }
}
