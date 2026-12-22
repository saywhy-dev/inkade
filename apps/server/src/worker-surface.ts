import type { Hono } from "hono";
import type { InkadeDbKernel } from "@inkade/db";
import { createInternalWorkerRouter } from "./routes/internal/worker.ts";
import type { ServerLogger } from "./logger.ts";
import type { SseHub } from "./realtime/sse-hub.ts";
import type { InkadeAppEnv } from "./types.ts";
import type { BlobObjectStore } from "./services/blob/object-store.ts";
import type { InkadeServices } from "./services/service-contracts.ts";
import { InternalWorkerGateway } from "./services/worker/internal-worker-gateway.ts";
import { WORKER_MODES, type WorkerMode, type WorkerRuntimeConfig } from "./services/worker/worker-mode.ts";

/**
 * Composition root for the compute-plane ingress, kept beside the worker modules so `app.ts`
 * stays a thin mount point.
 *
 * The gateway is created unconditionally: when `config.secret` is `undefined` the router answers
 * `404` on every endpoint before touching it, and creating the lease port is a handful of
 * closures (no timers, no I/O).
 */

/**
 * Starts (or deliberately does not start) the in-process queue consumers.
 *
 * `embedded` owns both queues. `remote` must never drain them locally, but `pause()` — not "just
 * don't call start()" — is required here: enqueue notifications still ask the FTS runner to pump,
 * and `pause()` suppresses every local pump while keeping the `/internal/worker/claim` wake-up.
 */
export function startWorkerModeLoops(services: InkadeServices, mode: WorkerMode): void {
  if (mode === WORKER_MODES.byKey.Embedded) {
    services.ftsIndexJobRunner.start();
    services.localJobLoop.start();
    return;
  }
  services.ftsIndexJobRunner.pause();
}

export interface InternalWorkerSurfaceDeps {
  readonly config: WorkerRuntimeConfig;
  readonly kernel: InkadeDbKernel;
  readonly services: InkadeServices;
  readonly blobStore: BlobObjectStore;
  readonly sseHub: Pick<SseHub, "publish">;
  readonly logger: ServerLogger;
  /** `app.ts` shutdown signal: parked `/claim` long polls abort the instant draining starts. */
  readonly shutdownSignal: AbortSignal;
  readonly now?: (() => number) | undefined;
}

export function registerInternalWorkerSurface(
  app: Hono<InkadeAppEnv>,
  deps: InternalWorkerSurfaceDeps,
): void {
  const gateway = new InternalWorkerGateway({
    kernel: deps.kernel,
    blobStore: deps.blobStore,
    notifier: deps.services.jobNotifier,
    shutdownSignal: deps.shutdownSignal,
    logger: deps.logger,
    commitSink: {
      sseHub: deps.sseHub,
      onDocumentChanged: deps.services.notifyDocumentChanged,
    },
    ...(deps.now !== undefined ? { now: deps.now } : {}),
    ...(deps.config.secret !== undefined ? { redactSecrets: [deps.config.secret] } : {}),
  });
  app.route(
    "/internal/worker",
    createInternalWorkerRouter({ workerSecret: deps.config.secret, gateway }),
  );
}
