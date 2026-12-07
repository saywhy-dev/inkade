const { withXcodeProject } = require("expo/config-plugins");

const IOS_WEB_DIST_PHASE_NAME = "[Inkade] Sync Bundled Web Dist";

function buildIosWebDistShellScript() {
  return [
    'SRC_DIR="${PROJECT_DIR}/../assets/web-dist"',
    'DEST_DIR="${BUILT_PRODUCTS_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/web-dist"',
    'if [ -f "${SRC_DIR}/index.html" ]; then mkdir -p "${DEST_DIR}" && rsync -a --delete "${SRC_DIR}/" "${DEST_DIR}/"; else rm -rf "${DEST_DIR}"; fi',
  ].join("; ");
}

/**
 * Mirrors `apps/mobile/assets/web-dist` into `${BUILT_PRODUCTS_DIR}/${UNLOCALIZED_RESOURCES_FOLDER_PATH}/web-dist`
 * during Xcode builds so `InkadeOfflineSchemeHandler` serves `Bundle.main.resourceURL/web-dist/index.html`
 * without CocoaPods parent-directory traversal warnings, and skips cleanly if `web-dist` is absent.
 */
function withIosWebDist(config) {
  return withXcodeProject(config, (mod) => {
    const project = mod.modResults;
    const shellScript = buildIosWebDistShellScript();

    const nativeTargets = project.pbxNativeTargetSection();
    const targetEntry = Object.entries(nativeTargets).find(
      ([key, value]) =>
        !key.endsWith("_comment") &&
        value &&
        value.productType === '"com.apple.product-type.application"',
    );
    if (!targetEntry) {
      return mod;
    }

    const [targetUuid, targetObj] = targetEntry;
    const buildPhases = project.hash.project.objects.PBXShellScriptBuildPhase || {};
    const alreadyExists = (targetObj.buildPhases || []).some((phaseRef) => {
      const phase = buildPhases[phaseRef.value];
      return (
        phase &&
        (phase.name === IOS_WEB_DIST_PHASE_NAME || phase.name === `"${IOS_WEB_DIST_PHASE_NAME}"`)
      );
    });

    if (!alreadyExists) {
      project.addBuildPhase([], "PBXShellScriptBuildPhase", IOS_WEB_DIST_PHASE_NAME, targetUuid, {
        shellPath: "/bin/sh",
        shellScript,
        alwaysOutOfDate: 1,
      });
    }

    return mod;
  });
}

module.exports = withIosWebDist;
module.exports.buildIosWebDistShellScript = buildIosWebDistShellScript;
