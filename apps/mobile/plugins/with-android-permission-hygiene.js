const { withAndroidManifest } = require("expo/config-plugins");
const { stripOverlayPermission } = require("./android-manifest-permissions.js");

/**
 * Persists release-manifest permission hygiene across future `expo prebuild --clean` runs.
 */
function withAndroidPermissionHygiene(config) {
  return withAndroidManifest(config, (mod) => {
    mod.modResults = stripOverlayPermission(mod.modResults);
    return mod;
  });
}

module.exports = withAndroidPermissionHygiene;
