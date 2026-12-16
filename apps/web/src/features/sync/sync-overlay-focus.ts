/**
 * The sync status pill is the only affordance that opens sync layers from the header. When a
 * conflict dialog closes, focus returns here — never to the popover action button that unmounted
 * when the menu closed.
 */
export const SYNC_PILL_TRIGGER_PROPS = { "data-sync-pill-trigger": "true" } as const;

const SYNC_PILL_TRIGGER_SELECTOR = '[data-sync-pill-trigger="true"]';

export function resolveSyncPillTrigger(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const candidates = document.querySelectorAll<HTMLElement>(SYNC_PILL_TRIGGER_SELECTOR);
  for (const candidate of candidates) {
    if (candidate.isConnected) return candidate;
  }
  return null;
}
