import {
  clearTauriMirrorAuthorizedState,
  createTauriMirrorFileSystem,
  detectTauriRuntime,
  runMarkdownEscapeMirror,
  type MarkdownMirrorRunResult,
  type MarkdownMirrorSpace,
} from "@inkade/desktop/bridge";
import type { InkadeClient } from "@inkade/sdk";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { collectMirrorDocuments } from "./mirror-documents.ts";

const sessionPickerHandles = new Map<string, string>();

/** Stores a session-scoped handle returned by the native folder picker for `targetDir`. */
export function registerPickedMirrorHandle(targetDir: string, handle: string): void {
  const cleanDir = targetDir.trim();
  const cleanHandle = handle.trim();
  if (!cleanDir || !cleanHandle) return;
  sessionPickerHandles.set(cleanDir, cleanHandle);
}

/** Returns the session-scoped native picker handle bound to `targetDir`, if picked in this session. */
export function getPickedMirrorHandle(targetDir: string): string | null {
  return sessionPickerHandles.get(targetDir.trim()) ?? null;
}

/** Drops all in-memory native picker handles and revokes Rust-side mirror state (e.g. on logout). */
export function clearPickedMirrorHandles(): Promise<void> {
  sessionPickerHandles.clear();
  const runtime = detectTauriRuntime();
  if (!runtime) {
    return Promise.resolve();
  }
  return clearTauriMirrorAuthorizedState(runtime).catch((err) => {
    console.warn("[desktop-mirror] failed clearing authorized mirror state", err);
  });
}

/**
 * Real directory mirroring exists only under the authorized Tauri host. Web callers must use
 * the verifiable snapshot exporter instead; there is no fake in-memory directory here.
 */
export async function runDesktopMarkdownMirror(input: {
  readonly client: InkadeClient;
  readonly spaces: readonly MarkdownMirrorSpace[];
  readonly replicaStore?: LocalReplicaStore | null | undefined;
  readonly targetDir: string;
  readonly pickerHandle?: string | undefined;
}): Promise<MarkdownMirrorRunResult> {
  const runtime = detectTauriRuntime();
  if (!runtime) {
    throw new Error("Real directory mirroring requires the Inkade desktop host.");
  }
  const handle = input.pickerHandle?.trim() || getPickedMirrorHandle(input.targetDir);
  if (!handle) {
    throw new Error(
      "Mirror target directory must be authorized via the native folder picker in this session.",
    );
  }
  const fs = createTauriMirrorFileSystem(runtime);
  const authorizedRoot = await fs.authorizeRoot(handle);
  return await runMarkdownEscapeMirror({
    targetDir: authorizedRoot,
    fs,
    spaces: input.spaces,
    pullAllDocuments: () => collectMirrorDocuments(input.client, input.replicaStore),
  });
}
