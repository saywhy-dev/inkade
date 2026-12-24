const ANDROID_EDGE_TO_EDGE_IME_SAFETY_DP = 4;

/**
 * Pure calculation for Android 15 edge-to-edge IME bottom inset.
 *
 * Under Android 15 enforced edge-to-edge, `Keyboard.keyboardDidShow` often reports
 * `endCoordinates.height` excluding the system navigation bar inset (`bottomSafeAreaInset`),
 * causing ScrollViews and bottom CTAs to extend behind the top ~24dp of the IME. Taking the
 * maximum of `height + bottomSafeAreaInset` and `screenHeight - screenY` plus a small safety
 * buffer keeps all ScrollView content strictly above the visible IME top edge.
 */
export function resolveAndroidKeyboardInset(params: {
  readonly endCoordinatesHeight?: number | undefined;
  readonly endCoordinatesScreenY?: number | undefined;
  readonly screenHeight: number;
  readonly bottomSafeAreaInset: number;
}): number {
  const rawHeight = Math.max(0, Math.round(params.endCoordinatesHeight ?? 0));
  if (rawHeight <= 0) return 0;
  const safeBottom = Math.max(0, Math.round(params.bottomSafeAreaInset));
  const fromScreenY =
    typeof params.endCoordinatesScreenY === "number" &&
    params.endCoordinatesScreenY > 0 &&
    params.screenHeight > params.endCoordinatesScreenY
      ? Math.round(params.screenHeight - params.endCoordinatesScreenY)
      : 0;
  return Math.max(rawHeight + safeBottom, fromScreenY) + ANDROID_EDGE_TO_EDGE_IME_SAFETY_DP;
}

/**
 * Computes bottom content padding for the Connect ScrollView so focused fields and actions keep
 * safe clearance above the IME toolbar instead of collapsing to 20dp.
 */
export function resolveConnectScrollBottomPadding(params: {
  readonly keyboardInset: number;
  readonly bottomSafeAreaInset: number;
}): number {
  const safeBottom = Math.max(0, Math.round(params.bottomSafeAreaInset));
  return params.keyboardInset > 0
    ? Math.max(safeBottom, 16) + 24
    : Math.max(safeBottom, 24) + 24;
}
