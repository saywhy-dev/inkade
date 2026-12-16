import React, { createContext, useCallback, useContext, useMemo, useState } from "react";
import { useAppStore } from "../store/app-store.ts";

export interface EditorCanvasPoolContextValue {
  readonly isProviderMounted: boolean;
  readonly isPrewarmed: boolean;
  readonly prewarmedOrigin: string | null;
  readonly isBundledOffline: boolean;
  readonly markPrewarmed: (origin: string) => void;
}

const DEFAULT_POOL_CONTEXT: EditorCanvasPoolContextValue = {
  isProviderMounted: false,
  isPrewarmed: false,
  prewarmedOrigin: null,
  isBundledOffline: false,
  markPrewarmed: () => {
    /* Standalone mode when EditorCanvasPreloadProvider is not mounted. */
  },
};

const EditorCanvasPoolContext = createContext<EditorCanvasPoolContextValue>(DEFAULT_POOL_CONTEXT);

export interface EditorCanvasPreloadProviderProps {
  readonly children: React.ReactNode;
  readonly enabled?: boolean | undefined;
}

/**
 * Lightweight editor canvas pool metadata provider. Avoids mounting an idle background 1x1
 * WebView (which consumes RAM and triggers Android `WebView.destroy()` warnings) while keeping
 * origin prewarm tracking available to active `EditorCanvasWebView` instances.
 */
export function EditorCanvasPreloadProvider({
  children,
}: EditorCanvasPreloadProviderProps): React.ReactElement {
  const bundledShellOrigin = useAppStore((s) => s.bundledShellOrigin);
  const [prewarmedOrigin, setPrewarmedOrigin] = useState<string | null>(null);

  const markPrewarmed = useCallback((origin: string) => {
    setPrewarmedOrigin(origin);
  }, []);

  const contextValue = useMemo<EditorCanvasPoolContextValue>(
    () => ({
      isProviderMounted: true,
      isPrewarmed: prewarmedOrigin !== null,
      prewarmedOrigin,
      isBundledOffline: Boolean(bundledShellOrigin),
      markPrewarmed,
    }),
    [bundledShellOrigin, markPrewarmed, prewarmedOrigin],
  );

  return (
    <EditorCanvasPoolContext.Provider value={contextValue}>
      {children}
    </EditorCanvasPoolContext.Provider>
  );
}

/**
 * Reads the current editor canvas pool state. Safe to call even if `EditorCanvasPreloadProvider`
 * is not mounted.
 */
export function useEditorCanvasPool(): EditorCanvasPoolContextValue {
  return useContext(EditorCanvasPoolContext);
}
