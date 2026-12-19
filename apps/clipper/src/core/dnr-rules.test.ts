import { afterEach, describe, expect, test } from "bun:test";
import {
  allocateSessionDnrRuleIds,
  buildSessionImageRefererRules,
  INKADE_SESSION_DNR_RULE_MAX_ID,
  INKADE_SESSION_DNR_RULE_MIN_ID,
  releaseSessionDnrRuleIds,
  withTemporaryImageRefererRules,
} from "./dnr-rules.ts";

interface FakeRule {
  readonly id: number;
  readonly condition: { readonly requestDomains?: readonly string[] | undefined };
}

function installFakeDnr(): {
  readonly installed: Map<number, FakeRule>;
  restore(): void;
} {
  const installed = new Map<number, FakeRule>();
  const globalObj = globalThis as unknown as { chrome?: unknown };
  const prevChrome = globalObj.chrome;
  globalObj.chrome = {
    declarativeNetRequest: {
      getSessionRules: () => Promise.resolve([...installed.values()]),
      updateSessionRules: (opts: {
        readonly removeRuleIds?: readonly number[] | undefined;
        readonly addRules?: readonly FakeRule[] | undefined;
      }) => {
        for (const id of opts.removeRuleIds ?? []) installed.delete(id);
        for (const rule of opts.addRules ?? []) installed.set(rule.id, rule);
        return Promise.resolve();
      },
    },
  };
  return {
    installed,
    restore: () => {
      globalObj.chrome = prevChrome;
    },
  };
}

describe("@inkade/clipper session DNR referer rules", () => {
  let restore: (() => void) | null = null;

  afterEach(() => {
    restore?.();
    restore = null;
  });

  test("S11-F05: scopes every mirrored host to its own rule instead of one realm-wide domain set", () => {
    const rules = buildSessionImageRefererRules(
      "https://blog.custom-site.example/post/42",
      [
        "https://blog.custom-site.example/hotlink.png",
        "https://assets.custom-site.example/img.webp",
        "https://mmbiz.qpic.cn/already-covered/0",
      ],
      42_500,
      { tabIds: [17] },
    );

    expect(rules).toHaveLength(2);
    expect(rules.map((rule) => rule.condition.requestDomains)).toEqual([
      ["blog.custom-site.example"],
      ["assets.custom-site.example"],
    ]);
    expect(rules.map((rule) => rule.condition.urlFilter)).toEqual([
      "||blog.custom-site.example^",
      "||assets.custom-site.example^",
    ]);
    // Only the resources an image mirror actually issues, and bound to the mirrored tab.
    expect(rules[0]?.condition.resourceTypes).toEqual(["xmlhttprequest", "image"]);
    expect(rules[0]?.condition.tabIds).toEqual([17]);
    expect(rules.map((rule) => rule.id)).toEqual([42_500, 42_501]);
  });

  test("S11-F05: allocates ids inside the session range and skips ids another realm already installed", () => {
    const realmA = allocateSessionDnrRuleIds({ count: 2, randomSlot: () => 0 });
    expect(realmA).toEqual([INKADE_SESSION_DNR_RULE_MIN_ID, INKADE_SESSION_DNR_RULE_MIN_ID + 1]);
    releaseSessionDnrRuleIds(realmA);

    // A popup realm starts its own counter at the same slot; the service worker's installed
    // rules must push it to a different slot instead of overwriting rule 42500.
    const realmB = allocateSessionDnrRuleIds({
      count: 2,
      randomSlot: () => 0,
      occupied: new Set(realmA),
    });
    expect(realmB).toHaveLength(2);
    expect(realmB.some((id) => realmA.includes(id))).toBe(false);
    expect(realmB[0]).toBeGreaterThanOrEqual(INKADE_SESSION_DNR_RULE_MIN_ID);
    expect(realmB[1]).toBeLessThanOrEqual(INKADE_SESSION_DNR_RULE_MAX_ID);
    releaseSessionDnrRuleIds(realmB);
  });

  test("S11-F05: concurrent batches keep their rules and never delete each other's", async () => {
    const dnr = installFakeDnr();
    restore = () => dnr.restore();

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let signalFirstReady!: () => void;
    const firstReady = new Promise<void>((resolve) => {
      signalFirstReady = resolve;
    });
    let firstRules: number[] = [];
    let secondSeenRules: number[] = [];
    let secondRules: number[] = [];

    const first = withTemporaryImageRefererRules(
      "https://page-one.example/post",
      ["https://cdn-one.example/a.png"],
      async () => {
        firstRules = [...dnr.installed.keys()];
        signalFirstReady();
        await firstGate;
        return "first";
      },
    );
    await firstReady;

    const second = withTemporaryImageRefererRules(
      "https://page-two.example/post",
      ["https://cdn-two.example/b.png"],
      () => {
        secondSeenRules = [...dnr.installed.keys()];
        secondRules = secondSeenRules.filter((id) => !firstRules.includes(id));
        return Promise.resolve("second");
      },
    );
    await second;

    // The second batch installed its own rule next to the first batch's instead of replacing it.
    expect(firstRules).toHaveLength(1);
    expect(secondRules).toHaveLength(1);
    expect(secondSeenRules).toHaveLength(2);
    // Cleaning up the finished batch must not delete the still-running batch's rule.
    expect(dnr.installed.has(firstRules[0]!)).toBe(true);

    releaseFirst();
    await first;
    expect(dnr.installed.size).toBe(0);
  });

  test("withTemporaryImageRefererRules filters unsafe sourcePageUrl and private image URLs directly", async () => {
    const dnr = installFakeDnr();
    restore = () => dnr.restore();

    // Unsafe sourcePageUrl must never register any Referer rule even for public image URLs.
    for (const unsafeSource of [
      "http://127.0.0.1:4237/private",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.5/internal",
      "http://127-0-0-1.nip.io/admin",
      "https://user:pass@public.example/page",
    ]) {
      const value = await withTemporaryImageRefererRules(
        unsafeSource,
        ["https://cdn.example.com/public.png"],
        () => {
          expect(dnr.installed.size).toBe(0);
          return Promise.resolve("ok");
        },
      );
      expect(value).toBe("ok");
      expect(buildSessionImageRefererRules(unsafeSource, ["https://cdn.example.com/public.png"], 42_500)).toEqual([]);
    }

    // Only unsafe image URLs must register zero rules.
    await withTemporaryImageRefererRules(
      "https://public.example/post",
      [
        "http://127.0.0.1:8080/a.png",
        "http://192.168.1.10/b.png",
        "http://[::1]/c.png",
        "http://internal.local/d.png",
      ],
      () => {
        expect(dnr.installed.size).toBe(0);
        return Promise.resolve();
      },
    );

    // Mixed batch must install a rule exclusively for the safe public image host.
    let seenDomains: readonly (readonly string[] | undefined)[] = [];
    await withTemporaryImageRefererRules(
      "https://public.example/post",
      [
        "http://127.0.0.1:8080/secret.png",
        "http://169.254.169.254/meta.png",
        "https://safe-cdn.example/pic.png",
      ],
      () => {
        seenDomains = [...dnr.installed.values()].map((rule) => rule.condition.requestDomains);
        return Promise.resolve();
      },
    );
    expect(seenDomains).toEqual([["safe-cdn.example"]]);
    expect(dnr.installed.size).toBe(0);
  });
});
