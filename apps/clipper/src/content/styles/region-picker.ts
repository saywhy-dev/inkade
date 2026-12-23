export const PAGE_UI_REGION_CSS = `
.ink-region-scrim {
  position: fixed;
  inset: 0;
  z-index: 2147483643;
  pointer-events: none;
  background: rgba(9, 10, 14, 0.34);
  transition: clip-path 90ms var(--ease-smooth-out);
}

.ink-region-scrim.locked {
  background: rgba(9, 10, 14, 0.48);
}

.ink-region-scrim.dark-host {
  background: rgba(226, 232, 240, 0.16);
}

.ink-region-scrim.dark-host.locked {
  background: rgba(226, 232, 240, 0.24);
}

.ink-region-box {
  position: fixed;
  z-index: 2147483644;
  pointer-events: none;
  border: 1.5px dashed color-mix(in srgb, var(--ink-accent-bg, #2563eb) 90%, #ffffff);
  background: transparent;
  border-radius: 7px;
  corner-shape: var(--corner-shape);
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.65);
  transition:
    top 90ms var(--ease-smooth-out),
    left 90ms var(--ease-smooth-out),
    width 90ms var(--ease-smooth-out),
    height 90ms var(--ease-smooth-out),
    border-color var(--duration-quick) var(--ease-smooth-out);
}

.ink-region-box.locked {
  border: 2px solid var(--ink-accent-bg, #2563eb);
  box-shadow:
    0 0 0 1.5px rgba(255, 255, 255, 0.85),
    0 8px 28px rgba(0, 0, 0, 0.22);
}

.ink-region-corner {
  position: absolute;
  width: 10px;
  height: 10px;
  border-color: var(--ink-accent-bg, #2563eb);
  border-style: solid;
  pointer-events: none;
}

.ink-region-corner.tl {
  top: -3px;
  left: -3px;
  border-width: 2.5px 0 0 2.5px;
  border-top-left-radius: 4px;
}

.ink-region-corner.tr {
  top: -3px;
  right: -3px;
  border-width: 2.5px 2.5px 0 0;
  border-top-right-radius: 4px;
}

.ink-region-corner.bl {
  bottom: -3px;
  left: -3px;
  border-width: 0 0 2.5px 2.5px;
  border-bottom-left-radius: 4px;
}

.ink-region-corner.br {
  bottom: -3px;
  right: -3px;
  border-width: 0 2.5px 2.5px 0;
  border-bottom-right-radius: 4px;
}

.ink-region-tag {
  position: fixed;
  z-index: 2147483645;
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 8px;
  border-radius: 6px;
  background: var(--ink-float-bg);
  color: var(--ink-float-fg);
  border: 1px solid var(--ink-float-border);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.24);
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.ink-region-tag-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--ink-accent-bg, #2563eb);
  flex-shrink: 0;
}

.ink-region-hud {
  position: fixed;
  top: auto;
  bottom: 18px;
  left: 12px;
  right: 12px;
  margin-inline: auto;
  width: fit-content;
  max-width: calc(100vw - 24px);
  transform: none;
  z-index: 2147483647;
  pointer-events: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 6px 10px 6px 12px;
  border-radius: 14px;
  corner-shape: var(--corner-shape);
  background: var(--ink-float-bg);
  color: var(--ink-float-fg);
  border: 1px solid var(--ink-float-border);
  box-shadow: var(--ink-float-shadow);
  backdrop-filter: blur(14px) saturate(1.15);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  transition: opacity var(--duration-fast) var(--ease-smooth-out), box-shadow var(--duration-fast) var(--ease-smooth-out);
}

.ink-region-hud.dock-top {
  top: 16px;
  bottom: auto;
}

.ink-region-hud-meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ink-float-fg);
  white-space: nowrap;
}

.ink-region-hud-hint {
  font-size: 11px;
  color: var(--ink-float-muted);
  white-space: nowrap;
}

.ink-region-hud-warning {
  font-size: 11px;
  color: var(--ink-float-warning-fg);
  white-space: nowrap;
}

.ink-region-hud-error {
  font-size: 11px;
  color: var(--ink-float-danger-fg);
  white-space: nowrap;
}

.ink-region-nav-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: var(--ink-float-btn-bg);
  border: 1px solid var(--ink-float-btn-border);
}

.ink-region-nav-group .ink-btn-sm,
.ink-region-nav-group .ink-icon-btn {
  height: 22px;
  border: none;
  background: transparent;
}

.ink-region-nav-group .ink-btn-sm:hover:not(:disabled),
.ink-region-nav-group .ink-icon-btn:hover:not(:disabled) {
  background: var(--ink-float-hover);
}

.ink-locked-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: var(--ink-accent-soft);
  color: var(--ink-float-fg);
  border: 1px solid color-mix(in srgb, var(--ink-accent-bg, #2563eb) 42%, transparent);
}
`;
