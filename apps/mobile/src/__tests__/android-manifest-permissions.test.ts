import { describe, expect, test } from "bun:test";
import {
  OVERLAY_PERMISSION,
  stripOverlayPermission,
} from "../../plugins/android-manifest-permissions.js";

function buildManifest(permissionNames: readonly string[]) {
  return {
    manifest: {
      $: { "xmlns:android": "http://schemas.android.com/apk/res/android" },
      "uses-permission": permissionNames.map((name) => ({ $: { "android:name": name } })),
      application: { $: { "android:name": ".MainApplication" } },
    },
  };
}

describe("DEF-21a release manifest permission hygiene", () => {
  test("strips SYSTEM_ALERT_WINDOW while keeping every other permission intact", () => {
    const manifest = buildManifest([
      "android.permission.INTERNET",
      OVERLAY_PERMISSION,
      "android.permission.VIBRATE",
    ]);

    const stripped = stripOverlayPermission(manifest);
    expect(stripped.manifest["uses-permission"]).toEqual([
      { $: { "android:name": "android.permission.INTERNET" } },
      { $: { "android:name": "android.permission.VIBRATE" } },
    ]);
    expect(stripped.manifest.application).toEqual({ $: { "android:name": ".MainApplication" } });
  });

  test("is idempotent and tolerates manifests without an overlay permission", () => {
    const manifest = buildManifest(["android.permission.INTERNET"]);
    const once = stripOverlayPermission(manifest);
    const twice = stripOverlayPermission(once);
    expect(twice).toEqual(once);
    expect(twice.manifest["uses-permission"]).toHaveLength(1);
  });

  test("returns malformed manifests untouched instead of throwing", () => {
    expect(stripOverlayPermission(undefined)).toBeUndefined();
    const noPermissions = { manifest: { $: {} } };
    expect(stripOverlayPermission(noPermissions)).toEqual(noPermissions);
  });
});
