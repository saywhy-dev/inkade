import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/**
 * Post-prebuild audit of the *generated* Android project (`apps/mobile/android`), which is
 * git-ignored and produced by `expo prebuild`. The config plugins under `apps/mobile/plugins` are
 * the source of truth, so this gate proves the generated artifacts actually received the
 * fail-closed release signing and HTTPS-only network security config.
 */
export interface AndroidReleaseSecurityAudit {
  readonly androidRoot: string;
  readonly skipped: boolean;
  readonly errors: readonly string[];
}

const DEBUG_SIGNING_LINE_RE = /^[ \t]*signingConfig\s+signingConfigs\.debug[ \t]*$/m;
const DEBUG_OPT_IN_BRANCH = "} else if (inkadeAllowDebugReleaseSigning) {";

function readIfExists(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function extractBlock(contents: string, header: string): string | null {
  const headerIndex = contents.indexOf(header);
  if (headerIndex === -1) return null;
  let depth = 0;
  for (let index = headerIndex; index < contents.length; index += 1) {
    const char = contents[index];
    if (char === "{") depth += 1;
    if (char === "}") {
      depth -= 1;
      if (depth === 0) return contents.slice(headerIndex, index + 1);
    }
  }
  return null;
}

function readXmlAttr(attrs: string, attrName: string): string | null {
  const escaped = attrName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*=\\s*"([^"]*)"`).exec(attrs);
  return match?.[1] ?? null;
}

const WIDGET_PROVIDER_RECEIVER_NAME = ".InkadeTodayWidgetProvider";
const APPWIDGET_UPDATE_ACTION = "android.appwidget.action.APPWIDGET_UPDATE";

function isMainLauncherActivity(componentName: string | null): boolean {
  if (!componentName) return false;
  return componentName === ".MainActivity" || componentName.endsWith(".MainActivity");
}

function isAllowedWidgetProviderReceiver(
  tag: string,
  componentName: string | null,
  body: string,
): boolean {
  if (tag !== "receiver" || componentName !== WIDGET_PROVIDER_RECEIVER_NAME) {
    return false;
  }
  const filters = [...body.matchAll(/<intent-filter\b[^>]*>([\s\S]*?)<\/intent-filter>/g)];
  if (filters.length === 0) {
    return false;
  }
  let actionCount = 0;
  for (const filterMatch of filters) {
    const filterBody = filterMatch[1];
    if (!filterBody) {
      return false;
    }
    const actions = [...filterBody.matchAll(/<action\b([^>]*?)(?:\/>|>[\s\S]*?<\/action>)/g)];
    if (actions.length === 0) {
      return false;
    }
    for (const actionMatch of actions) {
      const actionAttrs = actionMatch[1];
      if (!actionAttrs) {
        return false;
      }
      const actionName = readXmlAttr(actionAttrs, "android:name");
      if (actionName !== APPWIDGET_UPDATE_ACTION) {
        return false;
      }
      actionCount += 1;
    }
    const stripped = filterBody.replace(/<action\b[^>]*?(?:\/>|>[\s\S]*?<\/action>)/g, "").trim();
    if (stripped.length > 0) {
      return false;
    }
  }
  return actionCount > 0;
}

function auditAndroidManifestSecurity(manifest: string, errors: string[]): void {
  if (/android:usesCleartextTraffic\s*=\s*"true"/.test(manifest)) {
    errors.push(
      'AndroidManifest.xml still declares android:usesCleartextTraffic="true", which permits plaintext traffic to every host.',
    );
  }
  if (!manifest.includes('android:networkSecurityConfig="@xml/network_security_config"')) {
    errors.push(
      'AndroidManifest.xml does not reference android:networkSecurityConfig="@xml/network_security_config".',
    );
  }

  const appOpenTagMatch = /<application\b([^>]*)>/s.exec(manifest);
  const appAttrs = appOpenTagMatch?.[1] ?? "";
  const allowBackup = readXmlAttr(appAttrs, "android:allowBackup");
  if (allowBackup !== "false") {
    errors.push(
      'AndroidManifest.xml <application> must declare android:allowBackup="false" so local SQLite data cannot be extracted via ADB/cloud backup.',
    );
  }

  const componentPattern =
    /<(activity|activity-alias|service|receiver|provider)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/g;
  for (const match of manifest.matchAll(componentPattern)) {
    const tag = match[1];
    if (!tag) continue;
    const attrs = match[2] ?? "";
    const body = match[3] ?? "";
    const name = readXmlAttr(attrs, "android:name");
    const exported = readXmlAttr(attrs, "android:exported");
    const hasIntentFilter = /<intent-filter\b/.test(body);

    if (hasIntentFilter && exported === null) {
      errors.push(
        `AndroidManifest.xml <${tag}${name ? ` android:name="${name}"` : ""}> declares <intent-filter> without explicit android:exported.`,
      );
    }

    if (exported === "true") {
      const isAllowedExport =
        ((tag === "activity" || tag === "activity-alias") && isMainLauncherActivity(name)) ||
        isAllowedWidgetProviderReceiver(tag, name, body);
      if (!isAllowedExport) {
        errors.push(
          `AndroidManifest.xml exports non-launcher <${tag}${name ? ` android:name="${name}"` : ""}> with android:exported="true".`,
        );
      }
    }
  }
}

/** Audits the generated Android project for release-signing and cleartext-traffic safety. */
export function auditAndroidReleaseSecurity(androidRoot: string): AndroidReleaseSecurityAudit {
  const resolvedRoot = resolve(androidRoot);
  if (!existsSync(resolvedRoot)) {
    return { androidRoot: resolvedRoot, skipped: true, errors: [] };
  }

  const errors: string[] = [];

  const buildGradlePath = join(resolvedRoot, "app", "build.gradle");
  const buildGradle = readIfExists(buildGradlePath);
  if (!buildGradle) {
    errors.push(`Missing generated "${buildGradlePath}".`);
  } else {
    if (!buildGradle.includes("// @inkade-release-signing")) {
      errors.push(
        'android/app/build.gradle is missing the "@inkade-release-signing" fail-closed signing block; run `expo prebuild` with the with-android-release-signing plugin.',
      );
    }
    const releaseBlock = extractBlock(buildGradle, "release {");
    if (!releaseBlock) {
      errors.push("android/app/build.gradle has no `release { ... }` build type block.");
    } else {
      const optInIndex = releaseBlock.indexOf(DEBUG_OPT_IN_BRANCH);
      const debugSigningIndexes = releaseBlock
        .split("\n")
        .map((line, index) => ({ line, index }))
        .filter((entry) => DEBUG_SIGNING_LINE_RE.test(entry.line))
        .map((entry) => entry.line.trim());
      if (debugSigningIndexes.length > 1) {
        errors.push(
          `android/app/build.gradle release build type contains ${debugSigningIndexes.length} debug signing entries; only the explicit QA opt-in branch may reference signingConfigs.debug.`,
        );
      }
      if (optInIndex === -1) {
        errors.push(
          "android/app/build.gradle release build type does not gate the debug keystore behind INKADE_ALLOW_DEBUG_RELEASE_SIGNING.",
        );
      }
      const beforeOptIn = optInIndex === -1 ? releaseBlock : releaseBlock.slice(0, optInIndex);
      if (DEBUG_SIGNING_LINE_RE.test(beforeOptIn)) {
        errors.push(
          "android/app/build.gradle still signs release builds with signingConfigs.debug before the QA opt-in branch (fail-closed violation).",
        );
      }
      if (!releaseBlock.includes("GradleException")) {
        errors.push(
          "android/app/build.gradle release build type does not fail the build when no upload keystore is configured.",
        );
      }
    }
  }

  const manifestPath = join(resolvedRoot, "app", "src", "main", "AndroidManifest.xml");
  const manifest = readIfExists(manifestPath);
  if (!manifest) {
    errors.push(`Missing generated "${manifestPath}".`);
  } else {
    auditAndroidManifestSecurity(manifest, errors);
  }

  const networkSecurityConfigPath = join(
    resolvedRoot,
    "app",
    "src",
    "main",
    "res",
    "xml",
    "network_security_config.xml",
  );
  const networkSecurityConfig = readIfExists(networkSecurityConfigPath);
  if (!networkSecurityConfig) {
    errors.push(`Missing generated "${networkSecurityConfigPath}".`);
  } else {
    if (!/<base-config[^>]*cleartextTrafficPermitted="false"/.test(networkSecurityConfig)) {
      errors.push(
        "network_security_config.xml does not deny cleartext traffic in its <base-config> (public traffic must be HTTPS-only).",
      );
    }
    const domainConfigIndex = networkSecurityConfig.indexOf("<domain-config");
    const baseConfigChunk =
      domainConfigIndex === -1
        ? networkSecurityConfig
        : networkSecurityConfig.slice(0, domainConfigIndex);
    if (/cleartextTrafficPermitted="true"/.test(baseConfigChunk)) {
      errors.push(
        "network_security_config.xml enables cleartext traffic outside a scoped <domain-config>.",
      );
    }
  }

  return { androidRoot: resolvedRoot, skipped: false, errors };
}

if (import.meta.main) {
  const mobileRoot = resolve(dirname(import.meta.path), "..");
  const audit = auditAndroidReleaseSecurity(join(mobileRoot, "android"));
  if (audit.skipped) {
    console.log(
      `[verify:android-security] SKIP: no generated Android project at "${audit.androidRoot}" (run \`expo prebuild\` to materialize it).`,
    );
    process.exit(0);
  }
  if (audit.errors.length > 0) {
    for (const error of audit.errors) {
      console.error(`[FAIL] ${error}`);
    }
    process.exit(1);
  }
  console.log(
    `[PASS] Generated Android project enforces fail-closed release signing and HTTPS-only network security config (${audit.androidRoot}).`,
  );
}
