import type { InkadeLocale } from "@inkade/i18n";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { readKvString } from "../storage/kv.ts";

/** Race a cold-start whoami request against a finite timeout so splash never hangs. */
export function withBootstrapTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error("Bootstrap whoami request timed out");
      err.name = "TimeoutError";
      reject(err);
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

export function readStoredLocale(): InkadeLocale | undefined {
  const raw = readKvString(MOBILE_KV_KEYS.locale);
  if (raw === "zh-CN" || raw === "en-US") return raw;
  return undefined;
}
