import { decodeYjsSyncMessage, encodeYjsSyncMessage, YJS_MSG_ERROR } from "../realtime/yjs-sync.ts";

export interface YjsWsCloseEvent {
  readonly code: number;
  readonly reason: string;
}

export interface YjsWsTestClient {
  readonly ws: WebSocket;
  readonly binaryMessages: Array<{ readonly msgType: number; readonly payload: Uint8Array }>;
  readonly textMessages: string[];
  readonly closed: Promise<YjsWsCloseEvent>;
  sendFrame(msgType: number, payload: Uint8Array): void;
  sendJson(payload: unknown): void;
  waitForBinary(
    predicate: (msg: { readonly msgType: number; readonly payload: Uint8Array }) => boolean,
    timeoutMs?: number,
  ): Promise<{ readonly msgType: number; readonly payload: Uint8Array }>;
  waitForError(timeoutMs?: number): Promise<string>;
  close(code?: number, reason?: string): void;
}

export async function connectYjsWsClient(
  url: string,
  options?: { readonly headers?: Readonly<Record<string, string>> | undefined; readonly timeoutMs?: number | undefined },
): Promise<YjsWsTestClient> {
  const ws = options?.headers
    ? new WebSocket(url, { headers: options.headers } as unknown as string[])
    : new WebSocket(url);
  ws.binaryType = "arraybuffer";

  const binaryMessages: Array<{ readonly msgType: number; readonly payload: Uint8Array }> = [];
  const textMessages: string[] = [];
  const binaryListeners = new Set<() => void>();
  const textListeners = new Set<() => void>();

  let resolveClosed!: (ev: YjsWsCloseEvent) => void;
  const closed = new Promise<YjsWsCloseEvent>((resolve) => {
    resolveClosed = resolve;
  });

  await new Promise<void>((resolveOpen, rejectOpen) => {
    const timer = setTimeout(() => {
      rejectOpen(new Error(`Timed out connecting WebSocket: ${url}`));
    }, options?.timeoutMs ?? 5_000);

    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolveOpen();
    });
    ws.addEventListener("error", (err) => {
      clearTimeout(timer);
      const detail = err instanceof ErrorEvent ? err.message : "unknown socket error";
      rejectOpen(new Error(`WebSocket connection error: ${detail}`));
    });
    ws.addEventListener("close", (ev) => {
      resolveClosed({ code: ev.code, reason: ev.reason });
    });
    ws.addEventListener("message", (ev) => {
      if (typeof ev.data === "string") {
        textMessages.push(ev.data);
        for (const fn of textListeners) fn();
      } else if (ev.data instanceof ArrayBuffer) {
        const decoded = decodeYjsSyncMessage(new Uint8Array(ev.data));
        if (decoded) {
          binaryMessages.push(decoded);
          for (const fn of binaryListeners) fn();
        }
      }
    });
  });

  return {
    ws,
    binaryMessages,
    textMessages,
    closed,
    sendFrame(msgType, payload) {
      ws.send(encodeYjsSyncMessage(msgType, payload));
    },
    sendJson(payload) {
      ws.send(JSON.stringify(payload));
    },
    async waitForBinary(predicate, timeoutMs = 5_000) {
      const existing = binaryMessages.find(predicate);
      if (existing) return existing;
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          binaryListeners.delete(check);
          reject(new Error(`Timed out waiting for Yjs binary frame after ${timeoutMs}ms`));
        }, timeoutMs);
        const check = () => {
          const hit = binaryMessages.find(predicate);
          if (hit) {
            clearTimeout(timer);
            binaryListeners.delete(check);
            resolve(hit);
          }
        };
        binaryListeners.add(check);
      });
    },
    async waitForError(timeoutMs = 5_000) {
      const existingBin = binaryMessages.find((m) => m.msgType === YJS_MSG_ERROR);
      if (existingBin) return new TextDecoder().decode(existingBin.payload);
      const existingJson = textMessages.find((t) => t.includes('"type":"error"'));
      if (existingJson) return existingJson;
      return await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          binaryListeners.delete(check);
          textListeners.delete(check);
          reject(new Error(`Timed out waiting for Yjs error frame after ${timeoutMs}ms`));
        }, timeoutMs);
        const check = () => {
          const bin = binaryMessages.find((m) => m.msgType === YJS_MSG_ERROR);
          if (bin) {
            clearTimeout(timer);
            binaryListeners.delete(check);
            textListeners.delete(check);
            resolve(new TextDecoder().decode(bin.payload));
            return;
          }
          const txt = textMessages.find((t) => t.includes('"type":"error"'));
          if (txt) {
            clearTimeout(timer);
            binaryListeners.delete(check);
            textListeners.delete(check);
            resolve(txt);
          }
        };
        binaryListeners.add(check);
        textListeners.add(check);
      });
    },
    close(code, reason) {
      try {
        ws.close(code, reason);
      } catch {
        // ignore
      }
    },
  };
}
