const UTF8_DECODER_LABELS = new Set([
  "utf-8",
  "utf8",
  "unicode-1-1-utf-8",
  "unicode11utf8",
  "unicode20utf8",
  "x-unicode20utf8",
]);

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

export function encodeUtf8Bytes(input: string): Uint8Array {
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

export function encodeIntoUtf8(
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
