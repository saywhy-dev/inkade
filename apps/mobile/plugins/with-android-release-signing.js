const { withAppBuildGradle } = require("expo/config-plugins");

const RELEASE_SIGNING_MARKER = "// @inkade-release-signing";
const DEBUG_RELEASE_SIGNING_OPT_IN = "INKADE_ALLOW_DEBUG_RELEASE_SIGNING";

const SIGNING_VALUES_BLOCK = `${RELEASE_SIGNING_MARKER}
// Fail-closed release signing: a release artifact is only signed with a real upload keystore
// supplied through Gradle properties (gradle.properties) or environment variables. Falling back to
// the debug keystore requires the explicit ${DEBUG_RELEASE_SIGNING_OPT_IN}=true local-QA opt-in.
def inkadeSigningValue = { String name ->
    def raw = project.findProperty(name) ?: System.getenv(name)
    raw == null ? null : raw.toString().trim()
}
def inkadeUploadStoreFile = inkadeSigningValue("INKADE_ANDROID_UPLOAD_STORE_FILE")
def inkadeUploadStorePassword = inkadeSigningValue("INKADE_ANDROID_UPLOAD_STORE_PASSWORD")
def inkadeUploadKeyAlias = inkadeSigningValue("INKADE_ANDROID_UPLOAD_KEY_ALIAS")
def inkadeUploadKeyPassword = inkadeSigningValue("INKADE_ANDROID_UPLOAD_KEY_PASSWORD")
def inkadeUploadConfigured = [inkadeUploadStoreFile, inkadeUploadStorePassword, inkadeUploadKeyAlias, inkadeUploadKeyPassword].every { it != null && !it.isEmpty() }
def inkadeAllowDebugReleaseSigning = inkadeSigningValue("${DEBUG_RELEASE_SIGNING_OPT_IN}") == "true"
def inkadeDebugOnlyBuild = !gradle.startParameter.taskNames.isEmpty() && gradle.startParameter.taskNames.every { it.toLowerCase().contains("debug") }

`;

const UPLOAD_SIGNING_CONFIG_BLOCK = `inkadeUpload {
    if (inkadeUploadConfigured) {
        storeFile file(inkadeUploadStoreFile)
        storePassword inkadeUploadStorePassword
        keyAlias inkadeUploadKeyAlias
        keyPassword inkadeUploadKeyPassword
    }
}`;

const RELEASE_SIGNING_SELECTION = `${RELEASE_SIGNING_MARKER}: never default to the debug keystore
if (inkadeUploadConfigured) {
    signingConfig signingConfigs.inkadeUpload
} else if (inkadeAllowDebugReleaseSigning) {
    logger.warn("[inkade] ================================================================")
    logger.warn("[inkade] WARNING: signing a RELEASE build with the DEBUG keystore.")
    logger.warn("[inkade] ${DEBUG_RELEASE_SIGNING_OPT_IN}=true is a local-QA escape hatch.")
    logger.warn("[inkade] NEVER publish this artifact to a store.")
    logger.warn("[inkade] ================================================================")
    signingConfig signingConfigs.debug
} else if (inkadeDebugOnlyBuild) {
    // Debug-only tasks (e.g. assembleDebug) never package a release artifact; leave release unsigned.
} else {
    throw new GradleException(
        "[inkade] Refusing to sign a release build. Configure INKADE_ANDROID_UPLOAD_STORE_FILE, " +
            "INKADE_ANDROID_UPLOAD_STORE_PASSWORD, INKADE_ANDROID_UPLOAD_KEY_ALIAS and " +
            "INKADE_ANDROID_UPLOAD_KEY_PASSWORD (gradle.properties or environment). Set " +
            "${DEBUG_RELEASE_SIGNING_OPT_IN}=true only for local QA builds."
    )
}`;

/** Re-indents a zero-based Gradle snippet under `indent`, preserving its relative structure. */
function indentBlock(text, indent) {
  return text
    .split("\n")
    .map((line) => (line.length === 0 ? line : `${indent}${line}`))
    .join("\n");
}

/**
 * Finds the brace-balanced body of the block whose opening brace is at `openBraceIndex`.
 * Returns `null` when the block is unterminated.
 */
function findBlockEnd(contents, openBraceIndex) {
  let depth = 0;
  for (let index = openBraceIndex; index < contents.length; index += 1) {
    const char = contents[index];
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return null;
}

/** Finds the first `name {` block at or after `fromIndex`; returns brace indices or `null`. */
function findBlock(contents, name, fromIndex = 0) {
  const pattern = new RegExp(`(^|[^A-Za-z0-9_.])${name}\\s*\\{`);
  const match = pattern.exec(contents.slice(fromIndex));
  if (!match) return null;
  const openBraceIndex = fromIndex + match.index + match[0].length - 1;
  const closeBraceIndex = findBlockEnd(contents, openBraceIndex);
  if (closeBraceIndex === null) return null;
  return { openBraceIndex, closeBraceIndex };
}

function indentOf(contents, index) {
  const lineStart = contents.lastIndexOf("\n", index) + 1;
  const indent = /^[ \t]*/.exec(contents.slice(lineStart, index));
  return indent ? indent[0] : "";
}

/**
 * Rewrites an Expo/React Native `android/app/build.gradle` so release builds are fail-closed:
 * the debug keystore is never used unless a real upload keystore is missing *and* the explicit
 * `${DEBUG_RELEASE_SIGNING_OPT_IN}=true` local-QA opt-in is set.
 *
 * Idempotent (guarded by `${RELEASE_SIGNING_MARKER}`) and throws when the expected
 * `buildTypes { release { ... } }` block cannot be found, so a silent debug-signed release build
 * can never slip through prebuild.
 */
function applyReleaseSigningGradle(contents) {
  if (contents.includes(RELEASE_SIGNING_MARKER)) {
    return contents;
  }

  const buildTypes = findBlock(contents, "buildTypes");
  if (!buildTypes) {
    throw new Error(
      "[with-android-release-signing] Could not find a `buildTypes { ... }` block in android/app/build.gradle; refusing to leave release signing unpinned.",
    );
  }
  const release = findBlock(contents, "release", buildTypes.openBraceIndex);
  if (!release || release.openBraceIndex > buildTypes.closeBraceIndex) {
    throw new Error(
      "[with-android-release-signing] Could not find a `release { ... }` block inside `buildTypes` in android/app/build.gradle.",
    );
  }

  const DEBUG_SIGNING_LINE = /^[ \t]*signingConfig\s+signingConfigs\.debug[ \t]*$/;
  const releaseLines = contents
    .slice(release.openBraceIndex + 1, release.closeBraceIndex)
    .split("\n");
  const debugSigningLineIndex = releaseLines.findIndex((line) => DEBUG_SIGNING_LINE.test(line));
  if (debugSigningLineIndex === -1) {
    throw new Error(
      "[with-android-release-signing] Could not find the default `signingConfig signingConfigs.debug` line inside `buildTypes.release`; the upstream template changed, update this plugin instead of shipping a release build.",
    );
  }

  const releaseIndent = /^[ \t]*/.exec(releaseLines[debugSigningLineIndex])[0];
  const selection = indentBlock(RELEASE_SIGNING_SELECTION, releaseIndent);
  const patchedReleaseLines = releaseLines.map((line, index) => {
    if (index === debugSigningLineIndex) return selection;
    if (DEBUG_SIGNING_LINE.test(line)) {
      return `${/^[ \t]*/.exec(line)[0]}// @inkade-release-signing: duplicate debug signing removed`;
    }
    return line;
  });

  let next =
    contents.slice(0, release.openBraceIndex + 1) +
    patchedReleaseLines.join("\n") +
    contents.slice(release.closeBraceIndex);

  const signingConfigs = findBlock(next, "signingConfigs");
  if (signingConfigs) {
    const configIndent = `${indentOf(next, signingConfigs.openBraceIndex)}    `;
    const closeLineStart = next.lastIndexOf("\n", signingConfigs.closeBraceIndex) + 1;
    next =
      next.slice(0, closeLineStart) +
      `${indentBlock(UPLOAD_SIGNING_CONFIG_BLOCK, configIndent)}\n` +
      next.slice(closeLineStart);
  } else {
    const androidForConfigs = findBlock(next, "android");
    if (!androidForConfigs) {
      throw new Error(
        "[with-android-release-signing] Could not find an `android { ... }` block in android/app/build.gradle.",
      );
    }
    const androidIndent = `${indentOf(next, androidForConfigs.openBraceIndex)}    `;
    const inlineConfig = `\n${androidIndent}signingConfigs {\n${indentBlock(UPLOAD_SIGNING_CONFIG_BLOCK, `${androidIndent}    `)}\n${androidIndent}}\n`;
    next =
      next.slice(0, androidForConfigs.openBraceIndex + 1) +
      inlineConfig +
      next.slice(androidForConfigs.openBraceIndex + 1);
  }

  const androidBlock = findBlock(next, "android");
  if (!androidBlock) {
    throw new Error(
      "[with-android-release-signing] Could not find an `android { ... }` block in android/app/build.gradle.",
    );
  }
  const lineStart = next.lastIndexOf("\n", androidBlock.openBraceIndex) + 1;
  return next.slice(0, lineStart) + SIGNING_VALUES_BLOCK + next.slice(lineStart);
}

/**
 * Installs fail-closed release signing in `android/app/build.gradle` during prebuild.
 */
function withAndroidReleaseSigning(config) {
  return withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language !== "groovy") {
      return mod;
    }
    mod.modResults.contents = applyReleaseSigningGradle(mod.modResults.contents);
    return mod;
  });
}

module.exports = withAndroidReleaseSigning;
module.exports.applyReleaseSigningGradle = applyReleaseSigningGradle;
module.exports.RELEASE_SIGNING_MARKER = RELEASE_SIGNING_MARKER;
module.exports.DEBUG_RELEASE_SIGNING_OPT_IN = DEBUG_RELEASE_SIGNING_OPT_IN;
