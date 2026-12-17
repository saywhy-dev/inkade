import type * as ExpoCryptoTypes from "expo-crypto";
import { getSecureRandomBytes } from "../../modules/inkade-offline-shell/index.ts";
import {
  decodeUtf8Pure,
  encodeIntoUtf8,
  encodeUtf8Pure,
  PureJsTextDecoder,
  PureJsTextEncoder,
} from "./utf8-codec.ts";

export { decodeUtf8Pure, encodeUtf8Pure, PureJsTextDecoder, PureJsTextEncoder };

const MAX_CRYPTO_RANDOM_BYTES = 65_536;

export interface RuntimePolyfillsOptions {
  readonly target?: Record<string, unknown> | undefined;
  readonly getRandomBytes?: ((size: number) => Uint8Array | null) | undefined;
  readonly useExpoCrypto?: boolean | undefined;
  readonly allowTestFallback?: boolean | undefined;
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

function isTestRuntime(): boolean {
  if (typeof process === "undefined") return false;
  return Boolean(process.versions?.bun || process.env.NODE_ENV === "test");
}

function fillViaExpoCrypto(view: Uint8Array): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const expoCrypto = require("expo-crypto") as Partial<typeof ExpoCryptoTypes>;
    if (typeof expoCrypto?.getRandomValues === "function") {
      expoCrypto.getRandomValues(view);
      return true;
    }
  } catch {
    // intentional-fallback: expo-crypto is unavailable outside Expo runtime.
  }
  return false;
}

function fillViaTestCsprng(view: Uint8Array): boolean {
  if (!isTestRuntime()) return false;
  const hostCrypto = globalThis.crypto;
  if (typeof hostCrypto?.getRandomValues === "function") {
    hostCrypto.getRandomValues(view);
    return true;
  }
  return false;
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
 * CSPRNG via `InkadeOfflineShellModule` or `expo-crypto`, failing closed outside tests if missing),
 * `TextEncoder` (with `encodeInto`), and `TextDecoder`.
 */
export function installMobileRuntimePolyfills(
  options?: RuntimePolyfillsOptions,
): RuntimePolyfillsInstallResult {
  const target: Record<string, unknown> = options?.target ?? globalThis;
  const readNativeRandomBytes =
    options?.getRandomBytes ?? ((size: number) => getSecureRandomBytes(size));
  const useExpoCrypto = options?.useExpoCrypto ?? true;
  const allowTestFallback = options?.allowTestFallback ?? true;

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
        return array;
      }
      if (useExpoCrypto && fillViaExpoCrypto(view)) {
        return array;
      }
      if (allowTestFallback && fillViaTestCsprng(view)) {
        return array;
      }
      throw createNamedError(
        "NotSupportedError",
        "Cryptographically secure CSPRNG unavailable (InkadeOfflineShellModule and expo-crypto missing)",
      );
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
