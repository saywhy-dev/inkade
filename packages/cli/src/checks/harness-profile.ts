import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  harnessWakeProfileSchema,
  SHIPPED_HARNESS_WAKE_PROFILES,
  type HarnessWakeProfile,
} from "@inkade/core";
import type { DoctorCheckResult, DoctorContext } from "./types.ts";

export interface HarnessProfileOutcome {
  readonly check: DoctorCheckResult;
  readonly targetProfiles: readonly HarnessWakeProfile[];
}

export function scanUserHarnessProfilesReadOnly(configDir: string): {
  readonly userProfiles: readonly HarnessWakeProfile[];
  readonly invalidFiles: readonly { readonly file: string; readonly error: string }[];
  readonly configDirExists: boolean;
} {
  if (!existsSync(configDir)) {
    return { userProfiles: [], invalidFiles: [], configDirExists: false };
  }

  const userProfiles: HarnessWakeProfile[] = [];
  const invalidFiles: { file: string; error: string }[] = [];
  const entries = readdirSync(configDir)
    .filter((name) => name.endsWith(".json"))
    .sort();

  for (const entry of entries) {
    const fullPath = join(configDir, entry);
    try {
      if (process.platform !== "win32") {
        const st = statSync(fullPath);
        if ((st.mode & 0o077) !== 0) {
          invalidFiles.push({
            file: fullPath,
            error: "Insecure permissions (expected 0600)",
          });
          continue;
        }
      }
      const raw = JSON.parse(readFileSync(fullPath, "utf8")) as Record<string, unknown>;
      if (
        raw.source === "shipped" ||
        "remote" in raw ||
        "remoteUrl" in raw ||
        "serverOverride" in raw ||
        "skillsDir" in raw ||
        "mcp" in raw
      ) {
        invalidFiles.push({
          file: fullPath,
          error: "Disallowed override keys detected",
        });
        continue;
      }
      const parsed = harnessWakeProfileSchema.parse({
        ...raw,
        source: "user",
      });
      userProfiles.push(parsed);
    } catch (err) {
      invalidFiles.push({
        file: fullPath,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return { userProfiles, invalidFiles, configDirExists: true };
}

function summarizeProfiles(profiles: readonly HarnessWakeProfile[]): readonly unknown[] {
  return profiles.map((p) => ({
    name: p.name,
    title: p.title,
    level: p.level,
    hookDialect: p.hookDialect ?? null,
    wakesIdle: p.wakesIdle,
    hasNudge: Boolean(p.nudge),
    source: p.source,
  }));
}

/** Strictly read-only scan of shipped + `~/.config/inkade/harnesses` profiles. */
export function buildHarnessProfileCheck(ctx: DoctorContext): HarnessProfileOutcome {
  const scanned = scanUserHarnessProfilesReadOnly(ctx.configDir);
  const profilesByName = new Map<string, HarnessWakeProfile>();
  for (const shipped of SHIPPED_HARNESS_WAKE_PROFILES) {
    profilesByName.set(shipped.name, shipped);
  }
  for (const userProfile of scanned.userProfiles) {
    profilesByName.set(userProfile.name, userProfile);
  }

  const allProfiles = [...profilesByName.values()];
  const matchedProfile = ctx.targetHarness ? profilesByName.get(ctx.targetHarness) : undefined;
  const targetProfiles = ctx.targetHarness
    ? matchedProfile
      ? [matchedProfile]
      : []
    : allProfiles;

  let check: DoctorCheckResult;
  if (ctx.targetHarness && !matchedProfile) {
    check = {
      id: "harness_profile",
      status: "fail",
      summary: `Unknown harness profile "${ctx.targetHarness}"`,
      details: {
        configDir: ctx.configDir,
        configDirExists: scanned.configDirExists,
        requestedHarness: ctx.targetHarness,
        knownHarnesses: allProfiles.map((p) => p.name),
        invalidProfileFiles: scanned.invalidFiles,
      },
    };
  } else if (scanned.invalidFiles.length > 0) {
    check = {
      id: "harness_profile",
      status: "fail",
      summary: `Found ${scanned.invalidFiles.length} invalid or insecure local harness profile file(s)`,
      details: {
        configDir: ctx.configDir,
        configDirExists: scanned.configDirExists,
        profilesCount: targetProfiles.length,
        invalidProfileFiles: scanned.invalidFiles,
        profiles: summarizeProfiles(targetProfiles),
      },
    };
  } else {
    check = {
      id: "harness_profile",
      status: "pass",
      summary: ctx.targetHarness
        ? `Resolved harness profile "${matchedProfile!.name}" (${matchedProfile!.level}, ${matchedProfile!.source})`
        : `Loaded ${allProfiles.length} harness profile(s) (${scanned.userProfiles.length} custom)`,
      details: {
        configDir: ctx.configDir,
        configDirExists: scanned.configDirExists,
        profilesCount: targetProfiles.length,
        invalidProfileFiles: [],
        profiles: summarizeProfiles(targetProfiles),
      },
    };
  }

  return { check, targetProfiles };
}
