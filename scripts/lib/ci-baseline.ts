/**
 * Shared CI baseline resolution for all governance gates.
 *
 * Resolves PR merge-base, multi-commit push (`event.before`), new branch pushes
 * (all-zero `before` -> `origin/main` merge-base), release tags, and shallow clone
 * deepening without ever falling back to a self-referential `HEAD` comparison.
 */
import { spawnSync } from "node:child_process";
import { REPO_ROOT } from "./exec-parallel.ts";

const ZERO_GIT_SHA_RE = /^0+$/;

export interface CiRatchetGitRuntime {
  /** Resolves a git ref to a full commit SHA, or `null` when it is missing/unresolvable. */
  readonly resolveCommit: (ref: string) => string | null;
  /** Computes the merge-base commit SHA between two refs, or `null` when unavailable. */
  readonly mergeBase: (left: string, right: string) => string | null;
  /** Best-effort fetch; returns `true` when the fetch command succeeded. */
  readonly fetch: (refspec: string) => boolean;
  /** True when the repository is a shallow clone (missing deeper history). */
  readonly isShallow: () => boolean;
}

export interface CiRatchetBaseRequest {
  readonly eventName: string;
  readonly baseRef?: string | undefined;
  readonly beforeSha?: string | undefined;
  readonly refName?: string | undefined;
}

export type CiRatchetBaseResolution =
  | {
      readonly ok: true;
      readonly baseRef: string;
      readonly baseSha: string;
      readonly headSha: string;
      readonly strategy: "push-before" | "merge-base" | "explicit";
    }
  | { readonly ok: false; readonly error: string };

/**
 * Pure, runtime-injected CI baseline resolver. Exercises PR merge-base, multi-commit push
 * (`event.before`), new branch pushes (all-zero `before` -> `origin/main` merge-base) and shallow
 * clone deepening without ever falling back to a self-referential `HEAD` comparison.
 */
export function resolveCiRatchetBaseRef(
  request: CiRatchetBaseRequest,
  runtime: CiRatchetGitRuntime,
): CiRatchetBaseResolution {
  const headSha = runtime.resolveCommit("HEAD");
  if (!headSha) return { ok: false, error: "HEAD could not be resolved to a commit." };
  const finish = (
    baseSha: string,
    strategy: "push-before" | "merge-base" | "explicit",
    baseRef: string,
  ): CiRatchetBaseResolution => {
    if (baseSha === headSha) {
      return {
        ok: false,
        error: `Ratchet baseline ${baseRef} resolves to HEAD (${headSha}); refusing self-comparison.`,
      };
    }
    return { ok: true, baseRef, baseSha, headSha, strategy };
  };
  const resolveWithFetch = (candidates: readonly string[]): string | null => {
    for (const candidate of candidates) {
      const direct = runtime.resolveCommit(candidate);
      if (direct) return direct;
    }
    for (const candidate of candidates) {
      if (runtime.fetch(candidate)) {
        for (const item of candidates) {
          const fetched = runtime.resolveCommit(item);
          if (fetched) return fetched;
        }
      }
    }
    if (runtime.isShallow()) {
      runtime.fetch("--unshallow");
      for (const candidate of candidates) {
        const deepened = runtime.resolveCommit(candidate);
        if (deepened) return deepened;
      }
    }
    return null;
  };
  const resolveMergeBase = (refName: string): string | null => {
    let merge = runtime.mergeBase(refName, "HEAD");
    if (!merge && runtime.isShallow()) {
      runtime.fetch("--unshallow");
      merge = runtime.mergeBase(refName, "HEAD");
    }
    return merge;
  };
  const resolveParentBaseline = (): string | null => {
    const direct = runtime.resolveCommit("HEAD^") ?? runtime.resolveCommit("HEAD~1");
    if (direct) return direct;
    if (runtime.isShallow()) {
      runtime.fetch("--unshallow");
      return runtime.resolveCommit("HEAD^") ?? runtime.resolveCommit("HEAD~1");
    }
    return null;
  };

  if (request.eventName === "pull_request") {
    const baseBranch = request.baseRef?.trim();
    if (!baseBranch) {
      return { ok: false, error: "pull_request event is missing base_ref." };
    }
    const remoteRef = `origin/${baseBranch}`;
    const baseTip = resolveWithFetch([remoteRef]);
    if (!baseTip) {
      return {
        ok: false,
        error: `pull_request base ref "${remoteRef}" could not be resolved (missing baseline).`,
      };
    }
    const merge = resolveMergeBase(remoteRef);
    if (!merge) {
      return {
        ok: false,
        error: `pull_request merge-base between "${remoteRef}" and HEAD could not be resolved.`,
      };
    }
    return finish(merge, "merge-base", merge);
  }

  if (request.eventName === "push") {
    const before = request.beforeSha?.trim();
    if (before && !ZERO_GIT_SHA_RE.test(before)) {
      const beforeSha = resolveWithFetch([before]);
      if (!beforeSha) {
        return {
          ok: false,
          error: `push event before commit "${before}" could not be resolved (missing baseline).`,
        };
      }
      return finish(beforeSha, "push-before", beforeSha);
    }
    let refName = "";
    if (request.refName !== undefined) refName = request.refName.trim();
    const isTagRef = refName.startsWith("refs/tags/");
    const isMainRef = refName === "refs/heads/main";
    if (isTagRef) {
      const parent = resolveParentBaseline();
      if (parent) return finish(parent, "push-before", "HEAD^");
      const remoteMain = "origin/main";
      const mainTip = resolveWithFetch([remoteMain]);
      if (mainTip) {
        const merge = resolveMergeBase(remoteMain);
        if (merge) return finish(merge, "merge-base", merge);
      }
      return {
        ok: false,
        error: `tag push "${refName}" has no distinct parent commit or remote baseline.`,
      };
    }
    const remoteMain = "origin/main";
    const mainTip = resolveWithFetch([remoteMain]);
    if (!mainTip) {
      if (isMainRef) {
        const parent = resolveParentBaseline();
        if (parent) return finish(parent, "push-before", "HEAD^");
      }
      return {
        ok: false,
        error: `new branch push baseline "${remoteMain}" could not be resolved (missing baseline).`,
      };
    }
    const merge = resolveMergeBase(remoteMain);
    if (merge && (merge !== headSha || !isMainRef)) {
      return finish(merge, "merge-base", merge);
    }
    if (isMainRef && (!merge || merge === headSha)) {
      const parent = resolveParentBaseline();
      if (parent) return finish(parent, "push-before", "HEAD^");
    }
    if (!merge) {
      return {
        ok: false,
        error: `new branch push merge-base between "${remoteMain}" and HEAD could not be resolved.`,
      };
    }
    return finish(merge, "merge-base", merge);
  }

  if (request.eventName === "workflow_dispatch" && !request.baseRef?.trim()) {
    const parent = resolveParentBaseline();
    if (parent) return finish(parent, "push-before", "HEAD~1");
    return {
      ok: false,
      error: `event "workflow_dispatch" has no base_ref and HEAD~1 could not be resolved.`,
    };
  }

  const explicit = request.baseRef?.trim();
  if (!explicit) {
    return {
      ok: false,
      error: `event "${request.eventName}" cannot resolve a ratchet baseline without base_ref.`,
    };
  }
  const resolved = resolveWithFetch([explicit]);
  if (!resolved) {
    return { ok: false, error: `ratchet base ref "${explicit}" could not be resolved.` };
  }
  return finish(resolved, "explicit", resolved);
}

export function createGitRatchetRuntime(repoRoot: string): CiRatchetGitRuntime {
  const runGit = (args: readonly string[]): { status: number | null; stdout: string } =>
    spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" });
  const parseSha = (raw: string): string | null => {
    const sha = raw.trim();
    return /^[0-9a-f]{40,64}$/i.test(sha) ? sha : null;
  };
  return {
    resolveCommit: (ref) => {
      const proc = runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      return proc.status === 0 ? parseSha(proc.stdout) : null;
    },
    mergeBase: (left, right) => {
      const proc = runGit(["merge-base", left, right]);
      return proc.status === 0 ? parseSha(proc.stdout) : null;
    },
    fetch: (refspec) => {
      if (refspec === "--unshallow") {
        return runGit(["fetch", "--no-tags", "--unshallow", "origin"]).status === 0;
      }
      if (refspec.startsWith("origin/")) {
        const branch = refspec.slice("origin/".length);
        if (
          runGit([
            "fetch",
            "--no-tags",
            "origin",
            `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
          ]).status === 0
        ) {
          return true;
        }
        return runGit(["fetch", "--no-tags", "origin", branch]).status === 0;
      }
      if (runGit(["fetch", "--no-tags", "--depth=1", "origin", refspec]).status === 0) {
        return true;
      }
      return runGit(["fetch", "--no-tags", "origin", refspec]).status === 0;
    },
    isShallow: () => {
      const proc = runGit(["rev-parse", "--is-shallow-repository"]);
      return proc.status === 0 && proc.stdout.trim() === "true";
    },
  };
}

function trimText(value: string | undefined): string {
  if (value === undefined) return "";
  return value.trim();
}

export function resolveCiRatchetBaseRefFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  repoRoot: string = REPO_ROOT,
): CiRatchetBaseResolution {
  return resolveCiRatchetBaseRef(
    {
      eventName: trimText(env.GITHUB_EVENT_NAME),
      baseRef: env.GITHUB_BASE_REF?.trim() || undefined,
      beforeSha: env.GITHUB_EVENT_BEFORE?.trim() || undefined,
      refName: env.GITHUB_REF?.trim() || undefined,
    },
    createGitRatchetRuntime(repoRoot),
  );
}
