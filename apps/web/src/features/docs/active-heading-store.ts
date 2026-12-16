export interface ActiveHeadingStore {
  getSnapshot(): string | null;
  set(next: string | null): void;
  subscribe(listener: () => void): () => void;
}

export function createActiveHeadingStore(): ActiveHeadingStore {
  let current: string | null = null;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    set: (next: string | null) => {
      if (current === next) return;
      current = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function scrollContainerToElement(
  container: HTMLElement | null,
  target: HTMLElement | null,
  block: "start" | "center",
  offsetPx = 20,
): void {
  if (!container || !target) return;
  const containerRect = container.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const nextTop =
    block === "center"
      ? container.scrollTop +
        (targetRect.top - containerRect.top) -
        (containerRect.height - targetRect.height) / 2
      : container.scrollTop + (targetRect.top - containerRect.top) - offsetPx;
  container.scrollTo({ top: Math.max(0, nextTop), behavior: "smooth" });
}
