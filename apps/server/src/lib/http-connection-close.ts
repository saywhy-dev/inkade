import { InkadeError } from "@inkade/core";

const CLOSE_CONNECTION_ERRORS = new WeakSet<InkadeError>();
const CLOSE_IDLE_CONNECTION_ERRORS = new WeakSet<InkadeError>();

/**
 * Marks a body-limit error as requiring `Connection: close` on the response.
 * When `closeIdle` is true (the request stream could not be drained to EOF), also schedules
 * `server.closeIdleConnections()` so Bun emits a real FIN instead of leaving a desynced socket.
 */
export function markConnectionCloseRequired(err: InkadeError, closeIdle = true): void {
  CLOSE_CONNECTION_ERRORS.add(err);
  if (closeIdle) {
    CLOSE_IDLE_CONNECTION_ERRORS.add(err);
  }
}

/**
 * Reports whether an error occurred after aborting a request stream early and therefore requires
 * `Connection: close` (RFC 9112 §9.6) on the HTTP response.
 */
export function shouldCloseConnectionAfterError(err: unknown): boolean {
  return err instanceof InkadeError && CLOSE_CONNECTION_ERRORS.has(err);
}

interface CloseIdleServerHandle {
  readonly closeIdleConnections?: (() => void) | undefined;
}

const REQUEST_SERVER_HANDLES = new WeakMap<Request, CloseIdleServerHandle>();

/** Binds the Bun.serve server handle to the incoming Request for early-abort socket closure. */
export function bindRequestServerHandle(req: Request, server: unknown): void {
  if (!server || typeof server !== "object") return;
  const handle = server as CloseIdleServerHandle;
  if (typeof handle.closeIdleConnections !== "function") return;
  REQUEST_SERVER_HANDLES.set(req, handle);
}

/**
 * Schedules idle keep-alive socket closure after an early-abort response is written.
 * Bun.serve does not emit FIN for `Connection: close` alone; `closeIdleConnections` affects all
 * idle sockets on this server, so it runs only when the incoming stream was not drained to EOF.
 */
export function scheduleConnectionCloseIfNeeded(err: unknown, req: Request): void {
  if (!(err instanceof InkadeError) || !CLOSE_IDLE_CONNECTION_ERRORS.has(err)) return;
  const handle = REQUEST_SERVER_HANDLES.get(req);
  if (!handle || typeof handle.closeIdleConnections !== "function") return;
  const closeIdleConnections = handle.closeIdleConnections.bind(handle);
  const run = (): void => {
    if (typeof closeIdleConnections === "function") closeIdleConnections();
  };
  // Bun flushes the error response after the current turn; closing on the next poll phase
  // emits a real FIN for `Connection: close` instead of racing ahead of the response write.
  if (typeof setImmediate === "function") setImmediate(run);
  else setTimeout(run, 0);
}
