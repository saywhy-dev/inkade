import type { EffectiveTheme } from "@inkade/core/pure";
import {
  ARTIFACT_DEFAULT_HEIGHT_PX,
  ARTIFACT_MAX_HEIGHT_PX,
  ARTIFACT_MIN_HEIGHT_PX,
  clamp,
  READER_PAPER_MODES,
} from "@inkade/core/pure";
import type { ReaderPaperModePref } from "@inkade/core";
import { useEffect, useState } from "react";
import {
  createInkadeLightRemarkPlugins,
  createInkadeMarkdownUrlTransform,
} from "../../markdown/syntax.ts";

export const ARTIFACT_FALLBACK_REMARK_PLUGINS = createInkadeLightRemarkPlugins({
  includeInkadeSyntax: false,
});

export const artifactFallbackUrlTransform = createInkadeMarkdownUrlTransform({
  allowInkadeSchemes: false,
});

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  return (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "[::1]" ||
    lower.endsWith(".localhost")
  );
}

/**
 * Detects when the user visits Inkade over a non-loopback origin (e.g., remote reverse proxy)
 * while the server issues a loopback/localhost sandbox URL that the remote browser cannot reach.
 */
export function isRemoteProxyLoopbackSandbox(
  sandboxOrigin: string,
  currentHostname?: string,
): boolean {
  const activeHost =
    currentHostname ?? (typeof window !== "undefined" ? window.location.hostname : "");
  if (!activeHost || isLoopbackHostname(activeHost)) return false;
  try {
    const sandboxHost = new URL(sandboxOrigin).hostname;
    return Boolean(sandboxHost && isLoopbackHostname(sandboxHost));
  } catch {
    // intentional-fallback: invalid sandboxOrigin URL falls back to normal iframe handling
    return false;
  }
}

export function resolveArtifactHeightPx(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
    return ARTIFACT_DEFAULT_HEIGHT_PX;
  }
  return clamp(Math.round(raw), ARTIFACT_MIN_HEIGHT_PX, ARTIFACT_MAX_HEIGHT_PX);
}

export function buildSandboxThemePayload(theme: EffectiveTheme, paper: ReaderPaperModePref) {
  if (theme === "dark") {
    return {
      mode: "dark" as const,
      paper,
      tokens: {
        bg: "#141517",
        fg: "#eeeeef",
        muted: "#9b9ea8",
        border: "rgba(255, 255, 255, 0.1)",
        surface: "#1b1d22",
        accent: "#60a5fa",
        codeBg: "#1e2026",
      },
    };
  }
  if (paper === READER_PAPER_MODES.byKey.Sepia) {
    return {
      mode: "light" as const,
      paper,
      tokens: {
        bg: "#fbf8f1",
        fg: "#2b251e",
        muted: "#625648",
        border: "rgba(120, 96, 62, 0.16)",
        surface: "#f4efe4",
        accent: "#5c4a32",
        codeBg: "#efe8d8",
      },
    };
  }
  return {
    mode: "light" as const,
    paper,
    tokens: {
      bg: "#ffffff",
      fg: "#171717",
      muted: "#6b6f76",
      border: "rgba(0, 0, 0, 0.08)",
      surface: "#f5f5f5",
      accent: "#171717",
      codeBg: "#f8f8f9",
    },
  };
}

export function formatArtifactSourceTime(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  try {
    return new Intl.DateTimeFormat(undefined, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(parsed));
  } catch {
    // intentional-fallback: best-effort operation failed; use safe fallback value
    return iso;
  }
}

export function useArtifactPaperMode(explicitPaperMode?: ReaderPaperModePref): ReaderPaperModePref {
  const [domPaperMode, setDomPaperMode] = useState<ReaderPaperModePref>(() => {
    if (
      typeof document !== "undefined" &&
      document.documentElement.dataset.paper === READER_PAPER_MODES.byKey.Sepia
    ) {
      return READER_PAPER_MODES.byKey.Sepia;
    }
    return READER_PAPER_MODES.byKey.Default;
  });

  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const sync = () => {
      setDomPaperMode(
        root.dataset.paper === READER_PAPER_MODES.byKey.Sepia
          ? READER_PAPER_MODES.byKey.Sepia
          : READER_PAPER_MODES.byKey.Default,
      );
    };
    sync();
    if (typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-paper"] });
    return () => observer.disconnect();
  }, []);

  return explicitPaperMode === READER_PAPER_MODES.byKey.Sepia ||
    domPaperMode === READER_PAPER_MODES.byKey.Sepia
    ? READER_PAPER_MODES.byKey.Sepia
    : READER_PAPER_MODES.byKey.Default;
}
