import type { ObjectReplicaController, ObjectReplicaSnapshot } from "@inkade/client-runtime/controllers";
import { createContext, useContext } from "react";
import type { InkadeAttachmentResolver } from "../../lib/attachment-resolver.ts";
import type { PwaUpdateSnapshot } from "../../lib/pwa-update.ts";
import type { WebSyncRuntime, WebSyncRuntimeSnapshot } from "../../lib/sync-runtime.ts";

export interface WebSyncActionsValue {
  readonly runtime: WebSyncRuntime;
  readonly objectReplica: ObjectReplicaController;
  readonly attachmentResolver: InkadeAttachmentResolver;
  readonly isLocalStorageDegraded: boolean;
  readonly setConflictDrawerOpen: (open: boolean) => void;
  readonly openConflictMutation: (mutationId: string) => void;
  readonly dismissSafariItp: () => void;
  readonly applyPwaUpdateSafely: () => Promise<void>;
  readonly retryStart: () => Promise<void>;
  readonly triggerSyncNow: () => Promise<void>;
  readonly verifyAndRepairReplica: () => Promise<void>;
  readonly rebuildReplicaOnly: () => Promise<void>;
  readonly exportEscapeZip: () => Promise<void>;
  readonly exportEscapeMarkdown: () => Promise<void>;
  readonly requestPersistentStorage: () => Promise<void>;
}

export interface WebSyncSnapshotValue {
  readonly replicaSnapshot: ObjectReplicaSnapshot;
  readonly snapshot: WebSyncRuntimeSnapshot;
  readonly pwaUpdate: PwaUpdateSnapshot;
  readonly conflictDrawerOpen: boolean;
  readonly focusedConflictMutationId: string | null;
  readonly safariItpDismissed: boolean;
}

export const WebSyncActionsContext = createContext<WebSyncActionsValue | null>(null);
export const WebSyncSnapshotContext = createContext<WebSyncSnapshotValue | null>(null);

export function useWebSyncActions(): WebSyncActionsValue | null {
  return useContext(WebSyncActionsContext);
}

export function useWebSyncSnapshot(): WebSyncSnapshotValue | null {
  return useContext(WebSyncSnapshotContext);
}
