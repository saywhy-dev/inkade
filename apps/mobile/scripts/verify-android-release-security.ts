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

export interface AuditAndroidReleaseSecurityOptions {
  readonly requireGenerated?: boolean | undefined;
}

const DEBUG_SIGNING_LINE_RE = /^[ \t]*signingConfig\s+signingConfigs\.debug[ \t]*$/m;
const DEBUG_OPT_IN_BRANCH = "} else if (inkadeAllowDebugReleaseSigning) {";

/**
 * Determines whether a missing generated `android/` directory must fail closed.
 * Explicit `--allow-skip` opts out; `--require-generated` or `CI=1`/`CI=true` fails closed.
 */
export function shouldRequireGeneratedAndroid(
  argv: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  if (argv.includes("--allow-skip")) return false;
  if (argv.includes("--require-generated")) return true;
  return env.CI === "1" || env.CI === "true";
}

function readIfExists(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function stripXmlComments(xml: string): string {
  return xml.replace(/<!--[\s\S]*?-->/g, "");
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
  const match = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs);
  if (!match) return null;
  if (match[1] !== undefined) return match[1];
  if (match[2] !== undefined) return match[2];
  return null;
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

function auditAndroidManifestSecurity(rawManifest: string, errors: string[]): void {
  const manifest = stripXmlComments(rawManifest);
  const appOpenTagMatch = /<application\b([^>]*)>/s.exec(manifest);
  const appAttrs = appOpenTagMatch?.[1] ?? "";

  const usesCleartext = readXmlAttr(appAttrs, "android:usesCleartextTraffic");
  if (usesCleartext !== null) {
    const normalized = usesCleartext.trim().toLowerCase();
    if (normalized === "true") {
      errors.push(
        `AndroidManifest.xml still declares android:usesCleartextTraffic="${usesCleartext}", which permits plaintext traffic to every host.`,
      );
    } else if (normalized.startsWith("@bool/")) {
      errors.push(
        `AndroidManifest.xml declares indirect android:usesCleartextTraffic="${usesCleartext}", which cannot be statically proven false.`,
      );
    } else if (usesCleartext !== "false") {
      errors.push(
        `AndroidManifest.xml declares non-canonical android:usesCleartextTraffic="${usesCleartext}"; use exact lowercase "false".`,
      );
    }
  }

  const networkSecurityConfigAttr = readXmlAttr(appAttrs, "android:networkSecurityConfig");
  if (networkSecurityConfigAttr !== "@xml/network_security_config") {
    errors.push(
      'AndroidManifest.xml does not reference android:networkSecurityConfig="@xml/network_security_config".',
    );
  }

  const allowBackup = readXmlAttr(appAttrs, "android:allowBackup");
  if (allowBackup !== null && allowBackup.trim().toLowerCase().startsWith("@bool/")) {
    errors.push(
      `AndroidManifest.xml <application> uses indirect android:allowBackup="${allowBackup}", which cannot be statically proven false; declare android:allowBackup="false".`,
    );
  } else if (allowBackup !== "false") {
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
    const label = `<${tag}${name ? ` android:name="${name}"` : ""}>`;
    const hasIntentFilter = /<intent-filter\b/.test(body);

    if (exported !== null && exported.trim().toLowerCase().startsWith("@bool/")) {
      errors.push(
        `AndroidManifest.xml ${label} declares indirect android:exported="${exported}", which cannot be statically audited.`,
      );
      continue;
    }

    if (exported !== null && exported !== "true" && exported !== "false") {
      errors.push(
        `AndroidManifest.xml ${label} declares non-canonical android:exported="${exported}"; use exact lowercase "true" or "false".`,
      );
    }

    if (hasIntentFilter && exported === null) {
      errors.push(
        `AndroidManifest.xml ${label} declares <intent-filter> without explicit android:exported.`,
      );
    }

    if (exported !== null && exported.trim().toLowerCase() === "true") {
      const isAllowedExport =
        ((tag === "activity" || tag === "activity-alias") && isMainLauncherActivity(name)) ||
        isAllowedWidgetProviderReceiver(tag, name, body);
      if (!isAllowedExport) {
        errors.push(
          `AndroidManifest.xml exports non-launcher ${label} with android:exported="${exported}".`,
        );
      }
    }
  }
}

/** Audits the generated Android project for release-signing and cleartext-traffic safety. */
export function auditAndroidReleaseSecurity(
  androidRoot: string,
  options?: AuditAndroidReleaseSecurityOptions,
): AndroidReleaseSecurityAudit {
  const resolvedRoot = resolve(androidRoot);
  if (!existsSync(resolvedRoot)) {
    if (options?.requireGenerated) {
      return {
        androidRoot: resolvedRoot,
        skipped: false,
        errors: [
          `Missing generated Android project at "${resolvedRoot}" (--require-generated / CI fail-closed). Run \`expo prebuild --platform android\` or pass \`--allow-skip\` explicitly.`,
        ],
      };
    }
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
  const networkSecurityConfigRaw = readIfExists(networkSecurityConfigPath);
  if (!networkSecurityConfigRaw) {
    errors.push(`Missing generated "${networkSecurityConfigPath}".`);
  } else {
    const networkSecurityConfig = stripXmlComments(networkSecurityConfigRaw);
    const baseConfigMatch = /<base-config\b([^>]*)>/i.exec(networkSecurityConfig);
    const baseConfigAttrs = baseConfigMatch && baseConfigMatch[1] ? baseConfigMatch[1] : "";
    const baseCleartext = baseConfigMatch
      ? readXmlAttr(baseConfigAttrs, "cleartextTrafficPermitted")
      : null;
    if (baseCleartext !== "false") {
      errors.push(
        "network_security_config.xml does not deny cleartext traffic in its <base-config> (public traffic must be HTTPS-only).",
      );
    }
    const domainConfigIndex = networkSecurityConfig.indexOf("<domain-config");
    const baseConfigChunk =
      domainConfigIndex === -1
        ? networkSecurityConfig
        : networkSecurityConfig.slice(0, domainConfigIndex);
    if (/cleartextTrafficPermitted\s*=\s*(?:"(?:true|@bool\/[^"]*)"|'(?:true|@bool\/[^']*)')/i.test(baseConfigChunk)) {
      errors.push(
        "network_security_config.xml enables cleartext traffic outside a scoped <domain-config>.",
      );
    }
  }

  return { androidRoot: resolvedRoot, skipped: false, errors };
}

if (import.meta.main) {
  const mobileRoot = resolve(dirname(import.meta.path), "..");
  const requireGenerated = shouldRequireGeneratedAndroid();
  const audit = auditAndroidReleaseSecurity(join(mobileRoot, "android"), { requireGenerated });
  if (audit.skipped) {
    console.log(
      `[verify:android-security] SKIP: no generated Android project at "${audit.androidRoot}" (run \`expo prebuild --platform android\` or pass \`--require-generated\` in release checks).`,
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
