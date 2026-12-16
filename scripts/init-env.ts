#!/usr/bin/env bun
/** First-run helper: creates .env from .env.example with a generated auth secret. */
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const PLACEHOLDER_SECRET = "replace-with-a-random-32-char-secret";
const AUTH_SECRET_LINE_RE = /^INKADE_AUTH_SECRET=(.*)$/m;

export interface InitEnvResult {
  readonly envPath: string;
  readonly created: boolean;
  readonly rotatedSecret: boolean;
}

export function generateAuthSecret(): string {
  return randomBytes(32).toString("hex");
}

function isUsableSecret(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length >= 32 &&
    trimmed !== PLACEHOLDER_SECRET &&
    !trimmed.toLowerCase().startsWith("replace-with") &&
    !trimmed.toLowerCase().includes("changeme")
  );
}

/** Rewrites or inserts INKADE_AUTH_SECRET while preserving non-placeholder user secrets. */
export function applyAuthSecret(
  envText: string,
  secret: string = generateAuthSecret(),
): { readonly text: string; readonly rotatedSecret: boolean } {
  const match = AUTH_SECRET_LINE_RE.exec(envText);
  if (match && isUsableSecret(match[1] ?? "")) {
    return { text: envText, rotatedSecret: false };
  }
  if (match) {
    return {
      text: envText.replace(AUTH_SECRET_LINE_RE, `INKADE_AUTH_SECRET=${secret}`),
      rotatedSecret: true,
    };
  }
  const suffix = envText.endsWith("\n") || envText.length === 0 ? "" : "\n";
  return {
    text: `${envText}${suffix}INKADE_AUTH_SECRET=${secret}\n`,
    rotatedSecret: true,
  };
}

export function initEnvFile(repoRoot: string = REPO_ROOT): InitEnvResult {
  const examplePath = join(repoRoot, ".env.example");
  const envPath = join(repoRoot, ".env");
  const created = !existsSync(envPath);
  if (created && !existsSync(examplePath)) {
    throw new Error(`Cannot initialize .env: missing ${examplePath}`);
  }
  const base = created
    ? readFileSync(examplePath, "utf8")
    : readFileSync(envPath, "utf8");
  const { text, rotatedSecret } = applyAuthSecret(base, generateAuthSecret());
  if (created || rotatedSecret) {
    writeFileSync(envPath, text, { encoding: "utf8", mode: 0o600 });
    if (process.platform !== "win32") chmodSync(envPath, 0o600);
  }
  return { envPath, created, rotatedSecret };
}

function main(): void {
  const result = initEnvFile(REPO_ROOT);
  let verb = "kept existing valid secret in";
  if (result.created) verb = "created";
  else if (result.rotatedSecret) verb = "updated";
  console.log(`[init:env] ${verb} ${result.envPath}`);
  console.log("[init:env] Next: review INKADE_BASE_URL, then run `docker compose up -d --build`.");
}

if (import.meta.main) main();
