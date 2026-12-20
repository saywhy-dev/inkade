/**
 * Host-environment signals exposed to the React Native module mocks: the current Expo Router
 * location, OS keyboard lifecycle events, and the mocked safe-area insets. Kept out of
 * `rn-module-mocks.ts` so the mock registry stays a focused, size-bounded module.
 */

export interface MockRouteLocation {
  readonly pathname: string;
  readonly segmentList: readonly string[];
}

export type MockKeyboardEventName =
  | "keyboardWillShow"
  | "keyboardDidShow"
  | "keyboardWillHide"
  | "keyboardDidHide";

export interface MockKeyboardEventPayload {
  readonly endCoordinates: {
    readonly height: number;
    readonly screenX: number;
    readonly screenY: number;
  };
}

export interface MockSafeAreaInsets {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** Safe-area insets reported by the mocked `useSafeAreaInsets` on every mounted screen. */
export const MOCK_SAFE_AREA_INSETS: MockSafeAreaInsets = { top: 44, bottom: 34, left: 0, right: 0 };

let currentSafeAreaInsets: MockSafeAreaInsets = MOCK_SAFE_AREA_INSETS;

export function setMockSafeAreaInsets(next: MockSafeAreaInsets): void {
  currentSafeAreaInsets = next;
}

export function getMockSafeAreaInsets(): MockSafeAreaInsets {
  return currentSafeAreaInsets;
}

export function resetMockSafeAreaInsets(): void {
  currentSafeAreaInsets = MOCK_SAFE_AREA_INSETS;
}

const DEFAULT_PATHNAME = "/(tabs)/daily";
const DEFAULT_SEGMENTS: readonly string[] = ["(tabs)", "daily"];
const DEFAULT_KEYBOARD_EVENT: MockKeyboardEventPayload = {
  endCoordinates: { height: 336, screenX: 0, screenY: 508 },
};

let currentPathname = DEFAULT_PATHNAME;
let currentSegments: readonly string[] = DEFAULT_SEGMENTS;
let screenFocused = true;

const focusSubscriptions = new Set<() => void>();

/**
 * Drives the mocked `useIsFocused` (from `expo-router`) and notifies subscribers so mounted screens
 * re-render exactly like a real tab/blur transition.
 */
export function setMockScreenFocused(next: boolean): void {
  if (screenFocused === next) return;
  screenFocused = next;
  for (const listener of [...focusSubscriptions]) listener();
}

export function getMockScreenFocused(): boolean {
  return screenFocused;
}

export function subscribeMockScreenFocused(listener: () => void): () => void {
  focusSubscriptions.add(listener);
  return () => {
    focusSubscriptions.delete(listener);
  };
}

export function resetMockScreenFocus(): void {
  screenFocused = true;
  focusSubscriptions.clear();
}

const keyboardSubscriptions = new Map<string, Set<(event: MockKeyboardEventPayload) => void>>();

/**
 * Overrides the Expo Router location exposed to `usePathname` / `useSegments` so tab-level tests can
 * mount the real layout on a non-default route (e.g. `/inbox`, where the capture FAB is eligible).
 */
export function setMockRouteLocation(location: MockRouteLocation): void {
  currentPathname = location.pathname;
  currentSegments = [...location.segmentList];
}

export function getMockPathname(): string {
  return currentPathname;
}

export function getMockSegments(): readonly string[] {
  return currentSegments;
}

export function resetMockRouteLocation(): void {
  currentPathname = DEFAULT_PATHNAME;
  currentSegments = DEFAULT_SEGMENTS;
}

/** Registers a mocked `Keyboard.addListener` subscription and returns its unsubscribe handle. */
export function subscribeMockKeyboard(
  event: string,
  listener: (payload: MockKeyboardEventPayload) => void,
): { readonly remove: () => void } {
  const listeners =
    keyboardSubscriptions.get(event) ?? new Set<(payload: MockKeyboardEventPayload) => void>();
  listeners.add(listener);
  keyboardSubscriptions.set(event, listeners);
  return {
    remove: () => {
      listeners.delete(listener);
    },
  };
}

export function resetMockKeyboard(): void {
  keyboardSubscriptions.clear();
}

/**
 * Emits an OS keyboard lifecycle event to every listener registered through the mocked
 * `Keyboard.addListener`, mirroring the native events the tab layout reacts to.
 */
export function emitMockKeyboardEvent(
  event: MockKeyboardEventName,
  payload: MockKeyboardEventPayload = DEFAULT_KEYBOARD_EVENT,
): void {
  const listeners = keyboardSubscriptions.get(event);
  if (!listeners) return;
  for (const listener of [...listeners]) listener(payload);
}
