import { execFileSync } from "node:child_process";
import { tryParseOrigin } from "@inkade/core";
import type {
  DoctorCheckResult,
  DoctorCheckStatus,
  DoctorContext,
  SandboxPosture,
} from "./types.ts";

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return (
    clean === "localhost" ||
    clean === "127.0.0.1" ||
    clean === "::1" ||
    clean.endsWith(".localhost")
  );
}

export interface LoopbackProxyCheckResult {
  readonly proxyEnabled: boolean;
  readonly missingLocalhostWildcardBypass: boolean;
  readonly proxySummary: string | null;
  readonly bypassEntries: readonly string[];
}

function hasLocalhostWildcardBypass(entries: readonly string[]): boolean {
  return entries.some((entry) => {
    const clean = entry.trim().toLowerCase();
    return (
      clean === "*.localhost" ||
      clean === ".localhost" ||
      clean === "*.sandbox.localhost" ||
      clean === "*"
    );
  });
}

function readDarwinBypassEntries(scutilText: string): readonly string[] {
  const exceptionsMatch = /ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/.exec(scutilText);
  const entries: string[] = [];
  if (exceptionsMatch?.[1]) {
    for (const line of exceptionsMatch[1].split("\n")) {
      const item = /^\s*\d+\s*:\s*(.+?)\s*$/.exec(line);
      if (item?.[1]) entries.push(item[1].trim());
    }
  }
  return entries;
}

function inspectDarwinProxy(scutilText: string): LoopbackProxyCheckResult | null {
  const httpEnabled = /\bHTTPEnable\s*:\s*1\b/.test(scutilText);
  const httpsEnabled = /\bHTTPSEnable\s*:\s*1\b/.test(scutilText);
  const socksEnabled = /\bSOCKSEnable\s*:\s*1\b/.test(scutilText);
  if (!httpEnabled && !httpsEnabled && !socksEnabled) return null;

  const hostMatch = /\b(?:HTTPProxy|HTTPSProxy|SOCKSProxy)\s*:\s*([^\s\n]+)/.exec(scutilText);
  const portMatch = /\b(?:HTTPPort|HTTPSPort|SOCKSPort)\s*:\s*(\d+)/.exec(scutilText);
  const darwinBypass = readDarwinBypassEntries(scutilText);
  return {
    proxyEnabled: true,
    missingLocalhostWildcardBypass: !hasLocalhostWildcardBypass(darwinBypass),
    proxySummary: hostMatch?.[1]
      ? `darwin:${hostMatch[1]}${portMatch?.[1] ? `:${portMatch[1]}` : ""}`
      : "darwin:system-proxy",
    bypassEntries: darwinBypass,
  };
}

/**
 * Inspects shell proxy environment variables and macOS `scutil --proxy` settings
 * to detect proxies that may intercept `*.sandbox.localhost` sandbox iframes.
 */
export function inspectLoopbackProxyBypass(options?: {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: string | undefined;
  readonly darwinScutilOutput?: string | undefined;
}): LoopbackProxyCheckResult {
  const env = options?.env ?? process.env;
  const platform = options?.platform ?? process.platform;
  const envProxy =
    env.HTTPS_PROXY?.trim() ||
    env.https_proxy?.trim() ||
    env.HTTP_PROXY?.trim() ||
    env.http_proxy?.trim() ||
    env.ALL_PROXY?.trim() ||
    env.all_proxy?.trim() ||
    null;
  const envBypassEntries = (env.NO_PROXY ?? env.no_proxy ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (envProxy) {
    return {
      proxyEnabled: true,
      missingLocalhostWildcardBypass: !hasLocalhostWildcardBypass(envBypassEntries),
      proxySummary: `env:${envProxy}`,
      bypassEntries: envBypassEntries,
    };
  }

  let scutilText = options?.darwinScutilOutput;
  if (scutilText === undefined && platform === "darwin") {
    try {
      scutilText = execFileSync("scutil", ["--proxy"], {
        encoding: "utf8",
        timeout: 1500,
      });
    } catch {
      scutilText = "";
    }
  }

  if (scutilText && scutilText.trim().length > 0) {
    const darwinResult = inspectDarwinProxy(scutilText);
    if (darwinResult) return darwinResult;
  }

  return {
    proxyEnabled: false,
    missingLocalhostWildcardBypass: false,
    proxySummary: null,
    bypassEntries: envBypassEntries,
  };
}

export function evaluateSandboxPosture(options: {
  readonly baseUrl: string;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly proxyCheck?: LoopbackProxyCheckResult | undefined;
}): {
  readonly posture: SandboxPosture;
  readonly status: DoctorCheckStatus;
  readonly summary: string;
  readonly details: Readonly<Record<string, unknown>>;
} {
  const env = options.env ?? process.env;
  const appOriginInfo = tryParseOrigin(env.INKADE_APP_ORIGIN) ?? tryParseOrigin(options.baseUrl);
  const sandboxOriginInfo = tryParseOrigin(env.INKADE_SANDBOX_ORIGIN);
  const sameSiteEnabled = env.INKADE_SANDBOX_SAME_SITE === "true";

  if (
    appOriginInfo &&
    sandboxOriginInfo &&
    sandboxOriginInfo.origin !== appOriginInfo.origin &&
    !sameSiteEnabled
  ) {
    return {
      posture: "dual_origin",
      status: "pass",
      summary: `Dual-origin sandbox active (${appOriginInfo.origin} vs ${sandboxOriginInfo.origin})`,
      details: {
        posture: "dual_origin",
        appOrigin: appOriginInfo.origin,
        sandboxOrigin: sandboxOriginInfo.origin,
        sameSiteFallback: false,
      },
    };
  }

  if (appOriginInfo && isLoopbackHost(appOriginInfo.hostname) && !sameSiteEnabled) {
    const proxyIssue = options.proxyCheck?.missingLocalhostWildcardBypass === true;
    return {
      posture: "localhost_isolated",
      status: proxyIssue ? "warn" : "pass",
      summary: proxyIssue
        ? `Loopback host (${appOriginInfo.hostname}) supports *.sandbox.localhost, but active proxy (${options.proxyCheck?.proxySummary ?? "system"}) omits *.localhost from bypass list`
        : `Loopback host (${appOriginInfo.hostname}) supports isolated localhost subdomain origins`,
      details: {
        posture: "localhost_isolated",
        appOrigin: appOriginInfo.origin,
        sandboxOrigin: sandboxOriginInfo?.origin ?? null,
        sameSiteFallback: false,
        proxyBypassWarning: proxyIssue,
        proxySummary: options.proxyCheck?.proxySummary ?? null,
        proxyBypassEntries: options.proxyCheck?.bypassEntries ?? [],
      },
    };
  }

  return {
    posture: "unknown",
    status: "warn",
    summary: sameSiteEnabled
      ? "Same-site sandbox fallback enabled; configure distinct INKADE_SANDBOX_ORIGIN for full origin isolation"
      : "Non-loopback origin without INKADE_SANDBOX_ORIGIN; sandbox isolation posture is unknown",
    details: {
      posture: "unknown",
      appOrigin: appOriginInfo?.origin ?? options.baseUrl,
      sandboxOrigin: sandboxOriginInfo?.origin ?? null,
      sameSiteFallback: sameSiteEnabled,
    },
  };
}

export function buildSandboxPostureCheck(ctx: DoctorContext): {
  readonly check: DoctorCheckResult;
  readonly posture: SandboxPosture;
} {
  const proxyCheck = inspectLoopbackProxyBypass({
    env: ctx.env,
    platform: ctx.platform,
    darwinScutilOutput: ctx.darwinScutilOutput,
  });
  const postureEval = evaluateSandboxPosture({
    baseUrl: ctx.baseUrl,
    env: ctx.env,
    proxyCheck,
  });
  return {
    check: {
      id: "sandbox_posture",
      status: postureEval.status,
      summary: postureEval.summary,
      details: postureEval.details,
    },
    posture: postureEval.posture,
  };
}
