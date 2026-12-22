export const PAGE_UI_TOOLBAR_HIGHLIGHTS_CSS = `
.ink-overlay-layer {
  position: fixed;
  inset: 0;
  z-index: 2147483640;
  pointer-events: none;
}

.ink-overlay-layer.in-reader {
  z-index: 2147483643;
}

.ink-hl-rect {
  position: fixed;
  border-radius: 2.5px;
  pointer-events: none;
  transition:
    opacity var(--duration-fast) var(--ease-smooth-out),
    box-shadow var(--duration-fast) var(--ease-smooth-out);
}

.ink-hl-rect.amber {
  background: rgba(251, 191, 36, 0.24);
  border-bottom: 1.5px solid rgba(217, 119, 6, 0.72);
}

.ink-hl-rect.rose {
  background: rgba(251, 113, 133, 0.22);
  border-bottom: 1.5px solid rgba(225, 29, 72, 0.72);
}

.ink-hl-rect.emerald {
  background: rgba(52, 211, 153, 0.22);
  border-bottom: 1.5px solid rgba(5, 150, 105, 0.72);
}

.ink-hl-rect.sky {
  background: rgba(56, 189, 248, 0.22);
  border-bottom: 1.5px solid rgba(2, 132, 199, 0.72);
}

.ink-hl-rect.violet {
  background: rgba(167, 139, 250, 0.22);
  border-bottom: 1.5px solid rgba(124, 58, 237, 0.72);
}

.ink-hl-rect.slate {
  background: rgba(148, 163, 184, 0.24);
  border-bottom: 1.5px solid rgba(71, 85, 105, 0.72);
}

.ink-hl-rect.pulse {
  box-shadow: 0 0 0 2px var(--ink-accent-bg, #2563eb);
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
  transform: translate(-3px, -7px);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  padding: 0;
  transition: transform 90ms var(--ease-smooth-out);
}

.ink-hl-pin:hover {
  transform: translate(-3px, -7px) scale(1.12);
}

.ink-hl-pin:focus-visible {
  outline: 2px solid var(--focus-ring-light);
  outline-offset: 2px;
}

.ink-hl-pin.amber { background: #d97706; }
.ink-hl-pin.rose { background: #e11d48; }
.ink-hl-pin.emerald { background: #059669; }
.ink-hl-pin.sky { background: #0284c7; }
.ink-hl-pin.violet { background: #7c3aed; }
.ink-hl-pin.slate { background: #475569; }

.ink-toolbar-pill {
  display: inline-flex;
  align-items: center;
  height: 36px;
  padding: 0 7px;
  border-radius: 999px;
  corner-shape: round;
}

.ink-toolbar-drawer {
  width: 304px;
  max-width: calc(100vw - 24px);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ink-toolbar-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.ink-dot-btn {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  corner-shape: round;
  border: 1.5px solid rgba(255, 255, 255, 0.24);
  cursor: pointer;
  padding: 0;
  transition:
    transform var(--duration-quick) var(--ease-smooth-out),
    box-shadow var(--duration-quick) var(--ease-smooth-out);
}

:host([data-ink-theme="light"]) .ink-dot-btn {
  border-color: rgba(15, 23, 42, 0.16);
}

.ink-dot-btn:hover { transform: scale(1.14); }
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
.ink-dot-btn.rose { background: #f43f5e; }
.ink-dot-btn.emerald { background: #10b981; }
.ink-dot-btn.sky { background: #0ea5e9; }
.ink-dot-btn.violet { background: #8b5cf6; }
.ink-dot-btn.slate { background: #64748b; }

.ink-popover {
  width: 304px;
  max-width: calc(100vw - 24px);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  z-index: 2147483646;
}

.ink-popover-quote {
  font-size: 11.5px;
  color: var(--ink-float-muted);
  background: var(--ink-float-quote-bg);
  border: 1px solid var(--ink-float-border);
  border-left: 2.5px solid var(--ink-accent-bg, #2563eb);
  border-radius: 6px;
  corner-shape: var(--corner-shape);
  padding: 6px 9px;
  max-height: 64px;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  line-height: 1.48;
}

.ink-popover-textarea {
  width: 100%;
  min-height: 64px;
  border-radius: 7px;
  corner-shape: var(--corner-shape);
  border: 1px solid var(--ink-float-btn-border);
  background: var(--ink-float-input-bg);
  color: var(--ink-float-fg);
  padding: 7px 9px;
  font-size: 12.5px;
  line-height: 1.5;
  font-family: inherit;
  resize: vertical;
  transition: border-color var(--duration-quick) var(--ease-smooth-out);
}

.ink-popover-textarea::placeholder {
  color: var(--ink-float-muted);
}

.ink-popover-textarea:focus-visible {
  outline: none;
  border-color: var(--ink-float-fg);
}

.ink-popover-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.ink-popover-actions.spaced {
  padding-top: 4px;
}

.ink-popover-title {
  font-size: 12.5px;
  font-weight: 600;
}

.ink-popover-hint {
  font-size: 11px;
  color: var(--ink-float-muted);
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

.ink-toast-stack {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 2147483647;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: min(352px, calc(100vw - 24px));
  pointer-events: auto;
}

.ink-toast {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 9px;
  padding: 10px 12px;
  border-radius: 10px;
  corner-shape: var(--corner-shape);
  background: var(--ink-float-bg);
  color: var(--ink-float-fg);
  border: 1px solid var(--ink-float-border);
  box-shadow: var(--ink-float-shadow);
  backdrop-filter: blur(14px) saturate(1.15);
  font-size: 12.5px;
  line-height: 1.4;
}

.ink-toast.success { border-color: color-mix(in srgb, var(--ink-float-success-fg) 42%, var(--ink-float-border)); }
.ink-toast.error { border-color: var(--ink-float-danger-border); }

.ink-toast-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.ink-toast-text {
  flex: 1;
}

.ink-toast.success .ink-toast-icon { color: var(--ink-float-success-fg); }
.ink-toast.error .ink-toast-icon { color: var(--ink-float-danger-fg); }
.ink-toast.info .ink-toast-icon { color: var(--ink-float-info-fg); }

.ink-toast-progress {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  transform: scaleX(1);
  transform-origin: left center;
  background: var(--ink-accent-bg, #2563eb);
  opacity: 0.72;
}

.ink-toast.success .ink-toast-progress { background: var(--ink-float-success-fg); }
.ink-toast.error .ink-toast-progress { background: var(--ink-float-danger-fg); }

.ink-toast-link {
  color: var(--ink-float-fg);
  font-weight: 600;
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  background: none;
  border: none;
  border-radius: 4px;
  padding: 0 3px;
  font-size: 12px;
  white-space: nowrap;
}

.ink-toast-link:focus-visible {
  outline: 2px solid var(--ink-float-focus);
  outline-offset: 2px;
}

.ink-toast-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-float-muted);
  cursor: pointer;
  background: none;
  border: none;
  border-radius: 5px;
  padding: 2px;
  line-height: 1;
}

.ink-toast-close:hover {
  color: var(--ink-float-fg);
  background: var(--ink-float-hover);
}

.ink-toast-close:focus-visible {
  outline: 2px solid var(--ink-float-focus);
  outline-offset: 2px;
}

.ink-toolbar-note-btn {
  position: relative;
}

.ink-draft-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--ink-accent-bg, #2563eb);
}

.ink-visibility-menu {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ink-drifted-pill {
  position: fixed;
  left: 18px;
  bottom: 18px;
  z-index: 2147483645;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 999px;
  corner-shape: round;
  font-size: 12px;
  font-weight: 500;
  font-family: inherit;
  color: var(--ink-float-fg);
  cursor: pointer;
}

.ink-drifted-popover {
  position: fixed;
  left: 18px;
  bottom: 56px;
  z-index: 2147483646;
  width: 320px;
  max-width: calc(100vw - 36px);
  max-height: min(360px, calc(100vh - 96px));
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: hidden;
}

.ink-drifted-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow-y: auto;
}

.ink-drifted-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px;
  border-radius: 8px;
  border: 1px solid var(--ink-float-border);
  background: var(--ink-float-quote-bg);
}
`;
