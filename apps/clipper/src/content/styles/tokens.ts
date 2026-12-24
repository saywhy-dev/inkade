export const PAGE_UI_TOKENS_CSS = `
:host {
  all: initial !important;
  position: fixed !important;
  inset: 0 !important;
  width: 0 !important;
  height: 0 !important;
  pointer-events: none !important;
  z-index: 2147483647 !important;
  font-size: 16px !important;
  font-family: "Inter", "PingFang SC", "Noto Sans SC", system-ui, -apple-system, sans-serif;
  color-scheme: light dark;
  -webkit-font-smoothing: antialiased;
  --duration-quick: 150ms;
  --duration-fast: 150ms;
  --ease-smooth-out: cubic-bezier(0.22, 1, 0.36, 1);
  --corner-shape: superellipse(1.5);
  --focus-ring-dark: rgba(255, 255, 255, 0.72);
  --focus-ring-light: rgba(23, 23, 23, 0.55);
  --ink-accent-bg: #2563eb;
  --ink-accent-fg: #ffffff;
  --ink-accent-soft: rgba(37, 99, 235, 0.14);
  --ink-float-bg: rgba(20, 21, 24, 0.94);
  --ink-float-fg: #f4f4f5;
  --ink-float-muted: rgba(244, 244, 245, 0.66);
  --ink-float-border: rgba(255, 255, 255, 0.11);
  --ink-float-rim: rgba(255, 255, 255, 0.08);
  --ink-float-sep: rgba(255, 255, 255, 0.12);
  --ink-float-hover: rgba(255, 255, 255, 0.1);
  --ink-float-active: rgba(255, 255, 255, 0.16);
  --ink-float-btn-bg: rgba(255, 255, 255, 0.065);
  --ink-float-btn-border: rgba(255, 255, 255, 0.13);
  --ink-float-input-bg: rgba(255, 255, 255, 0.045);
  --ink-float-quote-bg: rgba(255, 255, 255, 0.055);
  --ink-float-primary-bg: #f4f4f5;
  --ink-float-primary-fg: #09090b;
  --ink-float-primary-hover: #ffffff;
  --ink-float-danger-fg: #fca5a5;
  --ink-float-danger-border: rgba(248, 113, 113, 0.34);
  --ink-float-warning-fg: #fbbf24;
  --ink-float-success-fg: #4ade80;
  --ink-float-info-fg: #60a5fa;
  --ink-float-focus: var(--focus-ring-dark);
  --ink-float-shadow:
    inset 0 0.5px 0 var(--ink-float-rim),
    0 12px 32px -4px rgba(0, 0, 0, 0.38),
    0 2px 8px rgba(0, 0, 0, 0.22);
  --ink-float-radius: 10px;
}

:host([data-ink-accent="mono"]) {
  --ink-accent-bg: #18181b;
  --ink-accent-fg: #ffffff;
  --ink-accent-soft: rgba(24, 24, 27, 0.14);
}

:host([data-ink-accent="indigo"]) {
  --ink-accent-bg: #4f46e5;
  --ink-accent-fg: #ffffff;
  --ink-accent-soft: rgba(79, 70, 229, 0.16);
}

:host([data-ink-accent="sage"]) {
  --ink-accent-bg: #15803d;
  --ink-accent-fg: #ffffff;
  --ink-accent-soft: rgba(21, 128, 61, 0.16);
}

:host([data-ink-accent="terracotta"]) {
  --ink-accent-bg: #c2410c;
  --ink-accent-fg: #ffffff;
  --ink-accent-soft: rgba(194, 65, 12, 0.16);
}

:host([data-ink-theme="dark"][data-ink-accent="mono"]) {
  --ink-accent-bg: #f4f4f5;
  --ink-accent-fg: #09090b;
  --ink-accent-soft: rgba(244, 244, 245, 0.16);
}

:host([data-ink-theme="dark"][data-ink-accent="indigo"]) {
  --ink-accent-bg: #818cf8;
  --ink-accent-fg: #0f1018;
  --ink-accent-soft: rgba(129, 140, 248, 0.2);
}

:host([data-ink-theme="dark"][data-ink-accent="sage"]) {
  --ink-accent-bg: #4ade80;
  --ink-accent-fg: #07190e;
  --ink-accent-soft: rgba(74, 222, 128, 0.2);
}

:host([data-ink-theme="dark"][data-ink-accent="terracotta"]) {
  --ink-accent-bg: #fb923c;
  --ink-accent-fg: #1c0f06;
  --ink-accent-soft: rgba(251, 146, 60, 0.2);
}

:host([data-ink-surface="dark-dimmed"]) {
  --ink-float-bg: rgba(30, 32, 38, 0.95);
}

:host([data-ink-theme="light"]) {
  color-scheme: light;
  --ink-float-bg: rgba(255, 255, 255, 0.96);
  --ink-float-fg: #18181b;
  --ink-float-muted: #52525b;
  --ink-float-border: rgba(15, 23, 42, 0.11);
  --ink-float-rim: rgba(255, 255, 255, 0.85);
  --ink-float-sep: rgba(15, 23, 42, 0.1);
  --ink-float-hover: rgba(15, 23, 42, 0.065);
  --ink-float-active: rgba(15, 23, 42, 0.11);
  --ink-float-btn-bg: rgba(15, 23, 42, 0.04);
  --ink-float-btn-border: rgba(15, 23, 42, 0.12);
  --ink-float-input-bg: rgba(15, 23, 42, 0.03);
  --ink-float-quote-bg: rgba(15, 23, 42, 0.04);
  --ink-float-primary-bg: var(--ink-accent-bg, #18181b);
  --ink-float-primary-fg: var(--ink-accent-fg, #ffffff);
  --ink-float-primary-hover: color-mix(in srgb, var(--ink-accent-bg, #18181b) 88%, #000000);
  --ink-float-danger-fg: #b91c1c;
  --ink-float-danger-border: rgba(185, 28, 28, 0.3);
  --ink-float-warning-fg: #92400e;
  --ink-float-success-fg: #15803d;
  --ink-float-info-fg: #2563eb;
  --ink-float-focus: var(--focus-ring-light);
  --ink-float-shadow:
    inset 0 0.5px 0 var(--ink-float-rim),
    0 12px 32px -4px rgba(15, 23, 42, 0.14),
    0 2px 8px rgba(15, 23, 42, 0.06);
}

:host([data-ink-surface="light-dimmed"]) {
  --ink-float-bg: rgba(251, 249, 244, 0.96);
}

:host([data-ink-theme="dark"]) {
  color-scheme: dark;
}

*, *::before, *::after {
  box-sizing: border-box;
}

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
  backdrop-filter: blur(14px) saturate(1.15);
}

.ink-sep {
  width: 1px;
  height: 16px;
  background: var(--ink-float-sep);
  margin: 0 2px;
  flex-shrink: 0;
}

.ink-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 17px;
  padding: 0 4px;
  border-radius: 4px;
  border: 1px solid var(--ink-float-btn-border);
  background: var(--ink-float-btn-bg);
  color: var(--ink-float-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 10px;
  font-weight: 500;
  line-height: 1;
}

.ink-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 26px;
  height: 26px;
  padding: 0 6px;
  border-radius: 6px;
  corner-shape: var(--corner-shape);
  border: 1px solid transparent;
  background: transparent;
  color: var(--ink-float-fg);
  font-size: 11.5px;
  font-family: inherit;
  cursor: pointer;
  transition:
    background-color var(--duration-quick) var(--ease-smooth-out),
    color var(--duration-quick) var(--ease-smooth-out),
    transform 90ms var(--ease-smooth-out);
}

.ink-icon-btn:hover:not(:disabled) {
  background: var(--ink-float-hover);
}

.ink-icon-btn.active {
  background: var(--ink-float-active);
}

.ink-icon-btn:active:not(:disabled) {
  transform: scale(0.96);
}

.ink-icon-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}

.ink-icon-btn:focus-visible {
  outline: 2px solid var(--ink-float-focus);
  outline-offset: 1px;
}

.ink-btn-sm {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 6px;
  corner-shape: var(--corner-shape);
  border: 1px solid var(--ink-float-btn-border);
  background: var(--ink-float-btn-bg);
  color: var(--ink-float-fg);
  font-size: 11.5px;
  font-weight: 500;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--duration-quick) var(--ease-smooth-out),
    border-color var(--duration-quick) var(--ease-smooth-out),
    transform 90ms var(--ease-smooth-out);
}

.ink-btn-sm:hover:not(:disabled) {
  background: var(--ink-float-hover);
}

.ink-btn-sm:active:not(:disabled) {
  transform: scale(0.97);
}

.ink-btn-sm:disabled {
  opacity: 0.38;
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

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;
