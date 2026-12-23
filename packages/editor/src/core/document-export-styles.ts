import type { EffectiveTheme } from "@inkade/core/pure";
import { escapeHtml, READER_FONT_FAMILIES, READER_FONT_SIZES, READER_PAPER_MODES } from "@inkade/core/pure";
import type { ReaderFontFamilyPref, ReaderFontSizePref, ReaderPaperModePref } from "@inkade/core";

function resolveFontStack(font: ReaderFontFamilyPref): string {
  if (font === READER_FONT_FAMILIES.byKey.Serif) {
    return 'Georgia, Cambria, "Songti SC", "Noto Serif CJK SC", "Times New Roman", serif';
  }
  if (font === READER_FONT_FAMILIES.byKey.Mono) {
    return '"SFMono-Regular", ui-monospace, "JetBrains Mono", Menlo, Monaco, Consolas, monospace';
  }
  return '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans CJK SC", system-ui, sans-serif';
}

function resolveFontSizePx(fontSize: ReaderFontSizePref): string {
  if (fontSize === READER_FONT_SIZES.byKey.Sm) return "15px";
  if (fontSize === READER_FONT_SIZES.byKey.Lg) return "18px";
  return "16px";
}

export interface ExportSurfacePalette {
  readonly bg: string;
  readonly fg: string;
  readonly muted: string;
  readonly border: string;
  readonly codeBg: string;
  readonly accent: string;
}

export function resolveSurfacePalette(
  theme: EffectiveTheme,
  paperMode: ReaderPaperModePref,
): ExportSurfacePalette {
  if (paperMode === READER_PAPER_MODES.byKey.Sepia) {
    if (theme === "dark") {
      return {
        bg: "#161411",
        fg: "#e6dec8",
        muted: "#a99e87",
        border: "#2c2720",
        codeBg: "#211d17",
        accent: "#d99b52",
      };
    }
    return {
      bg: "#fbf8f1",
      fg: "#2b251e",
      muted: "#6e6556",
      border: "#e8dfc9",
      codeBg: "#f2ebdc",
      accent: "#9f580a",
    };
  }
  if (theme === "dark") {
    return {
      bg: "#131316",
      fg: "#f4f4f6",
      muted: "#a1a1aa",
      border: "#27272a",
      codeBg: "#1c1c21",
      accent: "#818cf8",
    };
  }
  return {
    bg: "#ffffff",
    fg: "#18181b",
    muted: "#71717a",
    border: "#e4e4e7",
    codeBg: "#f4f4f5",
    accent: "#4f46e5",
  };
}

export function buildStandaloneExportStylesheet(params: {
  readonly theme: EffectiveTheme;
  readonly palette: ExportSurfacePalette;
  readonly font: ReaderFontFamilyPref;
  readonly fontSize: ReaderFontSizePref;
  readonly measure: string;
}): string {
  const { theme, palette, font, fontSize, measure } = params;
  return `    :root {
      color-scheme: ${theme};
      --bg: ${palette.bg};
      --fg: ${palette.fg};
      --muted: ${palette.muted};
      --border: ${palette.border};
      --code-bg: ${palette.codeBg};
      --accent: ${palette.accent};
      --font-body: ${resolveFontStack(font)};
      --measure: ${measure === "full" ? "100%" : escapeHtml(measure)};
      --font-size: ${resolveFontSizePx(fontSize)};
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--fg);
      font-family: var(--font-body);
      font-size: var(--font-size);
      line-height: 1.75;
      -webkit-font-smoothing: antialiased;
    }
    main.inkade-export-sheet {
      max-width: var(--measure);
      margin: 0 auto;
      padding: 48px 28px 80px;
    }
    header.inkade-export-header {
      margin-bottom: 28px;
      padding-bottom: 18px;
      border-bottom: 1px solid var(--border);
    }
    h1.inkade-export-title {
      font-size: 2.125rem;
      line-height: 1.25;
      font-weight: 700;
      margin: 0 0 10px 0;
      letter-spacing: -0.02em;
    }
    .inkade-export-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 0.8125rem;
      color: var(--muted);
    }
    .inkade-tag, .inkade-wikilink-pill {
      display: inline-flex;
      align-items: center;
      border-radius: 5px;
      padding: 1px 6px;
      background: var(--code-bg);
      color: var(--fg);
      font-size: 0.85em;
    }
    .inkade-prose h1 { font-size: 1.75em; line-height: 1.3; margin: 1.4em 0 0.5em; }
    .inkade-prose h2 { font-size: 1.375em; line-height: 1.35; margin: 1.3em 0 0.5em; }
    .inkade-prose h3 { font-size: 1.15em; line-height: 1.4; margin: 1.1em 0 0.4em; }
    .inkade-prose p { margin: 0.85em 0; }
    .inkade-prose a { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
    .inkade-prose blockquote {
      margin: 1.1em 0;
      padding: 0.25em 1em;
      border-left: 3px solid var(--border);
      color: var(--muted);
    }
    .inkade-prose code {
      font-family: "SFMono-Regular", ui-monospace, Menlo, Consolas, monospace;
      font-size: 0.875em;
      background: var(--code-bg);
      padding: 0.15em 0.35em;
      border-radius: 4px;
    }
    .inkade-prose pre {
      background: var(--code-bg);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 14px 16px;
      overflow-x: auto;
      font-size: 0.875em;
      line-height: 1.55;
    }
    .inkade-prose pre code { background: transparent; padding: 0; }
    .inkade-prose hr { border: 0; border-top: 1px solid var(--border); margin: 1.8em 0; }
    .inkade-prose ul, .inkade-prose ol { padding-left: 1.5em; margin: 0.75em 0; }
    .inkade-prose ul[data-type="taskList"] { list-style: none; padding-left: 0.25em; }
    .inkade-prose ul[data-type="taskList"] li { display: flex; align-items: baseline; gap: 0.5em; }
    .inkade-prose table { width: 100%; border-collapse: collapse; margin: 1.2em 0; font-size: 0.92em; }
    .inkade-prose th, .inkade-prose td { border: 1px solid var(--border); padding: 7px 10px; text-align: left; }
    .inkade-prose th { background: var(--code-bg); font-weight: 600; }
    .inkade-prose .inkade-callout {
      border: 1px solid var(--border);
      background: var(--code-bg);
      border-radius: 8px;
      padding: 12px 14px;
      margin: 1.1em 0;
    }
    .inkade-prose .inkade-callout-header {
      font-size: 0.75em;
      font-weight: 700;
      letter-spacing: 0.06em;
      margin-bottom: 4px;
      color: var(--accent);
    }
    .inkade-prose .inkade-callout-body > p:first-child { margin-top: 0; }
    .inkade-prose .inkade-callout-body > p:last-child { margin-bottom: 0; }
    .inkade-prose .inkade-columns {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      margin: 1.2em 0;
    }
    .inkade-prose .inkade-toggle {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px 12px;
      margin: 1em 0;
    }
    .inkade-prose .inkade-pending-card {
      border: 1px dashed var(--border);
      background: var(--code-bg);
      border-radius: 10px;
      padding: 12px 14px;
      margin: 1.1em 0;
    }
    .inkade-prose .inkade-pending-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 6px;
      font-size: 0.78em;
      color: var(--muted);
    }
    .inkade-prose .inkade-pending-badge {
      font-weight: 600;
      color: var(--accent);
    }
    .inkade-prose .inkade-pending-id {
      font-family: "SFMono-Regular", ui-monospace, Menlo, Consolas, monospace;
      opacity: 0.8;
    }
    .inkade-prose .inkade-pending-label {
      font-size: 0.92em;
      color: var(--fg);
    }
    @media (max-width: 640px) {
      .inkade-prose .inkade-columns { grid-template-columns: 1fr; }
    }
    @media print {
      main.inkade-export-sheet { max-width: none; padding: 0; }
    }`;
}
