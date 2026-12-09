import { fstatSync, statSync } from "node:fs";

/**
 * Only a genuinely live pipe/socket owns the watch bridge lifetime. `/dev/null` (character device)
 * and redirected regular files must never abort the bridge the instant stdin reaches EOF, which
 * made `nohup inkade watch </dev/null &` exit after ~4ms. In-memory streams (e.g. a PassThrough
 * used by tests) have neither fd nor path and are treated as active pipes.
 */
function shouldWatchStdinEof(stream: NodeJS.ReadableStream): boolean {
  const candidate = stream as NodeJS.ReadableStream & {
    readonly fd?: number | null;
    readonly path?: string | null;
  };
  const fd = typeof candidate.fd === "number" ? candidate.fd : undefined;
  const path = typeof candidate.path === "string" ? candidate.path : undefined;
  if (fd === undefined && path === undefined) return true;

  let stat: ReturnType<typeof statSync> | undefined;
  try {
    if (fd !== undefined) stat = fstatSync(fd);
    else if (path !== undefined) stat = statSync(path);
  } catch {
    // intentional-fallback: an unreadable stdin descriptor must never abort the watch daemon
    return false;
  }
  return stat !== undefined && (stat.isFIFO() || stat.isSocket());
}

/**
 * Binds the lifetime of a long-running `inkade watch` bridge to a supervised stdin pipe
 * (or explicitly with `--exit-on-stdin-eof`). Closing such stdin shuts the bridge down gracefully
 * with exit code 0, matching the Sidecar's own stdin-EOF lifecycle.
 */
export function watchStdinLifetime(
  stream: NodeJS.ReadableStream,
  onClose: () => void,
  exitOnStdinEof = false,
): () => void {
  if ((stream as { readonly isTTY?: boolean }).isTTY === true) {
    return () => {};
  }
  if (!exitOnStdinEof && !shouldWatchStdinEof(stream)) {
    return () => {};
  }
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    onClose();
  };
  if ((stream as { readonly readableEnded?: boolean }).readableEnded === true) {
    close();
    return () => {};
  }
  stream.once("end", close);
  stream.once("close", close);
  stream.once("error", close);
  stream.resume();
  return () => {
    stream.off("end", close);
    stream.off("close", close);
    stream.off("error", close);
  };
}
