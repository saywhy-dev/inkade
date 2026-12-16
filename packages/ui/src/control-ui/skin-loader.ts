import { DEFAULT_INKADE_SKIN_ID, type InkadeSkinId } from "./skin-ids.ts";

interface SkinLoaderState {
  readonly loadedSkins: Set<InkadeSkinId>;
  readonly pendingLoads: Map<InkadeSkinId, Promise<void>>;
}

function createSkinLoaderState(): SkinLoaderState {
  return {
    loadedSkins: new Set<InkadeSkinId>([DEFAULT_INKADE_SKIN_ID]),
    pendingLoads: new Map<InkadeSkinId, Promise<void>>(),
  };
}

let loaderState = createSkinLoaderState();

/** Test-only reset for module-level lazy skin loader cache (keeps test files order-independent). */
export function resetControlUiSkinLoaderForTests(): void {
  loaderState = createSkinLoaderState();
}

async function importSkinStylesheet(skinId: InkadeSkinId): Promise<void> {
  switch (skinId) {
    case "inkade":
      return;
    case "minimal":
      await import("./skins/minimal.ts");
      return;
    case "modern-apple":
      await import("./skins/modern-apple.ts");
      return;
    case "linear":
      await import("./skins/linear.ts");
      return;
    case "sketch":
      await import("./skins/sketch.ts");
      return;
    case "cuicui":
      await import("./skins/cuicui.ts");
      return;
    case "mastra":
      await import("./skins/mastra.ts");
      return;
    case "rig":
      await import("./skins/rig.ts");
      return;
    case "xp":
      await import("./skins/xp.ts");
      return;
    case "windows-98":
      await import("./skins/windows-98.ts");
      return;
  }
}

function isNonBrowserNodeSsr(): boolean {
  return (
    typeof document === "undefined" &&
    typeof (globalThis as { readonly Bun?: unknown }).Bun === "undefined"
  );
}

/**
 * Returns true if the stylesheet for `skinId` is already loaded.
 * The default `inkade` skin is bundled statically in `control-ui.css` and is always loaded.
 */
export function isControlUiSkinLoaded(skinId: InkadeSkinId): boolean {
  return loaderState.loadedSkins.has(skinId);
}

/**
 * Lazily loads the self-contained CSS chunk for a non-default Control UI skin.
 * Idempotent: concurrent callers share the in-flight Promise and resolved skins are cached.
 * Resolves immediately with zero network/import work for the default `inkade` skin.
 */
export function loadControlUiSkinCss(skinId: InkadeSkinId): Promise<void> {
  const state = loaderState;
  if (state.loadedSkins.has(skinId)) {
    return Promise.resolve();
  }
  if (isNonBrowserNodeSsr()) {
    return Promise.resolve();
  }
  const existing = state.pendingLoads.get(skinId);
  if (existing) {
    return existing;
  }

  const promise = importSkinStylesheet(skinId)
    .then(() => {
      if (loaderState !== state) return;
      state.loadedSkins.add(skinId);
      if (state.pendingLoads.get(skinId) === promise) {
        state.pendingLoads.delete(skinId);
      }
    })
    .catch((error: unknown) => {
      if (loaderState === state && state.pendingLoads.get(skinId) === promise) {
        state.pendingLoads.delete(skinId);
      }
      throw error;
    });

  state.pendingLoads.set(skinId, promise);
  return promise;
}

/**
 * Best-effort eager warm-up for a Control UI skin CSS chunk (e.g. on dropdown hover/focus).
 * Swallows transient network errors so preview interactions never trigger unhandled rejections.
 */
export function preloadControlUiSkinCss(skinId: InkadeSkinId): void {
  if (loaderState.loadedSkins.has(skinId) || loaderState.pendingLoads.has(skinId)) {
    return;
  }
  void loadControlUiSkinCss(skinId).catch(() => {
    /* Preloading is best-effort; active skin selection will retry on demand. */
  });
}
