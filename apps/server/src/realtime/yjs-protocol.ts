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
  return decoded ? asDocumentId(decoded) : null;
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
    const parsedResult = parseYjsWsJsonMessage(rawMessage);
    if (!parsedResult.ok) {
      target.sendText(encodeYjsErrorJson("VALIDATION_ERROR", parsedResult.message));
      return;
    }
    const parsed = parsedResult.data;
    if (parsed.type === "sync-step-1") {
      if (!(await target.ensureCanRead())) return;
      const sv = parsed.stateVectorBase64
        ? new Uint8Array(Buffer.from(parsed.stateVectorBase64, "base64"))
        : undefined;
      target.sendText(encodeYjsJsonUpdate("sync-step-2", Y.encodeStateAsUpdate(target.ydoc, sv)));
      return;
    }
    if (parsed.type === "update" || parsed.type === "sync-step-2") {
      if (!(await target.ensureCanWrite())) return;
      Y.applyUpdate(target.ydoc, new Uint8Array(Buffer.from(parsed.updateBase64, "base64")), target.peerId);
      await target.awaitBroadcast();
    }
    return;
  }

  const bytes = rawMessage instanceof Uint8Array ? rawMessage : new Uint8Array(rawMessage);
  const decoded = decodeYjsSyncMessage(bytes);
  if (!decoded) {
    target.sendText(encodeYjsErrorJson("VALIDATION_ERROR", "Malformed binary Yjs frame"));
    return;
  }
  if (decoded.msgType === YJS_MSG_AWARENESS) {
    if (!(await target.ensureCanRead())) return;
    applyAwarenessUpdate(target.awareness, decoded.payload, target.peerId);
    await target.awaitBroadcast();
    return;
  }
  if (decoded.msgType === YJS_MSG_SYNC_STEP_1) {
    if (!(await target.ensureCanRead())) return;
  } else if (decoded.msgType === YJS_MSG_SYNC_STEP_2 || decoded.msgType === YJS_MSG_UPDATE) {
    if (!(await target.ensureCanWrite())) return;
  } else {
    return;
  }

  const replyEncoder = encoding.createEncoder();
  readSyncMessage(decoding.createDecoder(bytes), replyEncoder, target.ydoc, target.peerId);
  if (encoding.length(replyEncoder) > 0) {
    target.sendBinary(encoding.toUint8Array(replyEncoder));
  }
  if (decoded.msgType === YJS_MSG_SYNC_STEP_2 || decoded.msgType === YJS_MSG_UPDATE) {
    await target.awaitBroadcast();
  }
}
