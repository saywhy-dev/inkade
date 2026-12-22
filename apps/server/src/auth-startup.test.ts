import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInkadeApp, type InkadeAppInstance } from "./app.ts";
import {
  createInkadeAuth,
  isPlaceholderAuthSecret,
  KNOWN_PLACEHOLDER_SECRETS,
} from "./auth/better-auth.ts";

const STRONG_SECRET = "sz01-strong-random-secret-0123456789abcdef";

const tempDirs: string[] = [];
const instances: InkadeAppInstance[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-auth-startup-test-"));
  tempDirs.push(dir);
  return dir;
}

/** Runs `fn` with the given env overrides applied, restoring the previous values afterwards. */
function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => T): T {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  try {
    return fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

function startApp(options: { authSecret?: string | undefined; localAutoAuth?: boolean } = {}): InkadeAppInstance {
  const dir = makeTempDir();
  const instance = createInkadeApp({
    dbPath: join(dir, "inkade.db"),
    dataDir: dir,
    localAutoAuth: options.localAutoAuth ?? false,
    ...(options.authSecret === undefined ? {} : { authSecret: options.authSecret }),
  });
  instances.push(instance);
  return instance;
}

afterEach(async () => {
  for (const instance of instances.splice(0).reverse()) {
    await instance.ready.catch(() => undefined);
    instance.close();
  }
  for (const dir of tempDirs.splice(0).reverse()) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("production auth secret startup guard", () => {
  test("refuses to start in production with any shipped placeholder secret", () => {
    expect(KNOWN_PLACEHOLDER_SECRETS.length).toBeGreaterThan(0);
    for (const placeholder of KNOWN_PLACEHOLDER_SECRETS) {
      expect(() =>
        withEnv({ NODE_ENV: "production", INKADE_AUTH_SECRET: undefined }, () =>
          startApp({ authSecret: placeholder }),
        ),
      ).toThrow(/INKADE_AUTH_SECRET/);
    }
  });

  test("refuses to start in production with a secret read from the environment", () => {
    expect(() =>
      withEnv({ NODE_ENV: "production", INKADE_AUTH_SECRET: "change-me-in-production-min-32-chars" }, () =>
        startApp(),
      ),
    ).toThrow(/INKADE_AUTH_SECRET/);
  });

  test("refuses to start in production with a short or missing secret", () => {
    expect(() =>
      withEnv({ NODE_ENV: "production", INKADE_AUTH_SECRET: undefined }, () =>
        startApp({ authSecret: "too-short" }),
      ),
    ).toThrow(/32/);

    expect(() =>
      withEnv({ NODE_ENV: "production", INKADE_AUTH_SECRET: undefined, BETTER_AUTH_SECRET: undefined }, () =>
        startApp(),
      ),
    ).toThrow(/INKADE_AUTH_SECRET/);
  });

  test("refuses to start in production with a placeholder secret even when local auto-auth is enabled", () => {
    expect(() =>
      withEnv({ NODE_ENV: "production", INKADE_AUTH_SECRET: undefined }, () =>
        startApp({ authSecret: "change-me-in-production-min-32-chars", localAutoAuth: true }),
      ),
    ).toThrow(/INKADE_AUTH_SECRET/);
  });

  test("starts in production with a strong 32+ char secret", async () => {
    const instance = withEnv({ NODE_ENV: "production", INKADE_AUTH_SECRET: STRONG_SECRET }, () => startApp());
    await instance.ready;

    const healthRes = await instance.app.request("http://localhost/api/v1/health");
    expect(healthRes.status).toBe(200);
    const unauthRes = await instance.app.request("http://localhost/api/v1/documents");
    expect(unauthRes.status).toBe(401);
  });

  test("keeps local test and development runs working with placeholder secrets", async () => {
    for (const nodeEnv of ["test", "development"]) {
      const instance = withEnv({ NODE_ENV: nodeEnv, INKADE_AUTH_SECRET: undefined }, () =>
        startApp({ authSecret: "change-me-in-production-min-32-chars" }),
      );
      await instance.ready;

      const healthRes = await instance.app.request("http://localhost/api/v1/health");
      expect(healthRes.status).toBe(200);
      const unauthRes = await instance.app.request("http://localhost/api/v1/documents");
      expect(unauthRes.status).toBe(401);
    }
  });
});

describe("atomic zero-user public sign-up guard", () => {
  test("serializes concurrent /api/auth/sign-up requests so only one owner can be created", async () => {
    const dir = makeTempDir();
    const instance = createInkadeApp({
      dbPath: join(dir, "inkade.db"),
      dataDir: dir,
      localAutoAuth: false,
      allowSignup: false,
      authSecret: STRONG_SECRET,
    });
    instances.push(instance);
    await instance.ready;

    const signUp = (email: string) =>
      instance.app.request("http://localhost/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Concurrent Owner", email, password: "password12345" }),
      });
    const [first, second] = await Promise.all([
      signUp("first@example.com"),
      signUp("second@example.com"),
    ]);
    const bodies = [await first.text(), await second.text()];
    expect([first.status, second.status].sort()).toEqual([200, 403]);
    const deniedIndex = first.status === 403 ? 0 : 1;
    const deniedPayload = JSON.parse(bodies[deniedIndex]!) as {
      error?: { code?: string };
    };
    expect(deniedPayload.error?.code).toBe("SIGNUP_DISABLED");

    const later = await signUp("third@example.com");
    expect(later.status).toBe(403);
    const laterBody = (await later.json()) as { error?: { code?: string } };
    expect(laterBody.error?.code).toBe("SIGNUP_DISABLED");
  });

  test("serializes zero-user owner bootstrap and public sign-up on one mutex so exactly one account is created", async () => {
    const dir = makeTempDir();
    const instance = createInkadeApp({
      dbPath: join(dir, "inkade.db"),
      dataDir: dir,
      localAutoAuth: false,
      allowSignup: false,
      authSecret: STRONG_SECRET,
    });
    instances.push(instance);
    await instance.ready;

    const setup = () =>
      instance.app.request("http://localhost/api/v1/bootstrap/setup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Bootstrap Owner",
          email: "bootstrap-owner@example.com",
          password: "password12345",
        }),
      });
    const signUp = () =>
      instance.app.request("http://localhost/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Public Signup",
          email: "public-signup@example.com",
          password: "password12345",
        }),
      });
    const [setupRes, signUpRes] = await Promise.all([setup(), signUp()]);
    await setupRes.text();
    await signUpRes.text();
    const statuses = [setupRes.status, signUpRes.status].sort((a, b) => a - b);
    expect([[201, 403], [200, 409]]).toContainEqual(statuses);
    const setupWon = setupRes.status === 201;
    const signupWon = signUpRes.status === 200;
    expect(Number(setupWon) + Number(signupWon)).toBe(1);
    if (setupWon) {
      expect(signUpRes.status).toBe(403);
    } else {
      expect(setupRes.status).toBe(409);
    }
    const usersRow = instance.sqlite
      .query("SELECT COUNT(*) AS count FROM users")
      .get() as { readonly count: number };
    expect(usersRow.count).toBe(1);
  });

  test("isPlaceholderAuthSecret enforces exact 32-char boundary and createInkadeAuth requires both flag and https for __Host- cookies", async () => {
    expect(isPlaceholderAuthSecret(null)).toBe(true);
    expect(isPlaceholderAuthSecret("a".repeat(31))).toBe(true);
    expect(isPlaceholderAuthSecret("a".repeat(32))).toBe(false);
    expect(isPlaceholderAuthSecret(KNOWN_PLACEHOLDER_SECRETS[0])).toBe(true);

    const instance = startApp({ authSecret: STRONG_SECRET });
    await instance.ready;

    const httpsWithFlag = createInkadeAuth({
      db: instance.kernel.db,
      secret: STRONG_SECRET,
      baseURL: "https://inkade.example.com",
      useHostCookiePrefix: true,
    });
    expect(httpsWithFlag.options.advanced?.cookiePrefix).toBe("__Host-inkade");

    const httpWithFlag = createInkadeAuth({
      db: instance.kernel.db,
      secret: STRONG_SECRET,
      baseURL: "http://localhost:3456",
      useHostCookiePrefix: true,
    });
    expect(httpWithFlag.options.advanced?.cookiePrefix).toBeUndefined();

    const httpsWithoutFlag = createInkadeAuth({
      db: instance.kernel.db,
      secret: STRONG_SECRET,
      baseURL: "https://inkade.example.com",
      useHostCookiePrefix: false,
    });
    expect(httpsWithoutFlag.options.advanced?.cookiePrefix).toBeUndefined();
  });
});
