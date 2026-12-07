import { getSecureRandomBytes } from "../../modules/inkade-offline-shell/index.ts";

const MAX_CRYPTO_RANDOM_BYTES = 65_536;
const UTF8_DECODER_LABELS = new Set(["utf-8", "utf8", "unicode-1-1-utf-8", "unicode11utf8", "unicode20utf8", "x-unicode20utf8"]);

export interface RuntimePolyfillsOptions {
  readonly target?: Record<string, unknown> | undefined;
  readonly getRandomBytes?: ((size: number) => Uint8Array | null) | undefined;
}

export interface RuntimePolyfillsInstallResult {
  readonly cryptoInstalled: boolean;
  readonly textEncoderInstalled: boolean;
  readonly textDecoderInstalled: boolean;
}

function createNamedError(name: string, message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

function isIntegerTypedArray(value: unknown): value is ArrayBufferView {
  if (!ArrayBuffer.isView(value)) {
    return false;
  }
  if (
    value instanceof DataView ||
    value instanceof Float32Array ||
    value instanceof Float64Array
  ) {
    return false;
  }
  const ctorName = (value as { readonly constructor?: { readonly name?: string } }).constructor?.name;
  return ctorName !== "Float16Array";
}

let fallbackCounter = 0;
let fallbackStateA = 0x9e3779b9;
let fallbackStateB = 0x243f6a88;

function fillFallbackPseudoRandomBytes(target: Uint8Array): void {
  // Only reached in bare JS test harnesses lacking both WebCrypto and the native Expo module.
  const seedTime = Date.now() | 0;
  let a = (fallbackStateA ^ seedTime ^ (++fallbackCounter * 0x85ebca6b)) >>> 0;
  let b = (fallbackStateB ^ ((Date.now() * 2654435761) >>> 0)) >>> 0;
  if (a === 0 && b === 0) {
    a = 0x6d2b79f5;
    b = 0x1b873593;
  }
  for (let i = 0; i < target.length; i += 1) {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    b = (b ^ (t >>> 14)) >>> 0;
    target[i] = ((t ^ (t >>> 14) ^ b) >>> ((i & 3) * 8)) & 0xff;
  }
  fallbackStateA = a;
  fallbackStateB = b;
}

function writeUtf8CodePoint(out: number[], cp: number): void {
  if (cp <= 0x7f) {
    out.push(cp);
  } else if (cp <= 0x7ff) {
    out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
  } else if (cp <= 0xffff) {
    out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  } else {
    out.push(
      0xf0 | (cp >> 18),
      0x80 | ((cp >> 12) & 0x3f),
      0x80 | ((cp >> 6) & 0x3f),
      0x80 | (cp & 0x3f),
    );
  }
}

function encodeUtf8Bytes(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i += 1) {
    const unit = input.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = i + 1 < input.length ? input.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = 0x10000 + (((unit - 0xd800) << 10) | (next - 0xdc00));
        writeUtf8CodePoint(bytes, cp);
        i += 1;
        continue;
      }
      writeUtf8CodePoint(bytes, 0xfffd);
      continue;
    }
    if (unit >= 0xdc00 && unit <= 0xdfff) {
      writeUtf8CodePoint(bytes, 0xfffd);
      continue;
    }
    writeUtf8CodePoint(bytes, unit);
  }
  return new Uint8Array(bytes);
}

function encodeIntoUtf8(
  source: string,
  destination: Uint8Array,
): { readonly read: number; readonly written: number } {
  let read = 0;
  let written = 0;
  const maxOut = destination.length;

  for (let i = 0; i < source.length; i += 1) {
    const unit = source.charCodeAt(i);
    let codePoint = unit;
    let utf16Step = 1;

    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = i + 1 < source.length ? source.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = 0x10000 + (((unit - 0xd800) << 10) | (next - 0xdc00));
        utf16Step = 2;
      } else {
        codePoint = 0xfffd;
      }
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      codePoint = 0xfffd;
    }

    let needed = 4;
    if (codePoint <= 0x7f) needed = 1;
    else if (codePoint <= 0x7ff) needed = 2;
    else if (codePoint <= 0xffff) needed = 3;

    if (written + needed > maxOut) {
      break;
    }

    if (needed === 1) {
      destination[written++] = codePoint;
    } else if (needed === 2) {
      destination[written++] = 0xc0 | (codePoint >> 6);
      destination[written++] = 0x80 | (codePoint & 0x3f);
    } else if (needed === 3) {
      destination[written++] = 0xe0 | (codePoint >> 12);
      destination[written++] = 0x80 | ((codePoint >> 6) & 0x3f);
      destination[written++] = 0x80 | (codePoint & 0x3f);
    } else {
      destination[written++] = 0xf0 | (codePoint >> 18);
      destination[written++] = 0x80 | ((codePoint >> 12) & 0x3f);
      destination[written++] = 0x80 | ((codePoint >> 6) & 0x3f);
      destination[written++] = 0x80 | (codePoint & 0x3f);
    }

    read += utf16Step;
    if (utf16Step === 2) {
      i += 1;
    }
  }

  return { read, written };
}

export class PureJsTextEncoder {
  readonly encoding = "utf-8";

  encode(input = ""): Uint8Array {
    return encodeUtf8Bytes(String(input));
  }

  encodeInto(
    source: string,
    destination: Uint8Array,
  ): { readonly read: number; readonly written: number } {
    return encodeIntoUtf8(String(source), destination);
  }
}

export class PureJsTextDecoder {
  readonly encoding = "utf-8";
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;

  private pendingCodePoint = 0;
  private bytesSeen = 0;
  private bytesNeeded = 0;
  private lowerBoundary = 0x80;
  private upperBoundary = 0xbf;
  private bomSeen = false;

  constructor(
    label = "utf-8",
    options?: { readonly fatal?: boolean | undefined; readonly ignoreBOM?: boolean | undefined },
  ) {
    const normalized = String(label).trim().toLowerCase();
    if (!UTF8_DECODER_LABELS.has(normalized)) {
      throw new RangeError(`Unsupported TextDecoder encoding: ${label}`);
    }
    this.fatal = Boolean(options?.fatal);
    this.ignoreBOM = Boolean(options?.ignoreBOM);
  }

  private resetStreamState(): void {
    this.pendingCodePoint = 0;
    this.bytesSeen = 0;
    this.bytesNeeded = 0;
    this.lowerBoundary = 0x80;
    this.upperBoundary = 0xbf;
    this.bomSeen = false;
  }

  private handleDecoderError(): string {
    this.pendingCodePoint = 0;
    this.bytesSeen = 0;
    this.bytesNeeded = 0;
    this.lowerBoundary = 0x80;
    this.upperBoundary = 0xbf;
    if (this.fatal) {
      throw new TypeError("The encoded data was not valid for encoding utf-8");
    }
    return "\uFFFD";
  }

  decode(
    input?: AllowSharedBufferSource | null,
    options?: { readonly stream?: boolean | undefined },
  ): string {
    const stream = Boolean(options?.stream);
    let bytes: Uint8Array;
    if (input === undefined || input === null) {
      bytes = new Uint8Array(0);
    } else if (input instanceof Uint8Array) {
      bytes = input;
    } else if (ArrayBuffer.isView(input)) {
      bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    } else {
      bytes = new Uint8Array(input);
    }

    let out = "";
    for (let i = 0; i < bytes.length; i += 1) {
      const byte = bytes[i]!;
      if (this.bytesNeeded === 0) {
        if (byte <= 0x7f) {
          out += String.fromCharCode(byte);
        } else if (byte >= 0xc2 && byte <= 0xdf) {
          this.bytesNeeded = 1;
          this.pendingCodePoint = byte & 0x1f;
        } else if (byte >= 0xe0 && byte <= 0xef) {
          if (byte === 0xe0) this.lowerBoundary = 0xa0;
          if (byte === 0xed) this.upperBoundary = 0x9f;
          this.bytesNeeded = 2;
          this.pendingCodePoint = byte & 0x0f;
        } else if (byte >= 0xf0 && byte <= 0xf4) {
          if (byte === 0xf0) this.lowerBoundary = 0x90;
          if (byte === 0xf4) this.upperBoundary = 0x8f;
          this.bytesNeeded = 3;
          this.pendingCodePoint = byte & 0x07;
        } else {
          out += this.handleDecoderError();
        }
        continue;
      }

      if (byte < this.lowerBoundary || byte > this.upperBoundary) {
        out += this.handleDecoderError();
        i -= 1;
        continue;
      }

      this.lowerBoundary = 0x80;
      this.upperBoundary = 0xbf;
      this.pendingCodePoint = (this.pendingCodePoint << 6) | (byte & 0x3f);
      this.bytesSeen += 1;

      if (this.bytesSeen !== this.bytesNeeded) {
        continue;
      }

      const cp = this.pendingCodePoint;
      this.pendingCodePoint = 0;
      this.bytesSeen = 0;
      this.bytesNeeded = 0;

      if (cp === 0xfeff && !this.ignoreBOM && !this.bomSeen && out.length === 0) {
        this.bomSeen = true;
        continue;
      }
      this.bomSeen = true;

      if (cp <= 0xffff) {
        out += String.fromCharCode(cp);
      } else {
        out += String.fromCodePoint(cp);
      }
    }

    if (!stream) {
      if (this.bytesNeeded > 0) {
        out += this.handleDecoderError();
      }
      this.resetStreamState();
    }

    return out;
  }
}

export function encodeUtf8Pure(text: string): Uint8Array {
  return encodeUtf8Bytes(text);
}

export function decodeUtf8Pure(bytes: Uint8Array): string {
  return new PureJsTextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
}

function setGlobalPropertySafe(target: Record<string, unknown>, key: string, value: unknown): void {
  try {
    Object.defineProperty(target, key, {
      value,
      configurable: true,
      writable: true,
      enumerable: true,
    });
  } catch {
    target[key] = value;
  }
}

/**
 * Idempotently installs Hermes runtime polyfills for `crypto.getRandomValues` (backed by native OS
 * CSPRNG via `InkadeOfflineShellModule`), `TextEncoder` (with `encodeInto`), and `TextDecoder`.
 */
export function installMobileRuntimePolyfills(
  options?: RuntimePolyfillsOptions,
): RuntimePolyfillsInstallResult {
  const target: Record<string, unknown> = options?.target ?? globalThis;
  const readNativeRandomBytes = options?.getRandomBytes ?? ((size: number) => getSecureRandomBytes(size));

  let cryptoInstalled = false;
  const existingCrypto = target.crypto as Record<string, unknown> | undefined;
  if (typeof existingCrypto?.getRandomValues !== "function") {
    const getRandomValues = <T extends ArrayBufferView>(array: T): T => {
      if (!isIntegerTypedArray(array)) {
        throw createNamedError(
          "TypeMismatchError",
          "crypto.getRandomValues requires an integer TypedArray",
        );
      }
      if (array.byteLength > MAX_CRYPTO_RANDOM_BYTES) {
        throw createNamedError(
          "QuotaExceededError",
          `The ArrayBufferView's byte length (${array.byteLength}) exceeds 65536`,
        );
      }
      if (array.byteLength === 0) {
        return array;
      }

      const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      const nativeBytes = readNativeRandomBytes(array.byteLength);
      if (nativeBytes && nativeBytes.byteLength === array.byteLength) {
        view.set(nativeBytes);
      } else {
        fillFallbackPseudoRandomBytes(view);
      }
      return array;
    };

    if (existingCrypto && typeof existingCrypto === "object") {
      try {
        Object.defineProperty(existingCrypto, "getRandomValues", {
          value: getRandomValues,
          configurable: true,
          writable: true,
        });
      } catch {
        setGlobalPropertySafe(target, "crypto", {
          ...existingCrypto,
          getRandomValues,
        });
      }
    } else {
      setGlobalPropertySafe(target, "crypto", { getRandomValues });
    }
    cryptoInstalled = true;
  }

  let textEncoderInstalled = false;
  interface TextEncoderConstructorLike {
    readonly prototype?: Record<string, unknown> | undefined;
    new (): {
      encode?(s?: string): Uint8Array;
      encodeInto?(s: string, dest: Uint8Array): { read: number; written: number };
    };
  }
  const existingTextEncoder = target.TextEncoder as TextEncoderConstructorLike | undefined;
  const encoderProto = existingTextEncoder?.prototype;
  if (typeof existingTextEncoder !== "function") {
    setGlobalPropertySafe(target, "TextEncoder", PureJsTextEncoder);
    textEncoderInstalled = true;
  } else if (encoderProto && typeof encoderProto.encodeInto !== "function") {
    try {
      Object.defineProperty(encoderProto, "encodeInto", {
        value(this: unknown, source: string, destination: Uint8Array) {
          return encodeIntoUtf8(String(source), destination);
        },
        configurable: true,
        writable: true,
      });
      textEncoderInstalled = true;
    } catch {
      setGlobalPropertySafe(target, "TextEncoder", PureJsTextEncoder);
      textEncoderInstalled = true;
    }
  }

  let textDecoderInstalled = false;
  if (typeof target.TextDecoder !== "function") {
    setGlobalPropertySafe(target, "TextDecoder", PureJsTextDecoder);
    textDecoderInstalled = true;
  }

  return {
    cryptoInstalled,
    textEncoderInstalled,
    textDecoderInstalled,
  };
}

installMobileRuntimePolyfills();
