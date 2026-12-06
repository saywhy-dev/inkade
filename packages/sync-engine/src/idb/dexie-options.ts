import Dexie, { type ChromeTransactionDurability, type DexieOptions } from "dexie";

export interface DexieIdbDependencies {
  readonly indexedDB?: IDBFactory | undefined;
  readonly IDBKeyRange?: typeof IDBKeyRange | undefined;
}

export interface DexieStoreOptions extends DexieIdbDependencies {
  readonly onVersionChange?: ((event: IDBVersionChangeEvent) => void) | undefined;
  readonly onBlocked?: ((event: IDBVersionChangeEvent) => void) | undefined;
  readonly onClose?: ((event: Event) => void) | undefined;
}

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

export function buildDexieOptions(
  options: DexieStoreOptions | undefined,
  durability?: ChromeTransactionDurability,
): DexieOptions {
  const dexieOptions: DexieOptions = {};
  if (options?.indexedDB !== undefined) {
    dexieOptions.indexedDB = options.indexedDB;
  }
  if (options?.IDBKeyRange !== undefined) {
    dexieOptions.IDBKeyRange = options.IDBKeyRange;
  }
  if (durability !== undefined) {
    dexieOptions.chromeTransactionDurability = durability;
  }
  return dexieOptions;
}

/**
 * Installs a DBCore middleware that retries `transaction()` without options if the underlying
 * IndexedDB implementation rejects `{ durability: "strict" }`.
 */
export function attachStrictDurabilityMiddleware(db: Dexie): void {
  db.use({
    stack: "dbcore",
    name: "inkade-strict-durability-fallback",
    create(down) {
      return {
        ...down,
        transaction(stores, mode, options) {
          if (options?.durability === "strict") {
            try {
              return down.transaction(stores, mode, options);
            } catch {
              // Fallback for IndexedDB backends that reject IDBTransactionOptions.durability.
              return down.transaction(stores, mode);
            }
          }
          return down.transaction(stores, mode, options);
        },
      };
    },
  });
}

/**
 * Attaches `versionchange`, `blocked`, and `close` lifecycle handlers so another tab's schema
 * upgrade or replica self-heal deletion is never wedged by an open Dexie handle.
 */
export function attachDexieLifecycleHandlers(
  db: Dexie,
  options: DexieStoreOptions | undefined,
): void {
  db.on("versionchange", (event) => {
    db.close({ disableAutoOpen: false });
    options?.onVersionChange?.(event);
  });
  db.on("blocked", (event) => {
    options?.onBlocked?.(event);
  });
  db.on("close", (event) => {
    options?.onClose?.(event);
  });
}

/**
 * Deletes an IndexedDB database using the injected `IDBFactory` when provided,
 * otherwise delegating to `Dexie.delete(dbName)`.
 */
export async function deleteIndexedDbDatabase(
  dbName: string,
  injectedIndexedDb?: IDBFactory,
): Promise<void> {
  if (injectedIndexedDb === undefined) {
    await Dexie.delete(dbName);
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const req = injectedIndexedDb.deleteDatabase(dbName);
    req.onsuccess = () => {
      resolve();
    };
    req.onerror = () => {
      reject(req.error ?? new Error(`Failed to delete IndexedDB database "${dbName}"`));
    };
    req.onblocked = () => {
      reject(new Error(`IndexedDB deletion for "${dbName}" was blocked by another connection`));
    };
  });
}

export function toUint8Array(value: Uint8Array | ArrayBuffer | ArrayBufferView): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
}

/**
 * Pure RFC-4648 Base64 encoder with zero Node `Buffer` or call-stack spread dependency.
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  if (len === 0) return "";
  const chunks: string[] = [];
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    chunks.push(
      BASE64_ALPHABET.charAt((n >> 18) & 63) +
        BASE64_ALPHABET.charAt((n >> 12) & 63) +
        BASE64_ALPHABET.charAt((n >> 6) & 63) +
        BASE64_ALPHABET.charAt(n & 63),
    );
  }
  if (i < len) {
    const b0 = bytes[i] ?? 0;
    const hasSecond = i + 1 < len;
    const b1 = hasSecond ? (bytes[i + 1] ?? 0) : 0;
    const n = (b0 << 16) | (b1 << 8);
    chunks.push(
      BASE64_ALPHABET.charAt((n >> 18) & 63) +
        BASE64_ALPHABET.charAt((n >> 12) & 63) +
        (hasSecond ? BASE64_ALPHABET.charAt((n >> 6) & 63) : "=") +
        "=",
    );
  }
  return chunks.join("");
}

/**
 * Pure RFC-4648 Base64 decoder safe in browsers, Workers, and Bun/Node without `Buffer`.
 */
export function base64ToUint8Array(encoded: string): Uint8Array {
  const clean = encoded.replace(/\s+/g, "");
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 !== 0) {
    throw new Error("Invalid base64 payload length");
  }
  let padding = 0;
  if (clean.endsWith("==")) {
    padding = 2;
  } else if (clean.endsWith("=")) {
    padding = 1;
  }
  const outputLen = (clean.length / 4) * 3 - padding;
  const out = new Uint8Array(outputLen);
  let outOffset = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = decodeBase64Char(clean.charCodeAt(i));
    const c1 = decodeBase64Char(clean.charCodeAt(i + 1));
    const isLast = i + 4 === clean.length;
    const c2 = isLast && padding >= 2 ? 0 : decodeBase64Char(clean.charCodeAt(i + 2));
    const c3 = isLast && padding >= 1 ? 0 : decodeBase64Char(clean.charCodeAt(i + 3));
    const combined = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outOffset < outputLen) {
      out[outOffset] = (combined >> 16) & 0xff;
      outOffset += 1;
    }
    if (outOffset < outputLen) {
      out[outOffset] = (combined >> 8) & 0xff;
      outOffset += 1;
    }
    if (outOffset < outputLen) {
      out[outOffset] = combined & 0xff;
      outOffset += 1;
    }
  }
  return out;
}

function decodeBase64Char(code: number): number {
  if (code >= 0 && code < BASE64_LOOKUP.length) {
    const val = BASE64_LOOKUP[code];
    if (val !== undefined && val >= 0) {
      return val;
    }
  }
  throw new Error(`Invalid base64 character code: ${code}`);
}
