import { MOBILE_BRIDGE_PROTOCOL_VERSION, type MobileHostToCanvasMessage } from "@inkade/core";

/**
 * Idempotency gate for the Bridge v2 `ready` → `hello` + `init` handshake.
 *
 * The WebView canvas is expected to announce `ready` exactly once per page mount, but any
 * regression there (a re-registered listener, a re-rendered provider) would make the native host
 * replay `hello` + `init`, which resets dirty state, local outline nodes, and cancels the pending
 * autosave debounce. The gate absorbs duplicates for the same document cycle while still allowing
 * a fresh handshake after a real WebView reload (`reset()` on load start).
 */
export interface CanvasHandshakeGate {
  /**
   * Returns `true` the first time a given document id claims the handshake, `false` for every
   * duplicate `ready` within the same page-mount cycle.
   */
  readonly claim: (readyDocumentId: string) => boolean;
  /** Clears the claim so the next `ready` (after a reload / native remount) re-injects `hello`. */
  readonly reset: () => void;
  /** Document id that already owns the current handshake cycle, or `null` when unclaimed. */
  readonly claimedDocumentId: () => string | null;
}

export function createCanvasHandshakeGate(): CanvasHandshakeGate {
  let claimedDocumentId: string | null = null;
  return {
    claim(readyDocumentId: string): boolean {
      if (claimedDocumentId === readyDocumentId) return false;
      claimedDocumentId = readyDocumentId;
      return true;
    },
    reset(): void {
      claimedDocumentId = null;
    },
    claimedDocumentId(): string | null {
      return claimedDocumentId;
    },
  };
}

export interface CanvasHandshakePlan {
  /** `false` when the `ready` was a duplicate for the current cycle and must be ignored. */
  readonly accept: boolean;
  /** Ordered `hello` + `init` injections (empty for a duplicate `ready`). */
  readonly messages: readonly MobileHostToCanvasMessage[];
  /** Messages buffered while the canvas was booting, replayed after the handshake. */
  readonly drained: readonly MobileHostToCanvasMessage[];
}

const REJECTED_HANDSHAKE: CanvasHandshakePlan = {
  accept: false,
  messages: [],
  drained: [],
};

/**
 * Decides what a single `ready` event injects. A duplicate `ready` inside one document cycle is a
 * no-op: re-injecting `hello` + `init` would wipe the canvas's live dirty buffer.
 */
export function planCanvasHandshake(params: {
  readonly gate: CanvasHandshakeGate;
  readonly readyDocumentId: string;
  readonly sessionToken: string;
  readonly init: Extract<MobileHostToCanvasMessage, { kind: "init" }>;
  readonly queued: readonly MobileHostToCanvasMessage[];
}): CanvasHandshakePlan {
  if (!params.gate.claim(params.readyDocumentId)) return REJECTED_HANDSHAKE;
  return {
    accept: true,
    messages: [
      {
        kind: "hello",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        sessionToken: params.sessionToken,
      },
      params.init,
    ],
    drained: [...params.queued],
  };
}
