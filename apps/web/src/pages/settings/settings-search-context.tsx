import type React from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import type { SettingsSectionId } from "./types.ts";

const HIGHLIGHT_WAIT_TIMEOUT_MS = 2000;
const HIGHLIGHT_VISIBLE_DURATION_MS = 2500;

function escapeCssAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

export const SettingsHighlightContext = createContext<string | null>(null);

export interface SettingsSearchRegistryValue {
  readonly highlightedSettingId: string | null;
  readonly highlightNonce: number;
  readonly registerSettingAnchor: (id: string, element: HTMLElement | null) => void;
  readonly registerDisclosureGroup: (
    settingIds: readonly string[],
    openFn: () => void,
  ) => () => void;
}

export const SettingsSearchRegistryContext = createContext<SettingsSearchRegistryValue | null>(null);

export function useHighlightedSettingId(): string | null {
  return useContext(SettingsHighlightContext);
}

export function useSettingsSearchRegistry(): SettingsSearchRegistryValue | null {
  return useContext(SettingsSearchRegistryContext);
}

/**
 * Registers a collapsible `SettingsDisclosure` group so settings search automatically expands
 * it whenever any matching `settingId` inside the group is selected.
 */
export function useSettingsDisclosureAutoExpand(
  settingIds: readonly string[],
  onExpand: () => void,
): void {
  const registry = useContext(SettingsSearchRegistryContext);
  const idsRef = useRef<readonly string[]>(settingIds);
  const onExpandRef = useRef(onExpand);

  useLayoutEffect(() => {
    idsRef.current = settingIds;
    onExpandRef.current = onExpand;
  });

  const idsKey = settingIds.join("\0");

  useEffect(() => {
    if (!registry) return;
    return registry.registerDisclosureGroup(idsRef.current, () => onExpandRef.current());
  }, [idsKey, registry]);

  const highlightedSettingId = registry?.highlightedSettingId ?? null;
  const highlightNonce = registry?.highlightNonce ?? 0;

  useEffect(() => {
    if (!highlightedSettingId) return;
    if (idsRef.current.includes(highlightedSettingId)) {
      onExpandRef.current();
    }
  }, [highlightNonce, highlightedSettingId]);
}

export interface SettingsHighlightRequest {
  readonly id: string;
  readonly nonce: number;
}

interface DisclosureRegistration {
  readonly ids: ReadonlySet<string>;
  readonly openFn: () => void;
}

function useHighlightTargetControl(onClear: () => void) {
  const appliedElRef = useRef<HTMLElement | null>(null);
  const waitTimerRef = useRef<number>(0);
  const clearTimerRef = useRef<number>(0);

  const clearTimers = useCallback((): void => {
    if (waitTimerRef.current) {
      window.clearTimeout(waitTimerRef.current);
      waitTimerRef.current = 0;
    }
    if (clearTimerRef.current) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = 0;
    }
  }, []);

  const clearDomHighlight = useCallback((): void => {
    if (appliedElRef.current) {
      appliedElRef.current.removeAttribute("data-highlighted");
      appliedElRef.current = null;
    }
  }, []);

  const activateTarget = useCallback(
    (targetEl: HTMLElement): void => {
      clearTimers();
      if (appliedElRef.current && appliedElRef.current !== targetEl) {
        clearDomHighlight();
      }
      if (typeof targetEl.scrollIntoView === "function") {
        targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      if (!targetEl.hasAttribute("data-highlighted")) {
        targetEl.setAttribute("data-highlighted", "true");
        appliedElRef.current = targetEl;
      }
      clearTimerRef.current = window.setTimeout(() => {
        clearTimerRef.current = 0;
        onClear();
      }, HIGHLIGHT_VISIBLE_DURATION_MS);
    },
    [clearDomHighlight, clearTimers, onClear],
  );

  const scheduleMissingTimeout = useCallback((): void => {
    waitTimerRef.current = window.setTimeout(() => {
      waitTimerRef.current = 0;
      onClear();
    }, HIGHLIGHT_WAIT_TIMEOUT_MS);
  }, [onClear]);

  return { clearTimers, clearDomHighlight, activateTarget, scheduleMissingTimeout };
}

/**
 * Declarative anchor & disclosure auto-expand registry for settings search. Replaces `MutationObserver`
 * polling with synchronous disclosure expansion and direct ref registration (plus one initial-mount
 * `querySelector` fallback for legacy pages without explicit anchor refs).
 */
export function useSettingsDeclarativeRegistry({
  highlightRequest,
  activeSection,
  contentViewportRef,
  onClear,
}: {
  readonly highlightRequest: SettingsHighlightRequest | null;
  readonly activeSection: SettingsSectionId;
  readonly contentViewportRef: React.RefObject<HTMLDivElement | null>;
  readonly onClear: () => void;
}) {
  const anchorsRef = useRef<Map<string, HTMLElement>>(new Map());
  const disclosuresRef = useRef<Set<DisclosureRegistration>>(new Set());
  const activeIdRef = useRef<string | null>(highlightRequest?.id ?? null);
  const { clearTimers, clearDomHighlight, activateTarget, scheduleMissingTimeout } =
    useHighlightTargetControl(onClear);

  useLayoutEffect(() => {
    activeIdRef.current = highlightRequest?.id ?? null;
  }, [highlightRequest?.id]);

  const registerSettingAnchor = useCallback(
    (id: string, element: HTMLElement | null): void => {
      if (!element) {
        anchorsRef.current.delete(id);
        return;
      }
      anchorsRef.current.set(id, element);
      if (activeIdRef.current === id) {
        activateTarget(element);
      }
    },
    [activateTarget],
  );

  const registerDisclosureGroup = useCallback(
    (settingIds: readonly string[], openFn: () => void): (() => void) => {
      const entry: DisclosureRegistration = { ids: new Set(settingIds), openFn };
      disclosuresRef.current.add(entry);
      return () => {
        disclosuresRef.current.delete(entry);
      };
    },
    [],
  );

  const expandDisclosureForSetting = useCallback((id: string): void => {
    for (const entry of disclosuresRef.current) {
      if (entry.ids.has(id)) entry.openFn();
    }
  }, []);

  useEffect(() => {
    if (!highlightRequest) {
      clearTimers();
      clearDomHighlight();
      return;
    }
    const registered = anchorsRef.current.get(highlightRequest.id);
    if (registered?.isConnected) {
      activateTarget(registered);
    } else {
      const root = contentViewportRef.current ?? document;
      const fallbackEl = root.querySelector<HTMLElement>(
        `[data-setting-id="${escapeCssAttrValue(highlightRequest.id)}"]`,
      );
      if (fallbackEl) activateTarget(fallbackEl);
      else scheduleMissingTimeout();
    }
    return () => {
      clearTimers();
      clearDomHighlight();
    };
  }, [
    activeSection,
    activateTarget,
    clearDomHighlight,
    clearTimers,
    contentViewportRef,
    highlightRequest,
    scheduleMissingTimeout,
  ]);

  const registryValue = useMemo<SettingsSearchRegistryValue>(
    () => ({
      highlightedSettingId: highlightRequest?.id ?? null,
      highlightNonce: highlightRequest?.nonce ?? 0,
      registerSettingAnchor,
      registerDisclosureGroup,
    }),
    [highlightRequest?.id, highlightRequest?.nonce, registerDisclosureGroup, registerSettingAnchor],
  );

  return { registryValue, expandDisclosureForSetting };
}
