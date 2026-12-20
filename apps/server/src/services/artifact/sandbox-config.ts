import {
  SANDBOX_ISOLATION_MODES,
  tryParseOrigin,
  type ArtifactHtmlValidationResult,
  type ParsedValidateDocumentArtifactInput,
  type SandboxRuntimeConfigStatus,
} from "@inkade/core";
import {
  normalizeHostnameInput,
  sanitizeExtraFrameAncestors,
  validateArtifactHtml,
  validateDualOriginConfig,
} from "../../lib/sandbox-origin.ts";
import type { ResolveSandboxRuntimeConfigOptions, SandboxRuntimeConfig } from "./types.ts";

function parseAllowedHttpsNetworkOrigins(
  explicit?: readonly string[],
  envRaw?: string,
): readonly string[] {
  const candidates = explicit ?? (envRaw ? envRaw.split(",") : []);
  const out = new Set<string>();
  for (const item of candidates) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
        out.add(parsed.origin);
      }
    } catch (err) {
      console.warn("Ignored malformed sandbox network origin entry:", trimmed, err);
    }
  }
  return [...out];
}

export function resolveSandboxRuntimeConfig(
  options: ResolveSandboxRuntimeConfigOptions = {},
): SandboxRuntimeConfig {
  const explicitApp =
    options.appOrigin?.trim() ||
    process.env.INKADE_APP_ORIGIN?.trim() ||
    options.baseURL?.trim() ||
    process.env.INKADE_BASE_URL?.trim();
  const appOriginInput = explicitApp || "http://localhost:3456";
  const configuredSandboxOrigin =
    options.sandboxOrigin?.trim() || process.env.INKADE_SANDBOX_ORIGIN?.trim() || undefined;
  const sameSiteOptIn =
    options.sandboxSameSite ?? process.env.INKADE_SANDBOX_SAME_SITE === "true";

  const validated = validateDualOriginConfig({
    appOrigin: appOriginInput,
    sandboxOrigin: configuredSandboxOrigin,
    sameSiteOptIn,
  });

  const allowedNetworkOrigins = parseAllowedHttpsNetworkOrigins(
    options.sandboxAllowedNetworkOrigins,
    process.env.INKADE_SANDBOX_ALLOWED_NETWORK_ORIGINS,
  );
  const extraFrameAncestors = sanitizeExtraFrameAncestors(
    options.frameAncestors ?? process.env.INKADE_FRAME_ANCESTORS,
  );
  const appHostname = normalizeHostnameInput(new URL(validated.appOrigin).hostname);

  return {
    mode: validated.mode,
    appOrigin: validated.appOrigin,
    appHostname,
    sandboxOriginPattern: validated.sandboxOriginPattern,
    configuredSandboxOrigin,
    hasExplicitAppOrigin: Boolean(explicitApp),
    sameSite: validated.mode === SANDBOX_ISOLATION_MODES.byKey.SameSite,
    allowedNetworkOrigins,
    extraFrameAncestors,
    hostCookiePrefixEnabled:
      validated.mode === SANDBOX_ISOLATION_MODES.byKey.SameSite && validated.appOrigin.startsWith("https://"),
    validated,
  };
}

export function toSandboxRuntimeConfigStatus(
  cfg: SandboxRuntimeConfig,
): SandboxRuntimeConfigStatus {
  return {
    mode: cfg.mode,
    appOrigin: cfg.appOrigin,
    sandboxOriginPattern: cfg.sandboxOriginPattern,
    sameSite: cfg.sameSite,
    allowedNetworkOrigins: cfg.allowedNetworkOrigins,
    hostCookiePrefixEnabled: cfg.hostCookiePrefixEnabled,
  };
}

export function validateArtifactWithRuntimeConfig(
  runtimeConfig: SandboxRuntimeConfig,
  input: ParsedValidateDocumentArtifactInput,
): ArtifactHtmlValidationResult {
  const base = validateArtifactHtml(input.htmlSource, input.capabilities);
  const warnings = [...base.warnings];
  if (Array.isArray(input.capabilities.network) && input.capabilities.network.length > 0) {
    const allowedSet = new Set(runtimeConfig.allowedNetworkOrigins);
    for (const raw of input.capabilities.network) {
      const parsed = tryParseOrigin(raw);
      if (parsed && !allowedSet.has(parsed.origin)) {
        warnings.push(
          `Origin "${parsed.origin}" is not in INKADE_SANDBOX_ALLOWED_NETWORK_ORIGINS and will be blocked by CSP connect-src at runtime.`,
        );
      }
    }
  }
  return {
    ...base,
    warnings,
  };
}
