import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { applyAwarenessUpdate, encodeAwarenessUpdate, type Awareness } from "y-protocols/awareness";
import {
  messageYjsSyncStep1,
  messageYjsSyncStep2,
  messageYjsUpdate,
  readSyncMessage,
  writeSyncStep1,
  writeSyncStep2,
} from "y-protocols/sync";
import * as Y from "yjs";
import { z } from "zod";
import {
  asDocumentId,
  ID_PREFIXES,
  isPrefixedId,
  safeDecodeUriComponent,
  type ApiTokenId,
  type DocumentId,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import type { Principal } from "../types.ts";

export const YJS_MSG_SYNC_STEP_1 = messageYjsSyncStep1;
export const YJS_MSG_SYNC_STEP_2 = messageYjsSyncStep2;
export const YJS_MSG_UPDATE = messageYjsUpdate;
export const YJS_MSG_AWARENESS = 3;
export const YJS_MSG_ERROR = 4;

/** Maximum allowed size of a single binary Yjs frame or decoded update payload (2 MiB). */
export const MAX_YJS_FRAME_BYTES = 2 * 1024 * 1024;
/** Maximum allowed character length for a JSON-encoded Yjs WebSocket message (~2 MiB base64 + envelope). */
export const MAX_YJS_JSON_MESSAGE_CHARS = 3 * 1024 * 1024;
/** Transport-level Bun WebSocket maxPayloadLength cap (4 MiB). */
export const MAX_YJS_WS_PAYLOAD_BYTES = 4 * 1024 * 1024;

export const DB_BOOTSTRAP_ORIGIN = "db-bootstrap";
export const PEER_CLOSE_ORIGIN = "peer-close";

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

export interface YjsWsSocketData {
  readonly peerId: string;
  readonly documentId: DocumentId;
  readonly principal: Principal;
}

export interface BunWebSocketUpgradeServer {
  upgrade(req: Request, options?: { data?: YjsWsSocketData }): boolean;
}

export interface YjsWebSocketSocket {
  readonly data: YjsWsSocketData;
  send(data: string | Uint8Array | ArrayBuffer): unknown;
  close(code?: number, reason?: string): void;
}

export const yjsWsJsonMessageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("sync-step-1"), stateVectorBase64: z.string().optional() }),
  z.object({ type: z.literal("sync-step-2"), updateBase64: z.string() }),
  z.object({ type: z.literal("update"), updateBase64: z.string() }),
  z.object({ type: z.literal("error"), code: z.string(), message: z.string() }),
]);

export type YjsWsJsonMessage = z.infer<typeof yjsWsJsonMessageSchema>;

export function parseYjsWsJsonMessage(
  rawMessage: string,
): { readonly ok: true; readonly data: YjsWsJsonMessage } | { readonly ok: false; readonly message: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(rawMessage);
  } catch {
    return { ok: false, message: "Invalid JSON sync message" };
  }
  const parsed = yjsWsJsonMessageSchema.safeParse(raw);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, message: "Invalid Yjs sync JSON message payload" };
}

export function encodeYjsErrorJson(code: string, message: string): string {
  return JSON.stringify({ type: "error", code, message } satisfies YjsWsJsonMessage);
}

export function encodeYjsErrorBinary(code: string, message: string): Uint8Array {
  return encodeYjsSyncMessage(
    YJS_MSG_ERROR,
    new TextEncoder().encode(encodeYjsErrorJson(code, message)),
  );
}

const STRICT_BASE64_REGEX = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function decodeStrictBase64(
  value: unknown,
  options?: { readonly allowEmpty?: boolean },
): Uint8Array | null {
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

export function encodeYjsJsonUpdate(type: "sync-step-2" | "update", bytes: Uint8Array): string {
  return JSON.stringify({
    type,
    updateBase64: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"),
  } satisfies YjsWsJsonMessage);
}

export function encodeYjsSyncMessage(msgType: number, payload: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, msgType);
  encoding.writeVarUint8Array(enc, payload);
  return encoding.toUint8Array(enc);
}

export function decodeYjsSyncMessage(
  bytes: Uint8Array,
): { readonly msgType: number; readonly payload: Uint8Array } | null {
  try {
    const dec = decoding.createDecoder(bytes);
    return { msgType: decoding.readVarUint(dec), payload: decoding.readVarUint8Array(dec) };
  } catch {
    return null;
  }
}

const SYNC_ROUTE_REGEX = /^\/api\/v1\/sync\/([^/]+)$/;

export function parseSyncRouteDocumentId(pathname: string): DocumentId | null {
  const match = SYNC_ROUTE_REGEX.exec(pathname);
  if (!match?.[1]) return null;
  const decoded = safeDecodeUriComponent(match[1]).trim();
  return decoded && isPrefixedId(ID_PREFIXES.document, decoded) ? asDocumentId(decoded) : null;
}

export function sendInitialYjsSyncFrames(
  peer: { readonly sendBinary: (bytes: Uint8Array) => void },
  ydoc: Y.Doc,
  awareness: Awareness,
): void {
  const enc2 = encoding.createEncoder();
  writeSyncStep2(enc2, ydoc);
  peer.sendBinary(encoding.toUint8Array(enc2));

  const enc1 = encoding.createEncoder();
  writeSyncStep1(enc1, ydoc);
  peer.sendBinary(encoding.toUint8Array(enc1));

  const awarenessClients = Array.from(awareness.getStates().keys());
  if (awarenessClients.length > 0) {
    peer.sendBinary(encodeYjsSyncMessage(YJS_MSG_AWARENESS, encodeAwarenessUpdate(awareness, awarenessClients)));
  }
}

export interface PeerMessageDispatchTarget {
  readonly peerId: string;
  readonly ydoc: Y.Doc;
  readonly awareness: Awareness;
  readonly sendBinary: (bytes: Uint8Array) => void;
  readonly sendText: (text: string) => void;
  readonly ensureCanRead: () => Promise<boolean>;
  readonly ensureCanWrite: () => Promise<boolean>;
  readonly awaitBroadcast: () => Promise<void>;
  readonly markPrefersJson: () => void;
}

export async function dispatchYjsPeerMessage(
  target: PeerMessageDispatchTarget,
  rawMessage: string | Uint8Array | ArrayBuffer,
): Promise<void> {
  if (typeof rawMessage === "string") {
    target.markPrefersJson();
    if (rawMessage.length > MAX_YJS_JSON_MESSAGE_CHARS) {
      target.sendText(encodeYjsErrorJson("VALIDATION_ERROR", "Yjs message exceeds maximum allowed size"));
      return;
    }
    const parsedResult = parseYjsWsJsonMessage(rawMessage);
    if (!parsedResult.ok) {
      target.sendText(encodeYjsErrorJson("VALIDATION_ERROR", parsedResult.message));
      return;
    }
    const parsed = parsedResult.data;
    if (parsed.type === "sync-step-1") {
      if (!(await target.ensureCanRead())) return;
      let sv: Uint8Array | undefined;
      if (parsed.stateVectorBase64 !== undefined) {
        const decodedSv = decodeStrictBase64(parsed.stateVectorBase64, { allowEmpty: true });
        if (decodedSv === null) {
          target.sendText(encodeYjsErrorJson("VALIDATION_ERROR", "Malformed base64 state vector"));
          return;
        }
        if (decodedSv.byteLength > MAX_YJS_FRAME_BYTES) {
          target.sendText(encodeYjsErrorJson("VALIDATION_ERROR", "Yjs state vector exceeds maximum allowed size"));
          return;
        }
        sv = decodedSv.length > 0 ? decodedSv : undefined;
      }
      try {
        target.sendText(encodeYjsJsonUpdate("sync-step-2", Y.encodeStateAsUpdate(target.ydoc, sv)));
      } catch {
        target.sendText(encodeYjsErrorJson("VALIDATION_ERROR", "Malformed Yjs state vector"));
      }
      return;
    }
    if (parsed.type === "update" || parsed.type === "sync-step-2") {
      if (!(await target.ensureCanWrite())) return;
      const decodedUpdate = decodeStrictBase64(parsed.updateBase64);
      if (!decodedUpdate) {
        target.sendText(encodeYjsErrorJson("VALIDATION_ERROR", "Malformed base64 Yjs update"));
        return;
      }
      if (decodedUpdate.byteLength > MAX_YJS_FRAME_BYTES) {
        target.sendText(encodeYjsErrorJson("VALIDATION_ERROR", "Yjs update exceeds maximum allowed size"));
        return;
      }
      try {
        Y.applyUpdate(target.ydoc, decodedUpdate, target.peerId);
      } catch {
        target.sendText(encodeYjsErrorJson("VALIDATION_ERROR", "Malformed Yjs update payload"));
        return;
      }
      await target.awaitBroadcast();
      return;
    }
    target.sendText(encodeYjsErrorJson("VALIDATION_ERROR", "Unsupported JSON sync message type"));
    return;
  }

  const bytes = rawMessage instanceof Uint8Array ? rawMessage : new Uint8Array(rawMessage);
  if (bytes.byteLength > MAX_YJS_FRAME_BYTES) {
    target.sendBinary(encodeYjsErrorBinary("VALIDATION_ERROR", "Yjs frame exceeds maximum allowed size"));
    return;
  }
  const decoded = decodeYjsSyncMessage(bytes);
  if (!decoded) {
    target.sendBinary(encodeYjsErrorBinary("VALIDATION_ERROR", "Malformed binary Yjs frame"));
    return;
  }
  if (decoded.payload.byteLength > MAX_YJS_FRAME_BYTES) {
    target.sendBinary(encodeYjsErrorBinary("VALIDATION_ERROR", "Yjs payload exceeds maximum allowed size"));
    return;
  }
  if (decoded.msgType === YJS_MSG_AWARENESS) {
    if (!(await target.ensureCanRead())) return;
    try {
      applyAwarenessUpdate(target.awareness, decoded.payload, target.peerId);
    } catch {
      target.sendBinary(encodeYjsErrorBinary("VALIDATION_ERROR", "Malformed Yjs awareness payload"));
      return;
    }
    await target.awaitBroadcast();
    return;
  }
  if (decoded.msgType === YJS_MSG_SYNC_STEP_1) {
    if (!(await target.ensureCanRead())) return;
    const replyEncoder = encoding.createEncoder();
    try {
      readSyncMessage(
        decoding.createDecoder(bytes),
        replyEncoder,
        target.ydoc,
        target.peerId,
        (err) => {
          throw err;
        },
      );
    } catch {
      target.sendBinary(encodeYjsErrorBinary("VALIDATION_ERROR", "Malformed binary Yjs sync payload"));
      return;
    }
    if (encoding.length(replyEncoder) > 0) {
      target.sendBinary(encoding.toUint8Array(replyEncoder));
    }
    return;
  }
  if (decoded.msgType === YJS_MSG_SYNC_STEP_2 || decoded.msgType === YJS_MSG_UPDATE) {
    if (!(await target.ensureCanWrite())) return;
    try {
      Y.applyUpdate(target.ydoc, decoded.payload, target.peerId);
    } catch {
      target.sendBinary(encodeYjsErrorBinary("VALIDATION_ERROR", "Malformed binary Yjs sync payload"));
      return;
    }
    await target.awaitBroadcast();
    return;
  }
  target.sendBinary(encodeYjsErrorBinary("VALIDATION_ERROR", "Unsupported binary Yjs message type"));
}
