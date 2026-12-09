const OVERLAY_PERMISSION = "android.permission.SYSTEM_ALERT_WINDOW";

/**
 * Pure manifest transform removing the Expo-template `SYSTEM_ALERT_WINDOW` permission.
 *
 * Inkade never draws system overlay windows (all floating chrome lives inside the app's own window
 * hierarchy), so the release manifest must not request it. `src/debug` / `src/debugOptimized`
 * manifests keep their own copy for the Expo dev-client overlay and are never touched here.
 */
function stripOverlayPermission(androidManifest) {
  const manifest = androidManifest?.manifest;
  const permissions = manifest?.["uses-permission"];
  if (!Array.isArray(permissions)) return androidManifest;
  manifest["uses-permission"] = permissions.filter(
    (entry) => entry?.$?.["android:name"] !== OVERLAY_PERMISSION,
  );
  return androidManifest;
}

module.exports = { OVERLAY_PERMISSION, stripOverlayPermission };
