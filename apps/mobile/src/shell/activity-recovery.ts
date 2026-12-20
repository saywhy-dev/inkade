import { useRouter, useSegments } from "expo-router";
import { createContext, useContext, useLayoutEffect, useState } from "react";
import { Platform } from "react-native";
import { getAndroidActivityLineage } from "../../modules/inkade-offline-shell/index.ts";
import type { CaptureInput } from "../capture/useCaptureFormState.ts";
import { MOBILE_TAB_ROUTES } from "../navigation/mobile-navigation.ts";
import { registerMobileSessionPurgeListener } from "../storage/session-purge.ts";
import { useAppStore, type MobileAppState } from "../store/app-store.ts";
import { resolvePendingDeepLinkScopeKey } from "./pending-deep-link.ts";
import type { MobileTabKey } from "./tab-fab-visibility.ts";
import { AUDIT_PRINCIPAL_KINDS } from "@inkade/core";

interface ActivityScreen {
  readonly lineage: string;
  readonly scope: string;
  readonly tab: MobileTabKey;
  capture: CaptureInput | null;
}

// Android starts the replacement surface before it necessarily stops the previous one.
// Keep just the last committed screen, never a router, credential, or stack of private drafts.
let screen: ActivityScreen | null = null;
let owner: ActivitySurface | null = null;

function captureScope(state: MobileAppState): string | null {
  const { connection, activeWorkspaceId, sessionExpired, fetchStatus } = state;
  if (connection.status !== "connected" || sessionExpired || fetchStatus === "revoked") return null;
  const { whoami } = connection;
  const principal = whoami.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User ? whoami.userId : whoami.tokenId;
  if (!principal?.trim() || !whoami.serverInstanceId?.trim() || !whoami.workspaceId.trim()) return null;
  if (activeWorkspaceId && activeWorkspaceId !== whoami.workspaceId) return null;
  return JSON.stringify([whoami.serverInstanceId, resolvePendingDeepLinkScopeKey(state)]);
}

registerMobileSessionPurgeListener(() => { screen = null; });
useAppStore.subscribe((next, prev) => {
  if (!screen) return;
  const { connection } = next;
  if (next.sessionExpired || next.fetchStatus === "revoked" || next.activeWorkspaceId !== prev.activeWorkspaceId) {
    screen = null;
    return;
  }
  if (connection === prev.connection) return;
  // Only the transient bootstrap step of the replacing surface can retain the slot.
  if (connection.status === "connecting" && owner?.booting && prev.connection.status === "connected" &&
      connection.baseUrl === prev.connection.baseUrl && connection.authMode === prev.connection.authMode &&
      connection.token === prev.connection.token) return;
  if (captureScope(next) !== screen.scope) screen = null;
});

class ActivitySurface {
  booting = true;
  private lineage: string | null = null;
  private resume: "index" | "tab" | "capture" | null = null;

  get active(): boolean { return owner === this; }

  async initialize(verified: boolean): Promise<void> {
    const lineage = await getAndroidActivityLineage().catch((error: unknown) => {
      console.warn("[activity] Cannot identify the Android host", error);
      return null;
    });
    if (!this.active) return;
    this.booting = false;
    this.lineage = lineage;
    if (verified && lineage && screen?.lineage === lineage &&
        screen.scope === captureScope(useAppStore.getState())) {
      this.resume = "index";
    } else {
      screen = null;
    }
  }

  resolveIndex(link: string | null): string {
    if (!this.active || link || !screen || this.resume !== "index") {
      this.clear();
      return link ?? MOBILE_TAB_ROUTES.daily;
    }
    this.resume = screen.capture ? "tab" : null;
    return MOBILE_TAB_ROUTES[screen.tab];
  }

  visit(group: string | undefined, tab: string | undefined): boolean {
    if (!this.active || !this.lineage || !group) return false;
    if (group === "capture") {
      if (this.resume === "index") this.clear();
      return false;
    }
    const scope = captureScope(useAppStore.getState());
    if (!scope || group !== "(tabs)" || !tab || !Object.hasOwn(MOBILE_TAB_ROUTES, tab)) {
      this.clear();
      return false;
    }
    if (this.resume === "tab" && screen?.tab === tab && screen.capture) {
      this.resume = "capture";
      return true;
    }
    if (this.resume !== "capture" || screen?.tab !== tab) {
      this.resume = null;
      screen = { lineage: this.lineage, scope, tab: tab as MobileTabKey, capture: null };
    }
    return false;
  }

  get hasCommittedRoute(): boolean {
    return Boolean(this.active && screen);
  }

  get returnRoute(): string {
    return MOBILE_TAB_ROUTES[this.active && screen ? screen.tab : "daily"];
  }

  get initialInput(): CaptureInput | null {
    const draft = screen?.capture;
    if (!this.active || this.resume !== "capture" || !draft) return null;
    const { connection } = useAppStore.getState();
    if (connection.status !== "connected") return null;
    if (draft.selectedSpaceId && !connection.whoami.visibleSpaces.some((space) =>
      space.id === draft.selectedSpaceId && !space.archivedAt)) return null;
    return draft;
  }

  remember(input: CaptureInput | null): void {
    if (!this.active || !screen) return;
    this.resume = null;
    screen.capture = input;
  }

  clear(): void {
    if (!this.active) return;
    this.resume = null;
    screen = null;
  }
}

export const ActivitySurfaceContext = createContext<ActivitySurface | null>(null);

/** An A → B → A switch can be batched into a single render. Invalidate even in that case. */
export function useCaptureScopeKey(): number {
  const surface = useContext(ActivitySurfaceContext);
  const [epoch, setEpoch] = useState(0);
  useLayoutEffect(() => {
    if (!surface) return;
    return useAppStore.subscribe((next, prev) => {
      if (!surface.active) return;
      if (next.connection === prev.connection && next.activeWorkspaceId === prev.activeWorkspaceId &&
          next.sessionExpired === prev.sessionExpired && next.fetchStatus === prev.fetchStatus) return;
      if (captureScope(next) !== captureScope(prev)) setEpoch((value) => value + 1);
    });
  }, [surface]);
  return epoch;
}

export function useActivitySurface() {
  const [surface] = useState(() => Platform.OS === "android" ? new ActivitySurface() : null);
  const [ready, setReady] = useState(surface === null);
  useLayoutEffect(() => {
    if (!surface) return;
    owner = surface;
    return () => {
      if (owner === surface) owner = null;
    };
  }, [surface]);
  useActivityRoute(ready ? surface : null);
  return { surface, ready, setReady };
}

/** Restore the modal only after its actual return tab has mounted. */
function useActivityRoute(surface: ActivitySurface | null): void {
  const segments: readonly string[] = useSegments();
  const router = useRouter();
  const group = segments[0];
  const route = segments[1];
  useLayoutEffect(() => {
    if (surface?.visit(group, route)) router.push("/capture");
  }, [surface, router, group, route]);
}
