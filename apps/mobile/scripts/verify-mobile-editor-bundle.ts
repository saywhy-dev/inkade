import { dirname, join, resolve } from "node:path";
import {
  auditBundleDirectoryParity,
  auditMobileEditorBundle,
  MOBILE_EDITOR_ADVISORY_BYTES,
  MOBILE_EDITOR_MAX_BYTES,
  type BundleParityAudit,
  type MobileEditorBundleAudit,
} from "./mobile-editor-bundle-contract.ts";
import {
  verifyPackagedMobileEditorBundle,
  type PackagedBundleAudit,
} from "./mobile-editor-package.ts";
import {
  auditMobileEditorClosure,
  formatMobileEditorClosureAudit,
  type MobileEditorClosureAudit,
} from "../../../scripts/check-mobile-editor-closure.ts";

export {
  FORBIDDEN_MOBILE_EDITOR_TOKENS,
  MOBILE_EDITOR_ADVISORY_BYTES,
  MOBILE_EDITOR_FORBIDDEN_ARTIFACTS,
  MOBILE_EDITOR_MAX_BYTES,
  type BundleFileEntry,
  type MobileEditorBundleAudit,
} from "./mobile-editor-bundle-contract.ts";

/**
 * Which physical bundle is audited:
 * - `source`: the Vite build output `packages/editor-host/dist`
 * - `assets`: the payload actually packaged into the APK/IPA `apps/mobile/assets/web-dist`
 * - `both`: (default) both directories, so a stale/forbidden assets copy can never pass the gate
 */
export type MobileEditorAuditTarget = "both" | "source" | "assets";

export interface MobileEditorVerification {
  readonly target: MobileEditorAuditTarget;
  readonly audits: readonly MobileEditorBundleAudit[];
  readonly closureAudits: readonly MobileEditorClosureAudit[];
  readonly parity: BundleParityAudit | null;
  readonly packageAudit: PackagedBundleAudit | null;
  readonly warnings: readonly string[];
  readonly errors: readonly string[];
}

function resolveMobileRoot(): string {
  return resolve(dirname(import.meta.path), "..");
}

/** Resolves the absolute bundle directories audited for a given target selection. */
export function resolveMobileEditorBundleDirs(
  target: MobileEditorAuditTarget = "both",
  mobileRoot: string = resolveMobileRoot(),
): readonly { readonly label: string; readonly dir: string }[] {
  const repoRoot = resolve(mobileRoot, "../..");
  const sourceDir = join(repoRoot, "packages/editor-host/dist");
  const assetsDir = join(mobileRoot, "assets/web-dist");
  if (target === "source") return [{ label: "source", dir: sourceDir }];
  if (target === "assets") return [{ label: "assets", dir: assetsDir }];
  return [
    { label: "source", dir: sourceDir },
    { label: "assets", dir: assetsDir },
  ];
}

/**
 * Audits the lean mobile-editor bundle for both the Vite build output and the payload that is
 * actually packaged into the native app, enforcing the zero service worker / zero PWA manifest /
 * zero forbidden chunk / `<= 7 MiB` contract on each.
 */
export function verifyMobileEditorBundle(
  options: {
    readonly target?: MobileEditorAuditTarget | undefined;
    readonly mobileRoot?: string | undefined;
    readonly dirs?: readonly { readonly label: string; readonly dir: string }[] | undefined;
    readonly packagePath?: string | undefined;
    readonly baselineDir?: string | undefined;
  } = {},
): MobileEditorVerification {
  const target = options.target ?? "both";
  const dirs =
    options.dirs ??
    resolveMobileEditorBundleDirs(target, options.mobileRoot ?? resolveMobileRoot());
  const audits = dirs.map((entry) => auditMobileEditorBundle(entry.dir));
  const closureAudits = dirs.map((entry) => auditMobileEditorClosure(entry.dir));
  const parity =
    dirs.length >= 2 && dirs[0] && dirs[1]
      ? auditBundleDirectoryParity(dirs[0].dir, dirs[1].dir)
      : null;
  const warnings = audits.flatMap((audit, index) => {
    const label = dirs[index]?.label ?? "bundle";
    return audit.warnings.map((warning) => `[${label}] ${warning}`);
  });
  const errors = audits.flatMap((audit, index) => {
    const label = dirs[index]?.label ?? "bundle";
    return audit.errors.map((error) => `[${label}] ${error}`);
  });
  for (let index = 0; index < closureAudits.length; index += 1) {
    const label = dirs[index]?.label ?? "bundle";
    const closureAudit = closureAudits[index];
    if (!closureAudit) continue;
    errors.push(...closureAudit.errors.map((error) => `[${label}] [closure] ${error}`));
  }
  if (parity) {
    errors.push(...parity.errors.map((error) => `[parity] ${error}`));
  }

  let packageAudit: PackagedBundleAudit | null = null;
  if (options.packagePath) {
    const baselineDir = options.baselineDir ?? dirs[0]?.dir;
    if (!baselineDir) {
      errors.push("[package] No baseline bundle directory is available for package verification.");
    } else {
      packageAudit = verifyPackagedMobileEditorBundle({
        packagePath: options.packagePath,
        baselineDir,
      });
      errors.push(...packageAudit.errors.map((error) => `[package] ${error}`));
    }
  }
  return { target, audits, closureAudits, parity, packageAudit, warnings, errors };
}

function formatKiB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function parseCliTarget(argv: readonly string[]): {
  readonly target: MobileEditorAuditTarget;
  readonly explicitDirs: readonly string[];
  readonly packagePath: string | null;
  readonly baselineDir: string | null;
} {
  let target: MobileEditorAuditTarget = "both";
  const explicitDirs: string[] = [];
  let packagePath: string | null = null;
  let baselineDir: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--target") {
      const value = argv[index + 1];
      if (value === "both" || value === "source" || value === "assets") {
        target = value;
        index += 1;
      }
      continue;
    }
    if (arg.startsWith("--target=")) {
      const value = arg.slice("--target=".length);
      if (value === "both" || value === "source" || value === "assets") {
        target = value;
      }
      continue;
    }
    if (arg === "--apk" || arg === "--package") {
      const value = argv[index + 1];
      if (value) {
        packagePath = value;
        index += 1;
      }
      continue;
    }
    if (arg.startsWith("--apk=") || arg.startsWith("--package=")) {
      packagePath = arg.slice(arg.indexOf("=") + 1);
      continue;
    }
    if (arg === "--baseline") {
      const value = argv[index + 1];
      if (value) {
        baselineDir = value;
        index += 1;
      }
      continue;
    }
    if (arg.startsWith("--baseline=")) {
      baselineDir = arg.slice("--baseline=".length);
      continue;
    }
    if (!arg.startsWith("-")) {
      explicitDirs.push(arg);
    }
  }
  return { target, explicitDirs, packagePath, baselineDir };
}

if (import.meta.main) {
  const { target, explicitDirs, packagePath, baselineDir } = parseCliTarget(process.argv.slice(2));
  const packageOptions = {
    ...(packagePath ? { packagePath: resolve(packagePath) } : {}),
    ...(baselineDir ? { baselineDir: resolve(baselineDir) } : {}),
  };
  const verification =
    explicitDirs.length > 0
      ? verifyMobileEditorBundle({
          target,
          dirs: explicitDirs.map((dir, index) => ({
            label: explicitDirs.length === 1 ? "bundle" : `bundle#${index + 1}`,
            dir: resolve(dir),
          })),
          ...packageOptions,
        })
      : verifyMobileEditorBundle({ target, ...packageOptions });

  const advisoryMiB = (MOBILE_EDITOR_ADVISORY_BYTES / (1024 * 1024)).toFixed(2);
  const budgetMiB = (MOBILE_EDITOR_MAX_BYTES / (1024 * 1024)).toFixed(2);
  console.log(`[verify:mobile-editor] target=${verification.target}`);
  for (const audit of verification.audits) {
    const totalMiB = (audit.totalBytes / (1024 * 1024)).toFixed(2);
    console.log(
      `[verify:mobile-editor] ${audit.fileCount} files, ${totalMiB} MiB (advisory ${advisoryMiB} MiB, ceiling ${budgetMiB} MiB, ${audit.totalBytes} bytes) in ${audit.distDir}`,
    );
    for (const entry of audit.largestFiles) {
      console.log(`  - ${entry.path}: ${formatKiB(entry.bytes)}`);
    }
  }
  for (const closureAudit of verification.closureAudits) {
    for (const line of formatMobileEditorClosureAudit(closureAudit)) {
      console.log(line);
    }
  }
  if (verification.parity) {
    console.log(
      `[verify:mobile-editor] parity ${verification.parity.checkedFiles} files, expected=${verification.parity.expectedDigest}, actual=${verification.parity.actualDigest}`,
    );
  }
  if (verification.packageAudit) {
    console.log(
      `[verify:mobile-editor] package ${verification.packageAudit.packagePath} prefix=${verification.packageAudit.prefix ?? "<missing>"} files=${verification.packageAudit.checkedFiles}`,
    );
  }
  for (const warning of verification.warnings) {
    console.warn(`[WARN] ${warning}`);
  }
  if (verification.errors.length > 0) {
    for (const err of verification.errors) {
      console.error(`[FAIL] ${err}`);
    }
    process.exit(1);
  }
  console.log(
    "[PASS] Lean mobile-editor bundle satisfies size, full-PWA isolation, and forbidden-chunk budgets on every audited target.",
  );
}
