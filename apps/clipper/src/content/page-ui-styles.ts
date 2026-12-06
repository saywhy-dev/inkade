export const PAGE_UI_SHADOW_CSS = `
:host {
  all: initial;
  font-family: "Inter", "PingFang SC", "Noto Sans SC", system-ui, -apple-system, sans-serif;
  color-scheme: light dark;
  --duration-instant: 90ms;
  --duration-quick: 140ms;
  --duration-fast: 150ms;
  --ease-smooth-out: cubic-bezier(0.22, 1, 0.36, 1);
  --corner-shape: superellipse(1.5);
  --focus-ring-dark: rgba(255, 255, 255, 0.72);
  --focus-ring-light: rgba(23, 23, 23, 0.55);
  --ink-accent-bg: #2563eb;
  --ink-accent-fg: #ffffff;
  --ink-float-bg: rgba(24, 25, 28, 0.96);
  --ink-float-fg: #eeeeef;
  --ink-float-muted: rgba(238, 238, 239, 0.72);
  --ink-float-border: rgba(255, 255, 255, 0.14);
  --ink-float-sep: rgba(255, 255, 255, 0.14);
  --ink-float-hover: rgba(255, 255, 255, 0.12);
  --ink-float-btn-bg: rgba(255, 255, 255, 0.08);
  --ink-float-btn-border: rgba(255, 255, 255, 0.16);
  --ink-float-input-bg: rgba(255, 255, 255, 0.06);
  --ink-float-quote-bg: rgba(255, 255, 255, 0.06);
  --ink-float-primary-bg: #ededee;
  --ink-float-primary-fg: #0f1011;
  --ink-float-primary-hover: #ffffff;
  --ink-float-danger-fg: #fca5a5;
  --ink-float-danger-border: rgba(248, 113, 113, 0.35);
  --ink-float-focus: var(--focus-ring-dark);
  --ink-float-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 12px 30px rgba(0, 0, 0, 0.28);
  --ink-float-radius: 10px;
}

:host([data-ink-accent="mono"]) {
  --ink-accent-bg: #18181b;
  --ink-accent-fg: #ffffff;
}

:host([data-ink-accent="indigo"]) {
  --ink-accent-bg: #4f46e5;
  --ink-accent-fg: #ffffff;
}

:host([data-ink-accent="sage"]) {
  --ink-accent-bg: #15803d;
  --ink-accent-fg: #ffffff;
}

:host([data-ink-accent="terracotta"]) {
  --ink-accent-bg: #c2410c;
  --ink-accent-fg: #ffffff;
}

:host([data-ink-theme="light"]) {
  color-scheme: light;
  --ink-float-bg: rgba(255, 255, 255, 0.96);
  --ink-float-fg: #18181b;
  --ink-float-muted: #52525b;
  --ink-float-border: rgba(24, 24, 27, 0.14);
  --ink-float-sep: rgba(24, 24, 27, 0.12);
  --ink-float-hover: rgba(24, 24, 27, 0.08);
  --ink-float-btn-bg: rgba(24, 24, 27, 0.05);
  --ink-float-btn-border: rgba(24, 24, 27, 0.14);
  --ink-float-input-bg: rgba(24, 24, 27, 0.035);
  --ink-float-quote-bg: rgba(24, 24, 27, 0.045);
  --ink-float-primary-bg: var(--ink-accent-bg, #18181b);
  --ink-float-primary-fg: var(--ink-accent-fg, #ffffff);
  --ink-float-primary-hover: color-mix(in srgb, var(--ink-accent-bg, #18181b) 88%, #000000);
  --ink-float-danger-fg: #b91c1c;
  --ink-float-danger-border: rgba(185, 28, 28, 0.35);
  --ink-float-focus: var(--focus-ring-light);
  --ink-float-shadow: 0 12px 32px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.06);
}

:host([data-ink-theme="dark"]) {
  color-scheme: dark;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.ink-overlay-layer {
  position: fixed;
  inset: 0;
  z-index: 2147483640;
  pointer-events: none;
}

.ink-hl-rect {
  position: fixed;
  border-radius: 3px;
  pointer-events: none;
  transition:
    opacity var(--duration-fast) var(--ease-smooth-out),
    box-shadow var(--duration-fast) var(--ease-smooth-out);
}

.ink-hl-rect.amber {
  background: rgba(251, 191, 36, 0.28);
  border-bottom: 2px solid rgba(217, 119, 6, 0.72);
}

.ink-hl-rect.emerald {
  background: rgba(52, 211, 153, 0.25);
  border-bottom: 2px solid rgba(5, 150, 105, 0.72);
}

.ink-hl-rect.blue {
  background: rgba(96, 165, 250, 0.25);
  border-bottom: 2px solid rgba(37, 99, 235, 0.72);
}

.ink-hl-rect.rose {
  background: rgba(251, 113, 133, 0.25);
  border-bottom: 2px solid rgba(225, 29, 72, 0.72);
}

.ink-hl-rect.pulse {
  box-shadow: inset 0 0 0 1.5px rgba(23, 23, 23, 0.55);
}

.ink-hl-pin {
  position: fixed;
  width: 16px;
  height: 16px;
  border-radius: 999px;
  corner-shape: round;
  border: 1.5px solid #ffffff;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.22);
  pointer-events: auto;
  cursor: pointer;
  transform: translate(-4px, -6px);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 9px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: #ffffff;
  padding: 0;
  transition: transform var(--duration-instant) var(--ease-smooth-out);
}

.ink-hl-pin:hover {
  transform: translate(-4px, -6px) scale(1.1);
}

.ink-hl-pin:focus-visible {
  outline: 2px solid var(--focus-ring-light);
  outline-offset: 2px;
}

.ink-hl-pin.amber { background: #d97706; }
.ink-hl-pin.emerald { background: #059669; }
.ink-hl-pin.blue { background: #2563eb; }
.ink-hl-pin.rose { background: #e11d48; }

.ink-float-card {
  position: fixed;
  z-index: 2147483646;
  max-width: calc(100vw - 24px);
  pointer-events: auto;
  background: var(--ink-float-bg);
  color: var(--ink-float-fg);
  border: 1px solid var(--ink-float-border);
  border-radius: var(--ink-float-radius);
  corner-shape: var(--corner-shape);
  box-shadow: var(--ink-float-shadow);
  backdrop-filter: blur(12px);
}

.ink-toolbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 6px 8px;
}

.ink-toolbar-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.ink-sep {
  width: 1px;
  height: 16px;
  background: var(--ink-float-sep);
  margin: 0 2px;
}

.ink-dot-btn {
  width: 20px;
  height: 20px;
  border-radius: 999px;
  corner-shape: round;
  border: 1.5px solid var(--ink-float-border);
  cursor: pointer;
  padding: 0;
  transition:
    transform var(--duration-quick) var(--ease-smooth-out),
    box-shadow var(--duration-quick) var(--ease-smooth-out);
}

.ink-dot-btn:hover { transform: scale(1.12); }
.ink-dot-btn.active {
  border-color: var(--ink-float-fg);
  box-shadow:
    0 0 0 1.5px var(--ink-float-bg),
    0 0 0 3px var(--ink-float-fg);
}
.ink-dot-btn:focus-visible {
  outline: 2px solid var(--ink-float-focus);
  outline-offset: 2px;
}
.ink-dot-btn.amber { background: #f59e0b; }
.ink-dot-btn.emerald { background: #10b981; }
.ink-dot-btn.blue { background: #3b82f6; }
.ink-dot-btn.rose { background: #f43f5e; }

.ink-icon-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 7px;
  border-radius: 6px;
  corner-shape: var(--corner-shape);
  border: none;
  background: transparent;
  color: var(--ink-float-fg);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition: background-color var(--duration-quick) var(--ease-smooth-out);
}

.ink-icon-btn:hover {
  background: var(--ink-float-hover);
}

.ink-icon-btn:focus-visible {
  outline: 2px solid var(--ink-float-focus);
  outline-offset: 1px;
}

.ink-popover {
  width: 300px;
  max-width: calc(100vw - 24px);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ink-popover-quote {
  font-size: 11.5px;
  color: var(--ink-float-muted);
  background: var(--ink-float-quote-bg);
  border: 1px solid var(--ink-float-border);
  border-radius: 6px;
  corner-shape: var(--corner-shape);
  padding: 6px 8px;
  max-height: 60px;
  overflow: hidden;
  line-height: 1.45;
}

.ink-popover-textarea {
  width: 100%;
  min-height: 58px;
  border-radius: 6px;
  corner-shape: var(--corner-shape);
  border: 1px solid var(--ink-float-btn-border);
  background: var(--ink-float-input-bg);
  color: var(--ink-float-fg);
  padding: 6px 8px;
  font-size: 12px;
  line-height: 1.45;
  font-family: inherit;
  resize: vertical;
  transition: border-color var(--duration-quick) var(--ease-smooth-out);
}

.ink-popover-textarea::placeholder {
  color: var(--ink-float-muted);
}

.ink-popover-textarea:focus-visible {
  outline: 2px solid var(--ink-float-focus);
  outline-offset: 1px;
  border-color: var(--ink-float-fg);
}

.ink-popover-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.ink-draft-pill {
  display: inline-flex;
  align-items: center;
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--ink-float-btn-bg);
  border: 1px solid var(--ink-float-btn-border);
  color: var(--ink-float-muted);
}

.ink-btn-sm {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 9px;
  border-radius: 6px;
  corner-shape: var(--corner-shape);
  border: 1px solid var(--ink-float-btn-border);
  background: var(--ink-float-btn-bg);
  color: var(--ink-float-fg);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color var(--duration-quick) var(--ease-smooth-out),
    border-color var(--duration-quick) var(--ease-smooth-out),
    transform var(--duration-instant) var(--ease-smooth-out);
}

.ink-btn-sm:hover:not(:disabled) {
  background: var(--ink-float-hover);
}

.ink-btn-sm:active:not(:disabled) {
  transform: scale(0.97);
}

.ink-btn-sm:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ink-btn-sm:focus-visible {
  outline: 2px solid var(--ink-float-focus);
  outline-offset: 1px;
}

.ink-btn-sm.primary {
  background: var(--ink-float-primary-bg);
  border-color: transparent;
  color: var(--ink-float-primary-fg);
}

.ink-btn-sm.primary:hover:not(:disabled) {
  background: var(--ink-float-primary-hover);
}

.ink-btn-sm.danger {
  color: var(--ink-float-danger-fg);
  border-color: var(--ink-float-danger-border);
}

.ink-region-box {
  position: fixed;
  z-index: 2147483644;
  pointer-events: none;
  border: 2px solid var(--ink-accent-bg, #2563eb);
  background: color-mix(in srgb, var(--ink-accent-bg, #2563eb) 10%, transparent);
  border-radius: 6px;
  corner-shape: var(--corner-shape);
  box-shadow:
    0 0 0 2px rgba(255, 255, 255, 0.9),
    inset 0 0 0 1px rgba(255, 255, 255, 0.55);
  transition:
    top var(--duration-instant) var(--ease-smooth-out),
    left var(--duration-instant) var(--ease-smooth-out),
    width var(--duration-instant) var(--ease-smooth-out),
    height var(--duration-instant) var(--ease-smooth-out);
}

.ink-region-box.locked {
  border-color: #059669;
  background: rgba(5, 150, 105, 0.14);
}

.ink-region-hud {
  position: fixed;
  top: 14px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 2147483647;
  pointer-events: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  max-width: calc(100vw - 24px);
  padding: 7px 14px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--ink-float-bg);
  color: var(--ink-float-fg);
  border: 1px solid var(--ink-float-border);
  box-shadow: var(--ink-float-shadow);
  backdrop-filter: blur(12px);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.ink-locked-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: rgba(5, 150, 105, 0.18);
  color: #10b981;
  border: 1px solid rgba(16, 185, 129, 0.4);
}

:host([data-ink-theme="light"]) .ink-locked-pill {
  color: #047857;
  background: rgba(5, 150, 105, 0.12);
}

.ink-reader-progress {
  position: absolute;
  top: 0;
  left: 0;
  height: 2px;
  background: currentColor;
  opacity: 0.42;
  border-radius: 8px 8px 0 0;
  transition: width var(--duration-instant) linear;
}

.ink-reader-fontsize {
  font-size: 11.5px;
  min-width: 34px;
  text-align: center;
  opacity: 0.78;
  font-variant-numeric: tabular-nums;
}

.ink-reader-loading {
  max-width: 70ch;
  margin: 48px auto;
  text-align: center;
  font-size: 13px;
  opacity: 0.72;
}

.ink-reader-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2147483642;
  pointer-events: auto;
  overflow-y: auto;
  scrollbar-gutter: stable;
  padding: 24px 16px 72px;
  background: #ffffff;
  color: #171717;
}

.ink-reader-backdrop.sepia {
  background: #fbf8f1;
  color: #2b251e;
}

.ink-reader-backdrop.dark {
  background: #141517;
  color: #eeeeef;
}

.ink-reader-bar {
  position: sticky;
  top: 0;
  z-index: 2147483644;
  max-width: 82ch;
  margin: 0 auto 24px;
  padding: 10px 14px;
  border-radius: 9px;
  corner-shape: var(--corner-shape);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: rgba(245, 245, 245, 0.94);
  border: 1px solid rgba(0, 0, 0, 0.08);
  box-shadow: 0 2px 10px rgba(0, 0, 0, 0.05);
  backdrop-filter: blur(12px);
}

.ink-reader-backdrop.sepia .ink-reader-bar {
  background: rgba(244, 239, 228, 0.94);
  border-color: rgba(120, 96, 62, 0.16);
}

.ink-reader-backdrop.dark .ink-reader-bar {
  background: rgba(24, 25, 28, 0.94);
  border-color: rgba(255, 255, 255, 0.09);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 4px 16px rgba(0, 0, 0, 0.25);
}

.ink-reader-toc {
  max-width: 70ch;
  margin: 0 auto 20px;
  padding: 10px 14px;
  border-radius: 8px;
  corner-shape: var(--corner-shape);
  border: 1px solid rgba(0, 0, 0, 0.08);
  background: rgba(0, 0, 0, 0.025);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ink-reader-backdrop.sepia .ink-reader-toc {
  border-color: rgba(120, 96, 62, 0.18);
  background: rgba(120, 96, 62, 0.05);
}

.ink-reader-backdrop.dark .ink-reader-toc {
  border-color: rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.04);
}

.ink-reader-toc-item {
  display: block;
  width: 100%;
  text-align: left;
  background: transparent;
  border: none;
  border-radius: 4px;
  padding: 3px 6px;
  font-family: inherit;
  font-size: 12.5px;
  line-height: 1.4;
  color: inherit;
  opacity: 0.86;
  cursor: pointer;
}

.ink-reader-toc-item:hover {
  opacity: 1;
  background: color-mix(in srgb, currentColor 8%, transparent);
}

.ink-reader-article {
  max-width: 70ch;
  margin: 0 auto;
  line-height: 1.75;
  overflow-wrap: break-word;
}

.ink-reader-article.serif {
  font-family: Georgia, "Songti SC", "Noto Serif SC", "Times New Roman", serif;
}

.ink-reader-article h1 {
  font-size: 1.85em;
  font-weight: 700;
  line-height: 1.25;
  margin: 0 0 12px;
  letter-spacing: -0.02em;
}

.ink-reader-article h2 {
  font-size: 1.4em;
  font-weight: 650;
  line-height: 1.32;
  margin: 1.6em 0 0.6em;
  letter-spacing: -0.01em;
}

.ink-reader-article h3 {
  font-size: 1.18em;
  font-weight: 600;
  line-height: 1.38;
  margin: 1.4em 0 0.5em;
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
  margin: 0.85em 0;
}

.ink-reader-article a {
  color: #1d4ed8;
  text-decoration: underline;
  text-underline-offset: 3px;
  text-decoration-thickness: 1px;
}

.ink-reader-backdrop.sepia .ink-reader-article a {
  color: #9a3412;
}

.ink-reader-backdrop.dark .ink-reader-article a {
  color: #7dd3fc;
}

.ink-reader-article ul,
.ink-reader-article ol {
  margin: 0.85em 0;
  padding-left: 1.55em;
}

.ink-reader-article li {
  margin: 0.35em 0;
}

.ink-reader-article hr {
  border: 0;
  border-top: 1px solid color-mix(in srgb, currentColor 16%, transparent);
  margin: 1.6em 0;
}

.ink-reader-article code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.88em;
  padding: 0.14em 0.36em;
  border-radius: 4px;
  background: color-mix(in srgb, currentColor 8%, transparent);
}

.ink-reader-article pre code {
  background: transparent;
  padding: 0;
  font-size: 0.86em;
}

.ink-reader-article img {
  max-width: 100%;
  height: auto;
  border-radius: 8px;
  corner-shape: var(--corner-shape);
  margin: 0.75em 0;
}

.ink-reader-article figure {
  margin: 1.2em 0;
}

.ink-reader-article figcaption {
  font-size: 0.85em;
  opacity: 0.72;
  margin-top: 6px;
}

.ink-reader-article table {
  display: block;
  width: 100%;
  overflow-x: auto;
  border-collapse: collapse;
  margin: 1.2em 0;
  font-size: 0.9em;
}

.ink-reader-article th,
.ink-reader-article td {
  border: 1px solid color-mix(in srgb, currentColor 16%, transparent);
  padding: 6px 10px;
  text-align: left;
}

.ink-reader-article th {
  font-weight: 600;
  background: color-mix(in srgb, currentColor 6%, transparent);
}

.ink-reader-article pre {
  padding: 12px 14px;
  border-radius: 8px;
  corner-shape: var(--corner-shape);
  background: #f8f8f9;
  border: 1px solid rgba(0, 0, 0, 0.068);
  overflow-x: auto;
  scrollbar-gutter: stable;
  margin: 1em 0;
}

.ink-reader-backdrop.sepia .ink-reader-article pre {
  background: #f4efe4;
  border-color: rgba(120, 96, 62, 0.14);
}

.ink-reader-backdrop.dark .ink-reader-article pre {
  background: #1a1b1f;
  border-color: rgba(255, 255, 255, 0.075);
}

.ink-reader-article blockquote {
  border-left: 2px solid color-mix(in srgb, currentColor 26%, transparent);
  margin: 14px 0;
  padding: 4px 14px;
  opacity: 0.9;
}

.ink-reader-backdrop.light .ink-btn-sm,
.ink-reader-backdrop.sepia .ink-btn-sm {
  outline-color: var(--focus-ring-light);
}

.ink-reader-backdrop.light .ink-btn-sm:focus-visible,
.ink-reader-backdrop.sepia .ink-btn-sm:focus-visible {
  outline: 2px solid var(--focus-ring-light);
  outline-offset: 1px;
}

.ink-reader-backdrop.light .ink-btn-sm {
  border-color: rgba(23, 23, 23, 0.12);
  background: rgba(23, 23, 23, 0.04);
  color: #171717;
}

.ink-reader-backdrop.light .ink-btn-sm:hover:not(:disabled) {
  background: rgba(23, 23, 23, 0.08);
}

.ink-reader-backdrop.sepia .ink-btn-sm {
  border-color: rgba(120, 96, 62, 0.24);
  background: rgba(120, 96, 62, 0.08);
  color: #2b251e;
}

.ink-reader-backdrop.sepia .ink-btn-sm:hover:not(:disabled) {
  background: rgba(120, 96, 62, 0.15);
}

.ink-reader-backdrop.dark .ink-btn-sm {
  border-color: rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.07);
  color: #eeeeef;
}

.ink-reader-backdrop.dark .ink-btn-sm:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.13);
}

.ink-reader-backdrop.light .ink-btn-sm.primary,
.ink-reader-backdrop.sepia .ink-btn-sm.primary {
  background: #171717;
  border-color: transparent;
  color: #ffffff;
}

.ink-reader-backdrop.dark .ink-btn-sm.primary {
  background: #ededee;
  border-color: transparent;
  color: #0f1011;
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}

.ink-toast-stack {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 2147483647;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(340px, calc(100vw - 24px));
  pointer-events: auto;
}

.ink-toast {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-radius: 9px;
  corner-shape: var(--corner-shape);
  background: var(--ink-float-bg);
  color: var(--ink-float-fg);
  border: 1px solid var(--ink-float-border);
  box-shadow: var(--ink-float-shadow);
  backdrop-filter: blur(12px);
  font-size: 12.5px;
  line-height: 1.4;
}

.ink-toast.success { border-color: rgba(74, 222, 128, 0.45); }
.ink-toast.error { border-color: rgba(248, 113, 113, 0.55); }
.ink-toast-link {
  color: var(--ink-float-fg);
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
  background: none;
  border: none;
  border-radius: 4px;
  padding: 0 2px;
  font-size: 12px;
  white-space: nowrap;
}
.ink-toast-link:focus-visible {
  outline: 2px solid var(--ink-float-focus);
  outline-offset: 2px;
}
.ink-toast-close {
  color: var(--ink-float-muted);
  cursor: pointer;
  background: none;
  border: none;
  border-radius: 4px;
  padding: 0 2px;
  font-size: 15px;
  line-height: 1;
}
.ink-toast-close:hover {
  color: var(--ink-float-fg);
}
.ink-toast-close:focus-visible {
  outline: 2px solid var(--ink-float-focus);
  outline-offset: 2px;
}
`;
