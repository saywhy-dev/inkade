import { asDocumentId } from "@inkade/core";
import { YjsDocumentSyncClient, type YjsSyncConnectionStatus } from "@inkade/sdk/sync";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";

export type InkadeYjsSyncStatus = YjsSyncConnectionStatus;

export interface UseInkadeYjsSyncOptions {
  readonly docId: string;
  readonly ydoc?: Y.Doc | undefined;
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly enableIndexedDb?: boolean | undefined;
  readonly autoConnect?: boolean | undefined;
}

export interface UseInkadeYjsSyncResult {
  readonly ydoc: Y.Doc;
  readonly status: InkadeYjsSyncStatus;
  readonly synced: boolean;
  readonly error: string | null;
  readonly connect: () => void;
  readonly disconnect: () => void;
}

export function useInkadeYjsSync(options: UseInkadeYjsSyncOptions): UseInkadeYjsSyncResult {
  const {
    docId,
    ydoc: externalDoc,
    baseUrl,
    token,
    enableIndexedDb = true,
    autoConnect = true,
  } = options;

  const ydoc = useMemo(
    () => externalDoc ?? new Y.Doc({ meta: { docId } }),
    [externalDoc, docId],
  );
  const [status, setStatus] = useState<InkadeYjsSyncStatus>("disconnected");
  const [synced, setSynced] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clientRef = useRef<YjsDocumentSyncClient | null>(null);

  const client = useMemo(
    () =>
      new YjsDocumentSyncClient({
        docId: asDocumentId(docId),
        ydoc,
        baseUrl,
        token,
        enableIndexedDb,
        onSync: () => setSynced(true),
        onError: (err) => setError(err.message),
      }),
    [baseUrl, docId, enableIndexedDb, token, ydoc],
  );
  clientRef.current = client;

  const disconnect = useCallback(() => {
    void clientRef.current?.disconnect();
  }, []);

  const connect = useCallback(() => {
    setError(null);
    void clientRef.current?.connect();
  }, []);

  useEffect(() => {
    setStatus(client.getStatus());
    setSynced(client.synced);
    const unsub = client.subscribeStatus(setStatus);

    if (autoConnect) {
      setError(null);
      void client.connect();
    }

    return () => {
      unsub();
      void client.disconnect();
      if (!externalDoc) {
        ydoc.destroy();
      }
    };
  }, [autoConnect, client, externalDoc, ydoc]);

  return {
    ydoc,
    status,
    synced,
    error,
    connect,
    disconnect,
  };
}
