import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  writeSync,
} from "node:fs";

/**
 * Low-level `O_NOFOLLOW` staging file I/O, `fd:3` envelope writing, peak RSS reading, and
 * Float32 Base64 codecs shared by the compute protocol and subprocess entrypoints.
 * Strictly zero `zod`, zero `@inkade/db`, zero `hono`, and zero circular imports.
 */

export const COMPUTE_PROTOCOL_VERSION = 1 as const;
export const COMPUTE_ENVELOPE_FD = 3 as const;
export const COMPUTE_ENVELOPE_FD_ENV = "INKADE_COMPUTE_ENVELOPE_FD" as const;
export const COMPUTE_ENVELOPE_PATH_ENV = "INKADE_COMPUTE_ENVELOPE_PATH" as const;

const FD_UNAVAILABLE_ERRNOS: ReadonlySet<string> = new Set(["EBADF", "EINVAL", "EPIPE", "ENXIO"]);
const PROC_UNAVAILABLE_ERRNOS: ReadonlySet<string> = new Set(["ENOENT", "EACCES", "ENOTDIR"]);
const ENOENT_ERRNOS: ReadonlySet<string> = new Set(["ENOENT"]);
const PROC_STATUS_PATH = "/proc/self/status";
const VM_HWM_RE = /^VmHWM:\s*(\d+)\s*kB$/m;
const O_NOFOLLOW_FLAG = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;

export interface ComputeEnvelopeWirePayload {
  readonly v: typeof COMPUTE_PROTOCOL_VERSION;
  readonly ok: boolean;
  readonly jobId: string;
  readonly kind: "pdf" | "parse" | "export";
  readonly op: string;
  readonly resultPath?: string | undefined;
  readonly summary?: Readonly<Record<string, string | number | boolean | null>> | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly retryable?: boolean | undefined;
  readonly peakRssBytes: number;
  readonly durationMs: number;
}

export function parseJsonUnknown(raw: string): unknown {
  return JSON.parse(raw);
}

export function parseLinuxVmHwmBytes(statusText: string): number | null {
  const match = VM_HWM_RE.exec(statusText);
  if (match?.[1] === undefined) return null;
  const kb = Number(match[1]);
  return Number.isFinite(kb) && kb >= 0 ? kb * 1024 : null;
}

function readLinuxVmHwmBytes(): number | null {
  if (process.platform !== "linux") return null;
  try {
    return parseLinuxVmHwmBytes(readFileSync(PROC_STATUS_PATH, "utf8"));
  } catch (err) {
    if (hasErrnoCode(err, PROC_UNAVAILABLE_ERRNOS)) return null;
    throw err;
  }
}

export function readPeakRssBytes(): number {
  const currentRss = process.memoryUsage.rss();
  const linuxVmHwm = readLinuxVmHwmBytes();
  if (linuxVmHwm !== null) {
    return Math.max(currentRss, linuxVmHwm);
  }
  const ruMax = process.resourceUsage().maxRSS;
  // macOS reports `maxRSS` in bytes; Linux reports KiB.
  const ruBytes = process.platform === "darwin" ? ruMax : ruMax * 1024;
  return Math.max(currentRss, ruBytes);
}

export function hasErrnoCode(err: unknown, codes: ReadonlySet<string>): boolean {
  if (typeof err !== "object" || err === null || !("code" in err)) return false;
  return typeof err.code === "string" && codes.has(err.code);
}

function writeAllSync(fd: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const written = writeSync(fd, bytes, offset, bytes.byteLength - offset);
    if (written <= 0) {
      throw new Error(`Short write to compute descriptor ${fd}`);
    }
    offset += written;
  }
}

export function readFileNoFollowBytes(filePath: string): Uint8Array {
  const fd = openSync(filePath, constants.O_RDONLY | O_NOFOLLOW_FLAG);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error(`Compute input path is not a regular file: ${filePath}`);
    }
    return new Uint8Array(readFileSync(fd));
  } finally {
    closeSync(fd);
  }
}

export function readFileNoFollowBytesBounded(
  filePath: string,
  maxBytes: number,
): Uint8Array | null {
  let fd: number;
  try {
    fd = openSync(filePath, constants.O_RDONLY | O_NOFOLLOW_FLAG);
  } catch (err) {
    if (hasErrnoCode(err, ENOENT_ERRNOS)) return null;
    throw err;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxBytes) {
      return null;
    }
    const buf = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const readBytes = readSync(fd, buf, offset, stat.size - offset, offset);
      if (readBytes <= 0) break;
      offset += readBytes;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, offset);
  } finally {
    closeSync(fd);
  }
}

export function readFileNoFollowUtf8(filePath: string): string {
  const bytes = readFileNoFollowBytes(filePath);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8");
}

export function writeFileMode0600(filePath: string, data: Uint8Array | string): void {
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | O_NOFOLLOW_FLAG;
  const fd = openSync(filePath, flags, 0o600);
  try {
    writeAllSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
}

export function openWriteMode0600(filePath: string): number {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | O_NOFOLLOW_FLAG;
  return openSync(filePath, flags, 0o600);
}

export function writeEnvelopeFdOrFallback(
  envelope: ComputeEnvelopeWirePayload,
  options?: {
    readonly fd?: number | undefined;
    readonly fallbackPath?: string | undefined;
  },
): void {
  const bytes = Buffer.from(`${JSON.stringify(envelope)}\n`, "utf8");
  const envFdRaw =
    options?.fd !== undefined ? String(options.fd) : process.env[COMPUTE_ENVELOPE_FD_ENV];
  const envFd = envFdRaw !== undefined && /^\d+$/.test(envFdRaw) ? Number(envFdRaw) : null;
  const fallbackPath = options?.fallbackPath ?? process.env[COMPUTE_ENVELOPE_PATH_ENV];
  if (envFd !== null && envFd >= COMPUTE_ENVELOPE_FD) {
    try {
      writeAllSync(envFd, bytes);
      return;
    } catch (err) {
      if (
        fallbackPath === undefined ||
        fallbackPath.length === 0 ||
        !hasErrnoCode(err, FD_UNAVAILABLE_ERRNOS)
      ) {
        throw err;
      }
    }
  }
  if (fallbackPath === undefined || fallbackPath.length === 0) {
    throw new Error("No compute envelope channel configured (neither fd:3 nor envelope path)");
  }
  writeFileMode0600(fallbackPath, bytes);
}

export function encodeFloat32Base64(values: readonly number[]): string {
  const f32 = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 1) {
    f32[i] = values[i] ?? 0;
  }
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength).toString("base64");
}

export function decodeFloat32Base64(encoded: string, expectedDimensions?: number): Float32Array {
  const buf = Buffer.from(encoded, "base64");
  if (buf.byteLength % 4 !== 0) {
    throw new Error(`Invalid Float32 Base64 byte length: ${buf.byteLength}`);
  }
  const owned = new ArrayBuffer(buf.byteLength);
  new Uint8Array(owned).set(buf);
  const f32 = new Float32Array(owned);
  if (expectedDimensions !== undefined && f32.length !== expectedDimensions) {
    throw new Error(
      `Float32 vector dimension mismatch: expected ${expectedDimensions}, got ${f32.length}`,
    );
  }
  return f32;
}

export function writeComputeErrorEnvelope(input: {
  readonly jobId: string;
  readonly kind: "pdf" | "parse" | "export";
  readonly op: string;
  readonly errorCode: string;
  readonly errorMessage: string;
  readonly retryable: boolean;
  readonly startedAtMs: number;
}): void {
  writeEnvelopeFdOrFallback({
    v: COMPUTE_PROTOCOL_VERSION,
    ok: false,
    jobId: input.jobId,
    kind: input.kind,
    op: input.op,
    errorCode: input.errorCode,
    errorMessage: input.errorMessage,
    retryable: input.retryable,
    peakRssBytes: readPeakRssBytes(),
    durationMs: Math.max(0, performance.now() - input.startedAtMs),
  });
}
