import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { accounts, sessions, users, verifications, type InkadeSqliteDb } from "@inkade/db";
import { buildBetterAuthTrustedOrigins } from "./origin-policy.ts";

export interface BetterAuthConfigOptions {
  readonly db: InkadeSqliteDb;
  readonly secret?: string | undefined;
  readonly baseURL?: string | undefined;
  readonly appOrigin?: string | undefined;
  readonly trustedOrigins?: readonly string[] | undefined;
  readonly useHostCookiePrefix?: boolean | undefined;
}

const DEFAULT_DEV_SECRET = "inkade-local-development-secret-change-me-32bytes";
/** Shipped example secrets that must never sign cookies in production. */
export const KNOWN_PLACEHOLDER_SECRETS: readonly string[] = [
  DEFAULT_DEV_SECRET,
  "replace-with-a-random-32-char-secret",
  "change-me-in-production-min-32-chars",
];

/**
 * Reports whether an auth signing secret is missing, short (<32 chars), or a shipped placeholder.
 */
export function isPlaceholderAuthSecret(rawSecret?: string | null): boolean {
  const trimmed = rawSecret?.trim() ?? "";
  return trimmed.length < 32 || KNOWN_PLACEHOLDER_SECRETS.includes(trimmed);
}

export function createInkadeAuth(options: BetterAuthConfigOptions) {
  const baseURL =
    options.baseURL ??
    process.env.INKADE_BASE_URL ??
    process.env.INKADE_APP_ORIGIN ??
    "http://localhost:3456";
  const secret =
    options.secret ??
    process.env.INKADE_AUTH_SECRET ??
    process.env.BETTER_AUTH_SECRET ??
    DEFAULT_DEV_SECRET;

  const trustedOrigins = options.trustedOrigins
    ? [...options.trustedOrigins]
    : buildBetterAuthTrustedOrigins({
        baseURL,
        appOrigin: options.appOrigin,
      });

  const enableHostPrefix = options.useHostCookiePrefix === true && baseURL.startsWith("https://");

  return betterAuth({
    basePath: "/api/auth",
    baseURL,
    secret,
    trustedOrigins,
    ...(enableHostPrefix
      ? {
          advanced: {
            useSecureCookies: false,
            cookiePrefix: "__Host-inkade",
            defaultCookieAttributes: {
              secure: true,
              path: "/",
              httpOnly: true,
              sameSite: "lax" as const,
            },
          },
        }
      : {}),
    database: drizzleAdapter(options.db, {
      provider: "sqlite",
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
      },
    }),
    emailAndPassword: {
      enabled: true,
    },
  });
}

export type InkadeAuth = ReturnType<typeof createInkadeAuth>;
