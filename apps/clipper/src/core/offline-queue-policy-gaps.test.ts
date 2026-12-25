import { describe, expect, test } from "bun:test";
import { InkadeApiError } from "@inkade/sdk";
import {
  isOfflineAuthFailureError,
  isRetryableNetworkError,
} from "./offline-queue-policy.ts";

describe("offline-queue-policy mutation gaps", () => {
  test("isOfflineAuthFailureError classifies 401/403 from InkadeApiError and plain objects only", () => {
    expect(isOfflineAuthFailureError(new InkadeApiError(401, "UNAUTH", "expired"))).toBe(true);
    expect(isOfflineAuthFailureError(new InkadeApiError(403, "FORBIDDEN", "denied"))).toBe(true);
    expect(isOfflineAuthFailureError(new InkadeApiError(400, "BAD", "invalid"))).toBe(false);
    expect(isOfflineAuthFailureError(new InkadeApiError(500, "ERR", "server"))).toBe(false);

    expect(isOfflineAuthFailureError({ status: 401 })).toBe(true);
    expect(isOfflineAuthFailureError({ status: 403 })).toBe(true);
    expect(isOfflineAuthFailureError({ status: 404 })).toBe(false);
    expect(isOfflineAuthFailureError({ status: "401" })).toBe(false);
    expect(isOfflineAuthFailureError({ message: "no status" })).toBe(false);
    expect(isOfflineAuthFailureError(null)).toBe(false);
    expect(isOfflineAuthFailureError(undefined)).toBe(false);
    expect(isOfflineAuthFailureError("401")).toBe(false);
    expect(isOfflineAuthFailureError(401)).toBe(false);
  });

  test("isRetryableNetworkError respects undefined navigator, online navigator, and offline navigator", () => {
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    try {
      Object.defineProperty(globalThis, "navigator", {
        value: undefined,
        configurable: true,
      });
      expect(isRetryableNetworkError(new Error("Opaque failure"))).toBe(false);

      Object.defineProperty(globalThis, "navigator", {
        value: { onLine: true },
        configurable: true,
      });
      expect(isRetryableNetworkError(new Error("Opaque failure"))).toBe(false);

      Object.defineProperty(globalThis, "navigator", {
        value: { onLine: false },
        configurable: true,
      });
      expect(isRetryableNetworkError(new Error("Opaque failure"))).toBe(true);
    } finally {
      if (prevNav) {
        Object.defineProperty(globalThis, "navigator", prevNav);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }
  });
});
