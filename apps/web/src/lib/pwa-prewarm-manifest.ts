const CORE_PREWARM_CHUNK_RE =
  /(?:^|\/)assets\/(?:vendor-(?:tiptap|markdown|structured)-|(?:AuthenticatedWorkspaceRoot|DailyOutlineView|DocumentListView|TasksView|InboxView|TrashPage|DocumentWorkspaceHost|DocumentDetailView|DocumentDetailStage|GlobalCommandPalette|QuickCaptureDrawer|AppShell)[^/]*-)[^/]+\.(?:js|css)$/;

const HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE =
  /(?:^|\/)assets\/(?:vendor-(?:mermaid|katex|calendar|temporal|pdf|graph|tokenizer|shiki-)|(?:Settings[^/]*|OfflineSyncSettings|SyncAndMirrorSettings)-|icon-pack-|pdf\.worker|locale-en-us-)/;

// Already precached during SW install by Workbox `injectManifest.globPatterns`; omitting them from
// `prewarm-manifest.json` avoids downloading ~3 MB of shell assets a second time into `inkade-lazy-assets`.
const ALREADY_PRECACHED_SHELL_RE =
  /(?:^|\/)assets\/(?:index|vendor-(?:react|tanstack|base-ui|icons|i18n|forms)|preload-helper|sync-sqlite\.worker|wa-sqlite|OPFSCoopSyncVFS|FacadeVFS)-[^/]+\.(?:js|css|wasm)$/;

interface PrewarmBundleChunkLike {
  readonly type: string;
  readonly imports?: readonly string[] | undefined;
  readonly viteMetadata?: { readonly importedCss?: ReadonlySet<string> | undefined } | undefined;
}

/**
 * Collects the sorted list of lazy asset URLs to advertise in `prewarm-manifest.json` while
 * keeping Workbox shell assets and heavy on-demand chunks (`mermaid`, `katex`, `calendar`,
 * `temporal`, `Settings*`, etc.) out of eager warm-up, and preserving offline Markdown/structured
 * chunks (`vendor-markdown`, `vendor-structured`).
 */
export function collectPrewarmManifestUrls(
  bundle: Readonly<Record<string, PrewarmBundleChunkLike>>,
): string[] {
  const urls = new Set<string>();
  const visited = new Set<string>();

  const addChunkClosure = (fileName: string): void => {
    if (visited.has(fileName) || HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE.test(fileName)) {
      return;
    }
    visited.add(fileName);
    const asset = bundle[fileName];
    if (!asset || asset.type !== "chunk") return;
    if (!ALREADY_PRECACHED_SHELL_RE.test(fileName)) {
      urls.add(`./${fileName.replace(/^\.?\//, "")}`);
    }
    for (const dep of asset.imports ?? []) {
      addChunkClosure(dep);
    }
    const importedCss = asset.viteMetadata?.importedCss;
    if (importedCss) {
      for (const cssFile of importedCss) {
        if (
          !HEAVY_ON_DEMAND_PREWARM_EXCLUDE_RE.test(cssFile) &&
          !ALREADY_PRECACHED_SHELL_RE.test(cssFile)
        ) {
          urls.add(`./${cssFile.replace(/^\.?\//, "")}`);
        }
      }
    }
  };

  for (const [fileName, asset] of Object.entries(bundle)) {
    if (asset.type === "chunk" && CORE_PREWARM_CHUNK_RE.test(fileName)) {
      addChunkClosure(fileName);
    }
  }

  return [...urls].sort();
}
