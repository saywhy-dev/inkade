import type { AttachmentId } from "@inkade/core";
import type { ExternalBlobStorage } from "../types/index.ts";

export const DEFAULT_OPFS_BLOB_DIR = "inkade-blobs" as const;
export const DEFAULT_IDB_BLOB_DB_PREFIX = "inkade-blobs-" as const;
const OPFS_REF_PREFIX = "opfs:" as const;
const IDB_REF_PREFIX = "idb:" as const;
const IDB_BLOB_STORE_NAME = "blobs" as const;

export interface OpfsSyncAccessHandleLike {
  truncate(newSize: number): void | Promise<void>;
  write(buffer: AllowSharedBufferSource, options?: { readonly at?: number }): number | Promise<number>;
  flush(): void | Promise<void>;
  close(): void | Promise<void>;
}

export interface OpfsWritableFileStreamLike {
  write(data: Uint8Array<ArrayBuffer> | ArrayBuffer): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
}

export interface OpfsFileHandleLike {
  readonly name: string;
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
  createWritable?(options?: { readonly keepExistingData?: boolean }): Promise<OpfsWritableFileStreamLike>;
  createSyncAccessHandle?(): Promise<OpfsSyncAccessHandleLike>;
}

export interface OpfsDirectoryHandleLike {
  keys?(): AsyncIterable<string>;
  getDirectoryHandle(
    name: string,
    options?: { readonly create?: boolean },
  ): Promise<OpfsDirectoryHandleLike>;
  getFileHandle(
    name: string,
    options?: { readonly create?: boolean },
  ): Promise<OpfsFileHandleLike>;
  removeEntry(name: string, options?: { readonly recursive?: boolean }): Promise<void>;
}

export interface OpfsBlobStorageOptions {
  readonly getRoot?: (() => Promise<OpfsDirectoryHandleLike>) | undefined;
  readonly rootDirName?: string | undefined;
}

export interface IdbBlobStorageOptions {
  readonly idbFactory?: IDBFactory | null | undefined;
  readonly dbNamePrefix?: string | undefined;
}

export interface BrowserExternalBlobStorageOptions {
  readonly mode?: "opfs" | "idb" | undefined;
  readonly opfs?: OpfsBlobStorageOptions | undefined;
  readonly idb?: IdbBlobStorageOptions | undefined;
}

export function isNotFoundError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "name" in err && err.name === "NotFoundError";
}

function isValidExternalBlobSegment(value: string): boolean {
  const trimmed = value.trim();
  return !(
    trimmed.length === 0 ||
    trimmed !== value ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0")
  );
}

export function validateExternalBlobSegment(label: string, value: string): string {
  if (!isValidExternalBlobSegment(value)) {
    throw new RangeError(`Invalid ${label} segment for external blob storage: "${value}"`);
  }
  return value.trim();
}

function parseOpfsRef(
  ref: string,
  expectedRootDir: string,
): { readonly namespace: string; readonly attachmentId: string } {
  if (!ref.startsWith(OPFS_REF_PREFIX)) {
    throw new Error(`Invalid OPFS external blob ref: "${ref}"`);
  }
  const parts = ref.slice(OPFS_REF_PREFIX.length).split("/");
  if (parts.length !== 3 || parts[0] !== expectedRootDir) {
    throw new Error(`Unexpected OPFS external blob ref layout: "${ref}"`);
  }
  return {
    namespace: validateExternalBlobSegment("namespace", parts[1] ?? ""),
    attachmentId: validateExternalBlobSegment("attachmentId", parts[2] ?? ""),
  };
}

function parseIdbRef(ref: string): { readonly namespace: string; readonly attachmentId: string } {
  if (!ref.startsWith(IDB_REF_PREFIX)) {
    throw new Error(`Invalid IDB external blob ref: "${ref}"`);
  }
  const rest = ref.slice(IDB_REF_PREFIX.length);
  const slashIndex = rest.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= rest.length - 1) {
    throw new Error(`Unexpected IDB external blob ref layout: "${ref}"`);
  }
  return {
    namespace: validateExternalBlobSegment("namespace", rest.slice(0, slashIndex)),
    attachmentId: validateExternalBlobSegment("attachmentId", rest.slice(slashIndex + 1)),
  };
}

async function resolveDefaultOpfsRoot(): Promise<OpfsDirectoryHandleLike> {
  if (
    typeof navigator === "undefined" ||
    !("storage" in navigator) ||
    typeof navigator.storage?.getDirectory !== "function"
  ) {
    throw new Error("OPFS navigator.storage.getDirectory() is unavailable in this environment");
  }
  const dir: FileSystemDirectoryHandle = await navigator.storage.getDirectory();
  return dir;
}

async function writeOpfsFileBytes(fileHandle: OpfsFileHandleLike, bytes: Uint8Array): Promise<void> {
  if (typeof fileHandle.createWritable === "function") {
    const writable = await fileHandle.createWritable({ keepExistingData: false });
    try {
      const payload = new Uint8Array(bytes.byteLength);
      payload.set(bytes);
      await writable.write(payload);
      await writable.close();
      return;
    } catch (err) {
      if (typeof writable.abort === "function") {
        await writable.abort(err).catch((abortErr) => {
          console.warn("[sync-engine] Failed to abort OPFS writable stream:", abortErr);
        });
      }
      throw err;
    }
  }

  if (typeof fileHandle.createSyncAccessHandle === "function") {
    const accessHandle = await fileHandle.createSyncAccessHandle();
    try {
      await accessHandle.truncate(0);
      await accessHandle.write(bytes, { at: 0 });
      await accessHandle.flush();
      return;
    } finally {
      await accessHandle.close();
    }
  }

  throw new Error(
    `OPFS file handle "${fileHandle.name}" supports neither createWritable nor createSyncAccessHandle`,
  );
}

/**
 * OPFS sidecar implementation of `ExternalBlobStorage` storing >1 MiB attachments under
 * `inkade-blobs/${namespace}/${attachmentId}`. Always fails closed when missing or unreadable.
 */
export function createOpfsExternalBlobStorage(
  options?: OpfsBlobStorageOptions,
): ExternalBlobStorage {
  const getRoot = options?.getRoot ?? resolveDefaultOpfsRoot;
  const rootDirName = validateExternalBlobSegment(
    "rootDir",
    options?.rootDirName ?? DEFAULT_OPFS_BLOB_DIR,
  );

  return {
    async put(namespace: string, attachmentId: AttachmentId, bytes: Uint8Array): Promise<string> {
      const safeNs = validateExternalBlobSegment("namespace", namespace);
      const safeId = validateExternalBlobSegment("attachmentId", attachmentId);
      const root = await getRoot();
      const baseDir = await root.getDirectoryHandle(rootDirName, { create: true });
      const nsDir = await baseDir.getDirectoryHandle(safeNs, { create: true });
      const fileHandle = await nsDir.getFileHandle(safeId, { create: true });
      await writeOpfsFileBytes(fileHandle, bytes);
      return `${OPFS_REF_PREFIX}${rootDirName}/${safeNs}/${safeId}`;
    },

    async get(ref: string): Promise<Uint8Array> {
      const { namespace, attachmentId } = parseOpfsRef(ref, rootDirName);
      const root = await getRoot();
      const baseDir = await root.getDirectoryHandle(rootDirName, { create: false });
      const nsDir = await baseDir.getDirectoryHandle(namespace, { create: false });
      const fileHandle = await nsDir.getFileHandle(attachmentId, { create: false });
      const file = await fileHandle.getFile();
      const buffer = await file.arrayBuffer();
      return new Uint8Array(buffer);
    },

    async delete(ref: string): Promise<void> {
      const { namespace, attachmentId } = parseOpfsRef(ref, rootDirName);
      const root = await getRoot();
      try {
        const baseDir = await root.getDirectoryHandle(rootDirName, { create: false });
        const nsDir = await baseDir.getDirectoryHandle(namespace, { create: false });
        await nsDir.removeEntry(attachmentId);
      } catch (err) {
        if (!isNotFoundError(err)) {
          throw err;
        }
      }
    },

    async clearNamespace(namespace: string): Promise<void> {
      const safeNs = validateExternalBlobSegment("namespace", namespace);
      const root = await getRoot();
      try {
        const baseDir = await root.getDirectoryHandle(rootDirName, { create: false });
        await baseDir.removeEntry(safeNs, { recursive: true });
      } catch (err) {
        if (!isNotFoundError(err)) {
          throw err;
        }
      }
    },

    async listNamespaceRefs(namespace: string): Promise<readonly string[]> {
      const safeNs = validateExternalBlobSegment("namespace", namespace);
      const root = await getRoot();
      let nsDir: OpfsDirectoryHandleLike;
      try {
        const baseDir = await root.getDirectoryHandle(rootDirName, { create: false });
        nsDir = await baseDir.getDirectoryHandle(safeNs, { create: false });
      } catch (err) {
        if (isNotFoundError(err)) {
          return [];
        }
        throw err;
      }
      if (typeof nsDir.keys !== "function") {
        return [];
      }
      const refs: string[] = [];
      for await (const name of nsDir.keys()) {
        if (!isValidExternalBlobSegment(name)) {
          continue;
        }
        refs.push(`${OPFS_REF_PREFIX}${rootDirName}/${safeNs}/${name}`);
      }
      return refs;
    },
  };
}

function resolveIdbFactory(explicit?: IDBFactory | null): IDBFactory {
  if (explicit) return explicit;
  if (typeof globalThis !== "undefined" && "indexedDB" in globalThis && globalThis.indexedDB) {
    return globalThis.indexedDB;
  }
  throw new Error("IndexedDB is unavailable for external blob storage fallback");
}

function openIdbBlobDatabase(idbFactory: IDBFactory, dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = idbFactory.open(dbName, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_BLOB_STORE_NAME)) {
        db.createObjectStore(IDB_BLOB_STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error(`Failed to open IDB blob database "${dbName}"`));
    request.onblocked = () =>
      reject(new Error(`Opening IDB blob database "${dbName}" was blocked`));
  });
}

export function runIdbRequest<T>(request: IDBRequest<T>, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error(`IDB request failed: ${label}`));
  });
}

function awaitIdbTransaction<T>(
  tx: IDBTransaction,
  requestPromise: Promise<T>,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let requestSettled = false;
    let requestResolved = false;
    let txCompleted = false;
    let requestValue!: T;

    const clearHandlers = (): void => {
      tx.oncomplete = null;
      tx.onerror = null;
      tx.onabort = null;
    };
    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      clearHandlers();
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const succeedIfReady = (): void => {
      if (settled || !requestResolved || !txCompleted) return;
      settled = true;
      clearHandlers();
      resolve(requestValue);
    };

    tx.oncomplete = () => {
      txCompleted = true;
      succeedIfReady();
    };
    tx.onerror = () => {
      // Request errors bubble synchronously to tx.onerror before requestPromise's microtask
      // rejection runs, often while tx.error is still null. Defer to requestPromise so callers
      // keep the original DOMException (e.g. QuotaExceededError).
      if (!requestSettled && tx.error === null) return;
      fail(tx.error ?? new Error(`IDB transaction failed: ${label}`));
    };
    tx.onabort = () => {
      fail(tx.error ?? new Error(`IDB transaction aborted: ${label}`));
    };

    void requestPromise.then(
      (value) => {
        requestSettled = true;
        requestValue = value;
        requestResolved = true;
        succeedIfReady();
      },
      (err: unknown) => {
        requestSettled = true;
        fail(err);
      },
    );
  });
}

export function deleteIdbDatabaseExplicit(
  idbFactory: IDBFactory,
  dbName: string,
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const request = idbFactory.deleteDatabase(dbName);
    request.onsuccess = () => resolve(true);
    request.onerror = () =>
      reject(request.error ?? new Error(`Failed to delete IndexedDB "${dbName}"`));
    request.onblocked = () =>
      reject(new Error(`Deleting IndexedDB "${dbName}" was blocked by an open handle`));
  });
}

function coerceIdbStoredBytes(raw: unknown, ref: string): Uint8Array {
  if (raw instanceof Uint8Array) {
    return new Uint8Array(raw);
  }
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw);
  }
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  throw new Error(`Missing or invalid external blob payload in IDB for ref "${ref}"`);
}

/**
 * Private-browsing / `IDBBatchAtomicVFS` sidecar implementation of `ExternalBlobStorage` using
 * per-namespace IndexedDB databases (`inkade-blobs-${namespace}`).
 */
export function createIdbExternalBlobStorage(
  options?: IdbBlobStorageOptions,
): ExternalBlobStorage {
  const dbNamePrefix = options?.dbNamePrefix ?? DEFAULT_IDB_BLOB_DB_PREFIX;

  function dbNameForNamespace(namespace: string): string {
    return `${dbNamePrefix}${validateExternalBlobSegment("namespace", namespace)}`;
  }

  return {
    async put(namespace: string, attachmentId: AttachmentId, bytes: Uint8Array): Promise<string> {
      const safeNs = validateExternalBlobSegment("namespace", namespace);
      const safeId = validateExternalBlobSegment("attachmentId", attachmentId);
      const idbFactory = resolveIdbFactory(options?.idbFactory);
      const db = await openIdbBlobDatabase(idbFactory, dbNameForNamespace(safeNs));
      try {
        const tx = db.transaction(IDB_BLOB_STORE_NAME, "readwrite");
        const store = tx.objectStore(IDB_BLOB_STORE_NAME);
        await awaitIdbTransaction(
          tx,
          runIdbRequest(store.put(new Uint8Array(bytes), safeId), `put(${safeId})`),
          `put(${safeId})`,
        );
        return `${IDB_REF_PREFIX}${safeNs}/${safeId}`;
      } finally {
        db.close();
      }
    },

    async get(ref: string): Promise<Uint8Array> {
      const { namespace, attachmentId } = parseIdbRef(ref);
      const idbFactory = resolveIdbFactory(options?.idbFactory);
      const db = await openIdbBlobDatabase(idbFactory, dbNameForNamespace(namespace));
      try {
        const tx = db.transaction(IDB_BLOB_STORE_NAME, "readonly");
        const store = tx.objectStore(IDB_BLOB_STORE_NAME);
        const raw: unknown = await runIdbRequest(store.get(attachmentId), `get(${attachmentId})`);
        return coerceIdbStoredBytes(raw, ref);
      } finally {
        db.close();
      }
    },

    async delete(ref: string): Promise<void> {
      const { namespace, attachmentId } = parseIdbRef(ref);
      const idbFactory = resolveIdbFactory(options?.idbFactory);
      const db = await openIdbBlobDatabase(idbFactory, dbNameForNamespace(namespace));
      try {
        const tx = db.transaction(IDB_BLOB_STORE_NAME, "readwrite");
        const store = tx.objectStore(IDB_BLOB_STORE_NAME);
        await awaitIdbTransaction(
          tx,
          runIdbRequest(store.delete(attachmentId), `delete(${attachmentId})`),
          `delete(${attachmentId})`,
        );
      } finally {
        db.close();
      }
    },

    async clearNamespace(namespace: string): Promise<void> {
      const safeNs = validateExternalBlobSegment("namespace", namespace);
      const idbFactory = resolveIdbFactory(options?.idbFactory);
      const db = await openIdbBlobDatabase(idbFactory, dbNameForNamespace(safeNs));
      try {
        const tx = db.transaction(IDB_BLOB_STORE_NAME, "readwrite");
        const store = tx.objectStore(IDB_BLOB_STORE_NAME);
        await awaitIdbTransaction(
          tx,
          runIdbRequest(store.clear(), `clearNamespace(${safeNs})`),
          `clearNamespace(${safeNs})`,
        );
      } finally {
        db.close();
      }
    },

    async listNamespaceRefs(namespace: string): Promise<readonly string[]> {
      const safeNs = validateExternalBlobSegment("namespace", namespace);
      const idbFactory = resolveIdbFactory(options?.idbFactory);
      const dbName = dbNameForNamespace(safeNs);
      // Avoid opening a missing IDB database, which would materialize an empty store on disk.
      if (typeof idbFactory.databases !== "function") {
        return [];
      }
      const existing = await idbFactory.databases();
      if (!existing.some((info) => info.name === dbName)) {
        return [];
      }
      const db = await openIdbBlobDatabase(idbFactory, dbName);
      try {
        if (!db.objectStoreNames.contains(IDB_BLOB_STORE_NAME)) {
          return [];
        }
        const tx = db.transaction(IDB_BLOB_STORE_NAME, "readonly");
        const store = tx.objectStore(IDB_BLOB_STORE_NAME);
        const keys = await runIdbRequest(store.getAllKeys(), `listNamespaceRefs(${safeNs})`);
        return keys
          .filter((key): key is string => typeof key === "string" && isValidExternalBlobSegment(key))
          .map((key) => `${IDB_REF_PREFIX}${safeNs}/${key}`);
      } finally {
        db.close();
      }
    },
  };
}

/**
 * Dual-mode Web external blob storage routing writes according to active SQLite VFS (`opfs` or
 * `idb`) while dispatching reads/deletes by ref prefix (`opfs:` vs `idb:`) fail-closed.
 */
export function createBrowserExternalBlobStorage(
  options?: BrowserExternalBlobStorageOptions,
): ExternalBlobStorage {
  const opfsStorage = createOpfsExternalBlobStorage(options?.opfs);
  const idbStorage = createIdbExternalBlobStorage(options?.idb);
  const mode = options?.mode ?? "opfs";

  function storageForRef(ref: string): ExternalBlobStorage {
    if (ref.startsWith(OPFS_REF_PREFIX)) return opfsStorage;
    if (ref.startsWith(IDB_REF_PREFIX)) return idbStorage;
    throw new Error(`Unsupported external blob storage ref prefix: "${ref}"`);
  }

  return {
    put(namespace: string, attachmentId: AttachmentId, bytes: Uint8Array): Promise<string> {
      return mode === "idb"
        ? idbStorage.put(namespace, attachmentId, bytes)
        : opfsStorage.put(namespace, attachmentId, bytes);
    },

    get(ref: string): Promise<Uint8Array> {
      return storageForRef(ref).get(ref);
    },

    delete(ref: string): Promise<void> {
      return storageForRef(ref).delete(ref);
    },

    async clearNamespace(namespace: string): Promise<void> {
      const errors: unknown[] = [];
      try {
        await opfsStorage.clearNamespace(namespace);
      } catch (err) {
        if (!isNotFoundError(err)) {
          errors.push(err);
        }
      }
      if (mode === "idb") {
        try {
          await idbStorage.clearNamespace(namespace);
        } catch (err) {
          errors.push(err);
        }
      } else {
        const idbFactory =
          options?.idb?.idbFactory ??
          (typeof globalThis !== "undefined" && "indexedDB" in globalThis
            ? globalThis.indexedDB
            : null);
        if (idbFactory) {
          const safeNs = validateExternalBlobSegment("namespace", namespace);
          const dbName = `${options?.idb?.dbNamePrefix ?? DEFAULT_IDB_BLOB_DB_PREFIX}${safeNs}`;
          try {
            await deleteIdbDatabaseExplicit(idbFactory, dbName);
          } catch (err) {
            errors.push(err);
          }
        }
      }
      if (errors.length > 0) {
        throw errors.length === 1
          ? errors[0]
          : new AggregateError(errors, `Failed clearing external blob namespace "${namespace}"`);
      }
    },

    async listNamespaceRefs(namespace: string): Promise<readonly string[]> {
      const hasOpfs =
        mode === "opfs" ||
        Boolean(options?.opfs?.getRoot) ||
        (typeof navigator !== "undefined" &&
          "storage" in navigator &&
          typeof navigator.storage?.getDirectory === "function");
      const hasIdb =
        mode === "idb" ||
        Boolean(options?.idb?.idbFactory) ||
        (typeof globalThis !== "undefined" &&
          "indexedDB" in globalThis &&
          Boolean(globalThis.indexedDB));
      const [opfsRefs, idbRefs] = await Promise.all([
        hasOpfs && opfsStorage.listNamespaceRefs
          ? opfsStorage.listNamespaceRefs(namespace)
          : Promise.resolve([]),
        hasIdb && idbStorage.listNamespaceRefs
          ? idbStorage.listNamespaceRefs(namespace)
          : Promise.resolve([]),
      ]);
      return [...new Set([...opfsRefs, ...idbRefs])];
    },
  };
}
