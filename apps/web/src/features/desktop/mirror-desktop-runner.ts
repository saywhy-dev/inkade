import {
  createTauriMirrorFileSystem,
  detectTauriRuntime,
  runMarkdownEscapeMirror,
  type MarkdownMirrorRunResult,
  type MarkdownMirrorSpace,
} from "@inkade/desktop/bridge";
import type { InkadeClient } from "@inkade/sdk";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { collectMirrorDocuments } from "./mirror-documents.ts";

/**
 * Real directory mirroring exists only under the authorized Tauri host. Web callers must use
 * the verifiable snapshot exporter instead; there is no fake in-memory directory here.
 */
export async function runDesktopMarkdownMirror(input: {
  readonly client: InkadeClient;
  readonly spaces: readonly MarkdownMirrorSpace[];
  readonly replicaStore?: LocalReplicaStore | null | undefined;
  readonly targetDir: string;
}): Promise<MarkdownMirrorRunResult> {
  const runtime = detectTauriRuntime();
  if (!runtime) {
    throw new Error("Real directory mirroring requires the Inkade desktop host.");
  }
  const fs = createTauriMirrorFileSystem(runtime);
  const authorizedRoot = await fs.authorizeRoot(input.targetDir);
  return await runMarkdownEscapeMirror({
    targetDir: authorizedRoot,
    fs,
    spaces: input.spaces,
    pullAllDocuments: () => collectMirrorDocuments(input.client, input.replicaStore),
  });
}
