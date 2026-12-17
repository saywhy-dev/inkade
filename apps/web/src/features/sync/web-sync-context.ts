import type { ObjectReplicaController, ObjectReplicaSnapshot } from "@inkade/sdk";
import { createContext, useContext } from "react";
import type { InkadeAttachmentResolver } from "../../lib/attachment-resolver.ts";
import type { PwaUpdateSnapshot } from "../../lib/pwa-update.ts";
import type { WebSyncRuntime, WebSyncRuntimeSnapshot } from "../../lib/sync-runtime.ts";

export interface WebSyncContextValue {
  readonly runtime: WebSyncRuntime;
  readonly objectReplica: ObjectReplicaController;
  readonly replicaSnapshot: ObjectReplicaSnapshot;
  readonly attachmentResolver: InkadeAttachmentResolver;
  readonly snapshot: WebSyncRuntimeSnapshot;
  readonly pwaUpdate: PwaUpdateSnapshot;
  readonly conflictDrawerOpen: boolean;
  readonly focusedConflictMutationId: string | null;
  readonly setConflictDrawerOpen: (open: boolean) => void;
  readonly openConflictMutation: (mutationId: string) => void;
  readonly safariItpDismissed: boolean;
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

export const WebSyncContext = createContext<WebSyncContextValue | null>(null);

export function useOptionalWebSyncContext(): WebSyncContextValue | null {
  return useContext(WebSyncContext);
}
