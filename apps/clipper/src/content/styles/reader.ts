export const PAGE_UI_READER_CSS = `
.ink-reader-progress {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  z-index: 2147483645;
  transform-origin: left center;
  transform: scaleX(0);
  background: var(--reader-accent, var(--ink-accent-bg, #2563eb));
  pointer-events: none;
  will-change: transform;
}

.ink-reader-fontsize {
  font-size: 11.5px;
  min-width: 36px;
  text-align: center;
  opacity: 0.78;
  font-variant-numeric: tabular-nums;
}

.ink-reader-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2147483642;
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  outline: none;
  background: #ffffff;
  color: #171717;
  --reader-bg: #ffffff;
  --reader-fg: #171717;
  --reader-muted: #52525b;
  --reader-surface: rgba(255, 255, 255, 0.88);
  --reader-card: #f8f8f9;
  --reader-border: rgba(15, 23, 42, 0.09);
  --reader-link: #1d4ed8;
  --reader-accent: #18181b;
  --reader-code-bg: #f5f5f6;
}

.ink-reader-backdrop.sepia {
  background: #f9f5eb;
  color: #2b241c;
  --reader-bg: #f9f5eb;
  --reader-fg: #2b241c;
  --reader-muted: #6b5d4d;
  --reader-surface: rgba(246, 240, 227, 0.9);
  --reader-card: #f2ead9;
  --reader-border: rgba(120, 96, 62, 0.16);
  --reader-link: #9a3412;
  --reader-accent: #9a3412;
  --reader-code-bg: #efe7d6;
}

.ink-reader-backdrop.dimmed {
  background: #1d1f24;
  color: #e4e6eb;
  --reader-bg: #1d1f24;
  --reader-fg: #e4e6eb;
  --reader-muted: #9ca3af;
  --reader-surface: rgba(29, 31, 36, 0.9);
  --reader-card: #24272e;
  --reader-border: rgba(255, 255, 255, 0.1);
  --reader-link: #7dd3fc;
  --reader-accent: #7dd3fc;
  --reader-code-bg: #262932;
}

.ink-reader-backdrop.dark {
  background: #121316;
  color: #ededef;
  --reader-bg: #121316;
  --reader-fg: #ededef;
  --reader-muted: #9a9aa3;
  --reader-surface: rgba(18, 19, 22, 0.9);
  --reader-card: #1a1b1f;
  --reader-border: rgba(255, 255, 255, 0.09);
  --reader-link: #7dd3fc;
  --reader-accent: #7dd3fc;
  --reader-code-bg: #1a1b1f;
}

.ink-reader-bar {
  position: relative;
  flex-shrink: 0;
  width: 100%;
  box-sizing: border-box;
  z-index: 2147483644;
  height: 52px;
  padding: 0 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: var(--reader-surface);
  border-bottom: 1px solid var(--reader-border);
  backdrop-filter: blur(14px) saturate(1.15);
  transition: transform 180ms var(--ease-smooth-out), opacity 180ms var(--ease-smooth-out);
}

.ink-reader-backdrop.zen .ink-reader-bar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  transform: translateY(-100%);
  opacity: 0;
  pointer-events: none;
}

.ink-reader-backdrop.zen.zen-hover .ink-reader-bar,
.ink-reader-backdrop.zen .ink-reader-bar:focus-within {
  transform: translateY(0);
  opacity: 1;
  pointer-events: auto;
}

.ink-reader-scroll {
  flex: 1 1 0%;
  min-height: 0;
  width: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
}

@supports not selector(::-webkit-scrollbar) {
  .ink-reader-scroll,
  .ink-reader-rail,
  .ink-reader-rail-drawer,
  .ink-reader-article pre {
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--reader-fg) 26%, transparent) transparent;
  }
}

.ink-reader-scroll::-webkit-scrollbar,
.ink-reader-rail::-webkit-scrollbar,
.ink-reader-rail-drawer::-webkit-scrollbar,
.ink-reader-article pre::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

.ink-reader-scroll::-webkit-scrollbar-track,
.ink-reader-rail::-webkit-scrollbar-track,
.ink-reader-rail-drawer::-webkit-scrollbar-track,
.ink-reader-article pre::-webkit-scrollbar-track {
  background: transparent;
}

.ink-reader-scroll::-webkit-scrollbar-thumb,
.ink-reader-rail::-webkit-scrollbar-thumb,
.ink-reader-rail-drawer::-webkit-scrollbar-thumb,
.ink-reader-article pre::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--reader-fg) 26%, transparent);
  border-radius: 9999px;
}

.ink-reader-scroll::-webkit-scrollbar-thumb:hover,
.ink-reader-rail::-webkit-scrollbar-thumb:hover,
.ink-reader-rail-drawer::-webkit-scrollbar-thumb:hover,
.ink-reader-article pre::-webkit-scrollbar-thumb:hover {
  background: color-mix(in srgb, var(--reader-fg) 42%, transparent);
}

.ink-reader-zen-sensor {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 44px;
  z-index: 2147483643;
  pointer-events: auto;
}

.ink-reader-bar-group {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ink-reader-bar-title {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--reader-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 320px;
  opacity: 0;
  transition: opacity 160ms var(--ease-smooth-out);
}

.ink-reader-bar-title.visible {
  opacity: 1;
}

.ink-reader-bar-count {
  opacity: 0.75;
}

.ink-reader-shell {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: start;
  gap: 28px;
  max-width: 1380px;
  margin: 0 auto;
  padding: 36px 24px 112px;
}

@media (min-width: 1280px) {
  .ink-reader-shell.with-rail {
    grid-template-columns: 236px minmax(0, 1fr) 236px;
  }
}

.ink-reader-rail {
  display: none;
}

@media (min-width: 1280px) {
  .ink-reader-rail {
    display: flex;
    flex-direction: column;
    gap: 10px;
    position: sticky;
    top: 20px;
    max-height: calc(100vh - 96px);
    overflow-y: auto;
    padding-right: 4px;
  }
}

.ink-reader-rail-drawer {
  position: fixed;
  top: 52px;
  left: 0;
  bottom: 0;
  width: min(312px, 88vw);
  z-index: 2147483645;
  background: var(--reader-bg);
  border-right: 1px solid var(--reader-border);
  box-shadow: 12px 0 36px rgba(0, 0, 0, 0.22);
  padding: 16px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ink-reader-rail-tabs {
  display: flex;
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background: var(--reader-card);
  border: 1px solid var(--reader-border);
}

.ink-reader-rail-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.ink-reader-rail-tabs--flex {
  flex: 1;
}

.ink-reader-rail-empty {
  margin: 12px 4px;
  font-size: 12px;
  color: var(--reader-muted);
}

.ink-reader-rail-toc {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ink-reader-rail-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ink-reader-rail-tab {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--reader-muted);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
}

.ink-reader-rail-tab.active {
  background: var(--reader-bg);
  color: var(--reader-fg);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.08);
}

.ink-reader-toc-item {
  display: block;
  width: 100%;
  text-align: left;
  background: transparent;
  border: none;
  border-left: 2px solid transparent;
  border-radius: 0 5px 5px 0;
  padding: 4px 8px;
  font-family: inherit;
  font-size: 12px;
  line-height: 1.45;
  color: var(--reader-muted);
  cursor: pointer;
  transition: color var(--duration-quick), border-color var(--duration-quick), background-color var(--duration-quick);
}

.ink-reader-toc-item:hover {
  color: var(--reader-fg);
  background: color-mix(in srgb, currentColor 6%, transparent);
}

.ink-reader-toc-item.active {
  color: var(--reader-fg);
  font-weight: 600;
  border-left-color: var(--reader-accent, var(--ink-accent-bg, #2563eb));
  background: color-mix(in srgb, var(--reader-accent, var(--ink-accent-bg, #2563eb)) 12%, transparent);
}

.ink-reader-hl-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  text-align: left;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--reader-border);
  background: var(--reader-card);
  color: var(--reader-fg);
  font-family: inherit;
  cursor: pointer;
  transition: border-color var(--duration-quick), background-color var(--duration-quick);
}

.ink-reader-hl-item:hover {
  border-color: color-mix(in srgb, var(--ink-accent-bg, #2563eb) 45%, var(--reader-border));
}

.ink-reader-hl-quote {
  font-size: 12px;
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  padding-left: 8px;
  border-left: 2.5px solid #d97706;
}

.ink-reader-hl-quote.rose { border-left-color: #e11d48; }
.ink-reader-hl-quote.emerald { border-left-color: #059669; }
.ink-reader-hl-quote.sky { border-left-color: #0284c7; }
.ink-reader-hl-quote.violet { border-left-color: #7c3aed; }
.ink-reader-hl-quote.slate { border-left-color: #475569; }

.ink-reader-hl-note {
  font-size: 11px;
  color: var(--reader-muted);
  line-height: 1.4;
}

.ink-reader-main {
  min-width: 0;
  width: 100%;
  margin: 0 auto;
}

.ink-reader-hero {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 28px;
  padding-bottom: 22px;
  border-bottom: 1px solid var(--reader-border);
}

.ink-reader-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--reader-muted);
  font-variant-numeric: tabular-nums;
}

.ink-reader-favicon {
  width: 16px;
  height: 16px;
  border-radius: 4px;
  object-fit: cover;
  flex-shrink: 0;
}

.ink-reader-hero-title {
  font-size: 2em;
  font-weight: 740;
  line-height: 1.22;
  letter-spacing: -0.025em;
  margin: 0;
  color: var(--reader-fg);
}

.ink-reader-deck {
  font-size: 1.05em;
  line-height: 1.62;
  color: var(--reader-muted);
  margin: 0;
}

.ink-reader-source-link {
  color: var(--reader-link);
  text-decoration: none;
  font-size: 12px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ink-reader-source-link:hover {
  text-decoration: underline;
}

.ink-reader-article {
  margin: 0 auto;
  overflow-wrap: break-word;
}

.ink-reader-article.serif {
  font-family: Georgia, "Songti SC", "Noto Serif SC", "Times New Roman", serif;
}

.ink-reader-article.mono {
  font-family: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}

.ink-reader-article h1,
.ink-reader-article h2,
.ink-reader-article h3,
.ink-reader-article h4 {
  scroll-margin-top: 76px;
}

.ink-reader-article h1 {
  font-size: 1.75em;
  font-weight: 700;
  line-height: 1.26;
  margin: 1.4em 0 0.55em;
  letter-spacing: -0.02em;
}

.ink-reader-article h2 {
  font-size: 1.38em;
  font-weight: 660;
  line-height: 1.32;
  margin: 1.7em 0 0.6em;
  letter-spacing: -0.015em;
}

.ink-reader-article h3 {
  font-size: 1.16em;
  font-weight: 620;
  line-height: 1.38;
  margin: 1.45em 0 0.5em;
}

.ink-reader-article h4,
.ink-reader-article h5,
.ink-reader-article h6 {
  font-size: 1.02em;
  font-weight: 600;
  line-height: 1.45;
  margin: 1.2em 0 0.4em;
}

.ink-reader-article p {
  margin: 0.92em 0;
}

.ink-reader-article a {
  color: var(--reader-link);
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-thickness: 1px;
}

.ink-reader-article ul,
.ink-reader-article ol {
  margin: 0.9em 0;
  padding-left: 1.55em;
}

.ink-reader-article li {
  margin: 0.38em 0;
}

.ink-reader-article hr {
  border: 0;
  border-top: 1px solid var(--reader-border);
  margin: 1.8em 0;
}

.ink-reader-article code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.87em;
  padding: 0.14em 0.38em;
  border-radius: 4px;
  background: color-mix(in srgb, currentColor 7.5%, transparent);
}

.ink-reader-article pre {
  position: relative;
  padding: 14px 16px;
  border-radius: 9px;
  corner-shape: var(--corner-shape);
  background: var(--reader-code-bg);
  border: 1px solid var(--reader-border);
  overflow-x: auto;
  margin: 1.15em 0;
}

.ink-reader-article pre code {
  background: transparent;
  padding: 0;
  font-size: 0.86em;
  line-height: 1.6;
}

.ink-code-copy-btn {
  position: absolute;
  top: 8px;
  right: 8px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--reader-border);
  background: var(--reader-bg);
  color: var(--reader-muted);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--duration-quick), color var(--duration-quick);
}

.ink-reader-article pre:hover .ink-code-copy-btn,
.ink-code-copy-btn:focus-visible {
  opacity: 1;
  color: var(--reader-fg);
}

.ink-reader-article img {
  max-width: 100%;
  height: auto;
  border-radius: 8px;
  corner-shape: var(--corner-shape);
  margin: 0.9em 0;
  cursor: zoom-in;
}

.ink-reader-article figure {
  margin: 1.3em 0;
}

.ink-reader-article figcaption {
  font-size: 0.85em;
  color: var(--reader-muted);
  margin-top: 6px;
  text-align: center;
}

.ink-reader-article table {
  display: block;
  width: 100%;
  overflow-x: auto;
  border-collapse: collapse;
  margin: 1.25em 0;
  font-size: 0.9em;
}

.ink-reader-article th,
.ink-reader-article td {
  border: 1px solid var(--reader-border);
  padding: 7px 11px;
  text-align: left;
}

.ink-reader-article th {
  font-weight: 600;
  background: var(--reader-card);
}

.ink-reader-article blockquote {
  border-left: 2.5px solid color-mix(in srgb, currentColor 28%, transparent);
  margin: 1.1em 0;
  padding: 4px 16px;
  color: var(--reader-muted);
}

.ink-reader-skeleton {
  max-width: 72ch;
  margin: 48px auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.ink-skeleton-line {
  height: 14px;
  border-radius: 6px;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, currentColor 7%, transparent) 25%,
    color-mix(in srgb, currentColor 13%, transparent) 50%,
    color-mix(in srgb, currentColor 7%, transparent) 75%
  );
  background-size: 200% 100%;
  animation: ink-shimmer 1.4s ease-in-out infinite;
}

.ink-skeleton-line--kicker { width: 36%; height: 12px; }
.ink-skeleton-line--title { width: 86%; height: 28px; }
.ink-skeleton-line--sub { width: 68%; height: 16px; }
.ink-skeleton-line--w95 { width: 95%; }
.ink-skeleton-line--w90 { width: 90%; }
.ink-skeleton-line--w82 { width: 82%; }
.ink-skeleton-spacer { height: 12px; }

@keyframes ink-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.ink-reader-prefs-popover {
  position: fixed;
  top: 58px;
  right: 20px;
  width: 308px;
  max-width: calc(100vw - 24px);
  z-index: 2147483646;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ink-reader-prefs-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ink-reader-prefs-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--ink-float-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.ink-reader-swatch-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}

.ink-reader-swatch {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 7px 4px;
  border-radius: 8px;
  border: 1.5px solid var(--ink-float-btn-border);
  background: var(--ink-float-btn-bg);
  color: var(--ink-float-fg);
  font-size: 11px;
  font-family: inherit;
  cursor: pointer;
}

.ink-reader-swatch.active {
  border-color: var(--ink-accent-bg, #2563eb);
  box-shadow: 0 0 0 1px var(--ink-accent-bg, #2563eb);
}

.ink-reader-swatch-chip {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  border: 1px solid rgba(128, 128, 128, 0.35);
}

.ink-reader-swatch-chip[data-paper="light"] { background: #ffffff; }
.ink-reader-swatch-chip[data-paper="sepia"] { background: #f9f5eb; }
.ink-reader-swatch-chip[data-paper="dimmed"] { background: #1d1f24; }
.ink-reader-swatch-chip[data-paper="dark"] { background: #121316; }

.ink-reader-stepper-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}

.ink-reader-seg {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
  padding: 3px;
  border-radius: 8px;
  background: var(--ink-float-btn-bg);
  border: 1px solid var(--ink-float-btn-border);
}

.ink-reader-seg-btn {
  height: 26px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--ink-float-muted);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  cursor: pointer;
}

.ink-reader-seg-btn.active {
  background: var(--ink-float-active);
  color: var(--ink-float-fg);
}

.ink-reader-lightbox {
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  background: rgba(9, 10, 14, 0.86);
  backdrop-filter: blur(8px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 28px;
  cursor: zoom-out;
}

.ink-reader-lightbox img {
  max-width: 92vw;
  max-height: 82vh;
  object-fit: contain;
  border-radius: 8px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.55);
}

.ink-reader-lightbox-caption {
  color: rgba(255, 255, 255, 0.82);
  font-size: 12.5px;
  max-width: 68ch;
  text-align: center;
}

.ink-reader-backdrop.light :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm,
.ink-reader-backdrop.sepia :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm,
.ink-reader-backdrop.light :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-icon-btn,
.ink-reader-backdrop.sepia :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-icon-btn {
  color: var(--reader-fg);
}

.ink-reader-backdrop.light :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm {
  border-color: rgba(15, 23, 42, 0.13);
  background: rgba(15, 23, 42, 0.04);
}

.ink-reader-backdrop.light :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm:hover:not(:disabled),
.ink-reader-backdrop.light :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-icon-btn:hover:not(:disabled) {
  background: rgba(15, 23, 42, 0.08);
}

.ink-reader-backdrop.sepia :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm {
  border-color: rgba(120, 96, 62, 0.24);
  background: rgba(120, 96, 62, 0.08);
}

.ink-reader-backdrop.sepia :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm:hover:not(:disabled),
.ink-reader-backdrop.sepia :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-icon-btn:hover:not(:disabled) {
  background: rgba(120, 96, 62, 0.15);
}

.ink-reader-backdrop.dimmed :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm,
.ink-reader-backdrop.dark :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm {
  border-color: rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.065);
  color: var(--reader-fg);
}

.ink-reader-backdrop.dimmed :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-icon-btn,
.ink-reader-backdrop.dark :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-icon-btn {
  color: var(--reader-fg);
}

.ink-reader-backdrop.dimmed :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm:hover:not(:disabled),
.ink-reader-backdrop.dark :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm:hover:not(:disabled),
.ink-reader-backdrop.dimmed :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-icon-btn:hover:not(:disabled),
.ink-reader-backdrop.dark :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-icon-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.12);
}

.ink-reader-backdrop.light :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm.primary,
.ink-reader-backdrop.sepia :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm.primary {
  background: #171717;
  border-color: transparent;
  color: #ffffff;
}

.ink-reader-backdrop.dimmed :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm.primary,
.ink-reader-backdrop.dark :is(.ink-reader-bar, .ink-reader-rail, .ink-reader-rail-drawer) .ink-btn-sm.primary {
  background: #f4f4f5;
  border-color: transparent;
  color: #09090b;
}

.ink-reader-rail-scrim {
  position: fixed;
  inset: 52px 0 0 0;
  z-index: 2147483644;
  background: rgba(0, 0, 0, 0.28);
}

.ink-reader-hl-item-btn {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 0;
  margin: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}

.ink-reader-hl-item.drifted {
  border-style: dashed;
}

.ink-reader-hl-drifted {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px dashed var(--reader-border);
}

.ink-reader-error-card {
  max-width: 460px;
  margin: 72px auto;
  padding: 28px 24px;
  border-radius: 12px;
  border: 1px solid var(--reader-border);
  background: var(--reader-card);
  color: var(--reader-fg);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  text-align: center;
}

.ink-reader-error-title {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
}

.ink-reader-error-desc {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--reader-muted);
}

.ink-reader-error-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  padding-top: 4px;
}

.ink-reader-lightbox-close{position:fixed;top:18px;right:18px;z-index:1;}
.ink-reader-lightbox-close .ink-icon-btn{color:#f4f4f5;background:rgba(24,24,27,.78);border-color:rgba(255,255,255,.24);}
.ink-reader-lightbox-close .ink-icon-btn:hover:not(:disabled){color:#fff;background:rgba(39,39,42,.9);border-color:rgba(255,255,255,.36);}
.ink-reader-lightbox-close .ink-icon-btn:focus-visible{outline:2px solid #fff;outline-offset:2px;}
`;
