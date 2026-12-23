import {
  type AdeThreadBinding,
  type DocumentRecord,
  type EntityCommentRecord,
  type MobileCanvasMode,
  type MobileCanvasThemePayload,
  type MobileCanvasToHostMessage,
  type MobileHostToCanvasMessage,
  type OutlineNode,
} from "@inkade/core";
import {
  createCanvasFlushLedger,
  type CanvasFlushLedger,
  type CanvasFlushTimeoutInfo,
} from "./editor-canvas-flush.ts";
import { buildUpdateSignature } from "./editor-canvas-handle.ts";
import {
  CANVAS_HANDSHAKE_TIMEOUT_MS,
  createCanvasHandshakeGate,
  createCanvasHandshakeWatchdog,
  planCanvasHandshake,
  type CanvasHandshakeGate,
  type CanvasHandshakeWatchdog,
} from "./editor-canvas-handshake.ts";
import {
  toMobileCanvasDocumentUpdateMessage,
  toMobileCanvasInitMessage,
} from "./editor-canvas-mappers.ts";
import { buildScopedCanvasMessageHandlers } from "./editor-canvas-message-guard.ts";
import {
  createMobileBridgeSessionToken,
  dispatchMobileCanvasToHostMessage,
  type MobileCanvasHostEventHandlers,
} from "./editor-canvas-url.ts";

export type CanvasInitState = "loading" | "ready" | "timeout" | "error";

const CANVAS_SESSION_ROTATION_TIMEOUT_MS = 1500;
const CANVAS_MAX_PENDING_MESSAGES = 25;

export interface CanvasBridgeSessionDocContext {
  readonly document: DocumentRecord;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly comments?: readonly EntityCommentRecord[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
  readonly mode: MobileCanvasMode;
  readonly themePayload: MobileCanvasThemePayload;
  readonly activeOrigin: string | null;
  readonly isDirty: boolean;
}

export interface CanvasBridgeDraftSnapshot {
  readonly documentId: string;
  readonly markdown: string;
  readonly version: number;
}

export interface CanvasBridgeSessionState {
  readonly canvasReady: boolean;
  readonly initState: CanvasInitState;
  readonly urlBridgeToken: string;
  readonly activeToken: string;
  readonly reloadAttempt: number;
  readonly initializedDocId: string | null;
  readonly pendingMessageCount: number;
  readonly outgoingFlushDocId: string | null;
  readonly hasPendingRotation: boolean;
  readonly switchGeneration: number;
  readonly mountGeneration: number;
  readonly destroyed: boolean;
}

export interface CanvasBridgeDocumentSyncInput<TOutgoing> {
  readonly snapshot: CanvasBridgeSessionDocContext;
  readonly updateSig: string;
  readonly dirtyAtSwitch: boolean;
  readonly outgoingSnapshot?: TOutgoing | undefined;
  readonly onClearOutgoingSnapshot?: ((outgoingDocId: string, expected: TOutgoing) => void) | undefined;
}

type TimerHandle = ReturnType<typeof setTimeout>;

export interface CanvasBridgeSessionControllerOptions {
  readonly initialDocument: Pick<DocumentRecord, "id" | "contentMarkdown" | "version">;
  readonly injectMessage: (message: MobileHostToCanvasMessage, sessionToken: string) => void;
  readonly getDocContext: () => CanvasBridgeSessionDocContext;
  readonly getHandlers: () => MobileCanvasHostEventHandlers;
  readonly createSessionToken?: (() => string) | undefined;
  readonly isActiveForeground?: (() => boolean) | undefined;
  readonly onStateChange?: ((state: CanvasBridgeSessionState) => void) | undefined;
  readonly onInitStateChange?: ((state: CanvasInitState) => void) | undefined;
  readonly onCanvasReset?: (() => void) | undefined;
  readonly onLoadError?: ((message: string) => void) | undefined;
  readonly onFlushTimeout?: ((info: CanvasFlushTimeoutInfo) => void) | undefined;
  readonly onBridgeAuthMismatchActive?: (() => void) | undefined;
  readonly onPrewarmed?: ((origin: string) => void) | undefined;
  readonly onBeforeDocumentSwitch?: ((fromDocId: string, toDocId: string) => Promise<void> | void) | undefined;
  readonly onRecordDocReuse?: ((fromDocId: string, toDocId: string) => void) | undefined;
  readonly handshakeTimeoutMs?: number | undefined;
  readonly rotationTimeoutMs?: number | undefined;
  readonly flushTimeoutMs?: number | undefined;
  readonly maxPendingMessages?: number | undefined;
  readonly schedule?: ((callback: () => void, ms: number) => TimerHandle) | undefined;
  readonly cancel?: ((handle: TimerHandle) => void) | undefined;
}

interface PendingTokenRotation {
  readonly requestId: string;
  readonly nextToken: string;
  readonly generation: number;
  readonly mountGeneration: number;
  readonly documentUpdate: MobileHostToCanvasMessage;
  readonly timer: TimerHandle;
}

/**
 * Pure TypeScript controller owning the Mobile WebView Bridge v2 session state machine:
 * handshake deduplication, pre-ready/in-flight message queueing, session token rotation,
 * document-switch flush fencing, handshake/rotation timeouts, and teardown cleanup.
 */
export class CanvasBridgeSessionController {
  private readonly options: CanvasBridgeSessionControllerOptions;
  private readonly createSessionToken: () => string;
  private readonly handshakeTimeoutMs: number;
  private readonly rotationTimeoutMs: number;
  private readonly maxPendingMessages: number;
  private readonly scheduleTimer: (callback: () => void, ms: number) => TimerHandle;
  private readonly cancelTimer: (handle: TimerHandle) => void;
  private readonly flushTimerHandles = new Map<number, TimerHandle>();
  private flushTimerSeq = 0;
  private readonly handshakeGate: CanvasHandshakeGate;
  private readonly watchdog: CanvasHandshakeWatchdog;
  private readonly flushLedger: CanvasFlushLedger;

  private urlBridgeToken: string;
  private activeToken: string;
  private canvasReady = false;
  private initState: CanvasInitState = "loading";
  private reloadAttempt = 0;
  private initializedDocId: string | null = null;
  private pendingMessages: MobileHostToCanvasMessage[] = [];
  private lastDraftDocId: string;
  private lastCanvasMarkdown: string;
  private lastDraftVersion: number;
  private lastUpdateSig = "";
  private switchGeneration = 0;
  private mountGeneration = 0;
  private outgoingFlushDocId: string | null = null;
  private rotationSeq = 0;
  private pendingRotation: PendingTokenRotation | null = null;
  private destroyed = false;

  constructor(options: CanvasBridgeSessionControllerOptions) {
    this.options = options;
    this.createSessionToken = options.createSessionToken ?? createMobileBridgeSessionToken;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? CANVAS_HANDSHAKE_TIMEOUT_MS;
    this.rotationTimeoutMs = options.rotationTimeoutMs ?? CANVAS_SESSION_ROTATION_TIMEOUT_MS;
    this.maxPendingMessages = Math.max(1, options.maxPendingMessages ?? CANVAS_MAX_PENDING_MESSAGES);
    this.scheduleTimer = options.schedule ?? ((callback, ms) => setTimeout(callback, ms));
    this.cancelTimer = options.cancel ?? ((handle) => clearTimeout(handle));

    this.urlBridgeToken = this.createSessionToken();
    this.activeToken = this.urlBridgeToken;
    this.lastDraftDocId = options.initialDocument.id;
    this.lastCanvasMarkdown = options.initialDocument.contentMarkdown;
    this.lastDraftVersion = options.initialDocument.version;

    this.handshakeGate = createCanvasHandshakeGate();
    this.watchdog = createCanvasHandshakeWatchdog(
      this.handshakeTimeoutMs,
      this.scheduleTimer,
      this.cancelTimer,
    );
    this.flushLedger = createCanvasFlushLedger({
      send: (message) => this.injectNow(message),
      ...(options.flushTimeoutMs !== undefined ? { timeoutMs: options.flushTimeoutMs } : {}),
      ...(options.schedule
        ? {
            schedule: (callback, delayMs) => {
              this.flushTimerSeq += 1;
              const id = this.flushTimerSeq;
              const handle = this.scheduleTimer(() => {
                this.flushTimerHandles.delete(id);
                callback();
              }, delayMs);
              this.flushTimerHandles.set(id, handle);
              return id;
            },
            cancel: (id) => {
              const handle = this.flushTimerHandles.get(id);
              if (handle !== undefined) {
                this.flushTimerHandles.delete(id);
                this.cancelTimer(handle);
              }
            },
          }
        : {}),
      onTimeout: (info) => this.options.onFlushTimeout?.(info),
    });
  }

  getState(): CanvasBridgeSessionState {
    return {
      canvasReady: this.canvasReady,
      initState: this.initState,
      urlBridgeToken: this.urlBridgeToken,
      activeToken: this.activeToken,
      reloadAttempt: this.reloadAttempt,
      initializedDocId: this.initializedDocId,
      pendingMessageCount: this.pendingMessages.length,
      outgoingFlushDocId: this.outgoingFlushDocId,
      hasPendingRotation: this.pendingRotation !== null,
      switchGeneration: this.switchGeneration,
      mountGeneration: this.mountGeneration,
      destroyed: this.destroyed,
    };
  }

  getActiveToken(): string {
    return this.activeToken;
  }

  getInitializedDocId(): string | null {
    return this.initializedDocId;
  }

  getOutgoingFlushDocId(): string | null {
    return this.outgoingFlushDocId;
  }

  isReady(): boolean {
    return this.canvasReady;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  getLastDraft(): CanvasBridgeDraftSnapshot {
    return {
      documentId: this.lastDraftDocId,
      markdown: this.lastCanvasMarkdown,
      version: this.lastDraftVersion,
    };
  }

  recordDraftSnapshot(payload: {
    readonly documentId: string;
    readonly markdown: string;
    readonly expectedVersion: number;
  }): void {
    const activeDocId = this.options.getDocContext().document.id;
    if (payload.documentId === activeDocId || payload.documentId === this.lastDraftDocId) {
      this.lastDraftDocId = payload.documentId;
      this.lastCanvasMarkdown = payload.markdown;
      this.lastDraftVersion = payload.expectedVersion;
    }
  }

  sendMessage(message: MobileHostToCanvasMessage): void {
    if (this.destroyed) return;
    if (message.kind === "document_update") {
      this.lastDraftDocId = message.documentId;
      this.lastCanvasMarkdown = message.markdown;
      this.lastDraftVersion = message.version;
    }
    if (!this.canvasReady || this.pendingRotation !== null) {
      this.enqueuePendingMessage(message);
      return;
    }
    this.injectNow(message);
  }

  flushNow(reason?: string): Promise<boolean> {
    if (!this.canvasReady || this.destroyed) return Promise.resolve(false);
    return this.requestFlush(
      reason,
      this.switchGeneration,
      this.initializedDocId ?? this.options.getDocContext().document.id,
    );
  }

  requestFlush(reason: string | undefined, generation: number, documentId: string): Promise<boolean> {
    if (this.destroyed) return Promise.resolve(false);
    return this.flushLedger.request(reason, { generation, documentId });
  }

  armHandshakeWatchdog(): void {
    if (this.destroyed) return;
    this.watchdog.arm(() => {
      if (!this.destroyed && !this.canvasReady) {
        this.setInitState("timeout");
        this.emitStateChange();
      }
    });
  }

  clearHandshakeWatchdog(): void {
    this.watchdog.clear();
  }

  handleLoadStart(): void {
    this.resetCycle({ rotateUrlToken: false, incrementReload: false, clearQueue: false });
  }

  resetSession(options?: { readonly incrementReload?: boolean | undefined }): void {
    this.resetCycle({
      rotateUrlToken: true,
      incrementReload: options?.incrementReload === true,
      clearQueue: true,
    });
  }

  handleLoadError(message: string): void {
    if (!this.canvasReady && !this.destroyed) {
      this.setInitState("error");
      this.emitStateChange();
    }
    this.options.onLoadError?.(message);
  }

  handleHttpError(statusCode: number, message: string): void {
    if (!this.canvasReady && !this.destroyed && statusCode >= 400) {
      this.setInitState("error");
      this.emitStateChange();
    }
    if (statusCode >= 400) {
      this.options.onLoadError?.(message);
    }
  }

  handleDocumentSync<TOutgoing>(input: CanvasBridgeDocumentSyncInput<TOutgoing>): void {
    if (!this.canvasReady || this.destroyed) return;
    const { snapshot, updateSig } = input;
    const { document, outlineNodes, comments, bindings } = snapshot;

    if (this.initializedDocId !== document.id) {
      this.syncDocumentSwitch(input);
      return;
    }

    if (updateSig === this.lastUpdateSig) return;
    if (snapshot.isDirty && document.contentMarkdown === this.lastCanvasMarkdown) return;
    this.lastUpdateSig = updateSig;
    this.setLastDraft(document.id, document.contentMarkdown, document.version);
    this.sendMessage(
      toMobileCanvasDocumentUpdateMessage({
        document,
        mode: snapshot.mode,
        bindings,
        comments,
        outlineNodes,
      }),
    );
  }

  handleWebMessageData(rawData: unknown): void {
    if (this.destroyed) return;
    const scopedHandlers = buildScopedCanvasMessageHandlers({
      getActiveDocId: () => this.initializedDocId ?? this.options.getDocContext().document.id,
      getOutgoingFlushDocId: () => this.outgoingFlushDocId,
      getHandlers: this.options.getHandlers,
    });
    try {
      dispatchMobileCanvasToHostMessage(rawData, {
        ...this.options.getHandlers(),
        ...scopedHandlers,
        onFlushAck: (ack) => {
          this.flushLedger.acknowledge(ack.requestId, ack.ok, {
            generation: this.switchGeneration,
          });
          this.options.getHandlers().onFlushAck?.(ack);
        },
        onBridgeAuthMismatch: (mismatch) => {
          this.options.getHandlers().onBridgeAuthMismatch?.(mismatch);
          if (!this.destroyed && (this.options.isActiveForeground?.() ?? true)) {
            this.options.onBridgeAuthMismatchActive?.();
          }
        },
        onSessionTokenRotated: (ack) => this.handleSessionTokenRotated(ack),
        onRuntimeError: (runtimeError) => this.handleRuntimeError(runtimeError.error),
        onReady: (readyDocId) => this.handleReady(readyDocId),
      });
    } catch {
      /* Malformed untrusted WebView payloads are dropped at the bridge boundary. */
    }
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.mountGeneration += 1;
    this.switchGeneration += 1;
    this.outgoingFlushDocId = null;
    this.clearPendingRotation();
    this.watchdog.clear();
    this.canvasReady = false;
    this.initializedDocId = null;
    this.handshakeGate.reset();
    this.pendingMessages = [];
    this.flushLedger.settleAll(false);
  }

  private injectNow(message: MobileHostToCanvasMessage, tokenOverride?: string): void {
    this.options.injectMessage(message, tokenOverride ?? this.activeToken);
  }

  private setLastDraft(documentId: string, markdown: string, version: number): void {
    this.lastDraftDocId = documentId;
    this.lastCanvasMarkdown = markdown;
    this.lastDraftVersion = version;
  }

  private setInitState(next: CanvasInitState): void {
    this.initState = next;
    this.options.onInitStateChange?.(next);
  }

  private emitStateChange(): void {
    this.options.onStateChange?.(this.getState());
  }

  private enqueuePendingMessage(message: MobileHostToCanvasMessage): void {
    const keepCount = this.maxPendingMessages - 1;
    const retained = keepCount > 0 ? this.pendingMessages.slice(-keepCount) : [];
    this.pendingMessages = [...retained, message];
  }

  private clearPendingRotation(): void {
    if (this.pendingRotation !== null) {
      this.cancelTimer(this.pendingRotation.timer);
      this.pendingRotation = null;
    }
  }

  private resetCycle(params: {
    readonly rotateUrlToken: boolean;
    readonly incrementReload: boolean;
    readonly clearQueue: boolean;
  }): void {
    if (this.destroyed) return;
    this.mountGeneration += 1;
    this.switchGeneration += 1;
    this.outgoingFlushDocId = null;
    this.clearPendingRotation();
    this.watchdog.clear();
    this.canvasReady = false;
    this.initializedDocId = null;
    this.handshakeGate.reset();
    this.flushLedger.settleAll(false);
    if (params.clearQueue) {
      this.pendingMessages = [];
    }
    if (params.rotateUrlToken) {
      const freshToken = this.createSessionToken();
      this.activeToken = freshToken;
      this.urlBridgeToken = freshToken;
    }
    if (params.incrementReload) {
      this.reloadAttempt += 1;
    }
    this.setInitState("loading");
    this.emitStateChange();
    this.options.onCanvasReset?.();
  }

  private syncDocumentSwitch<TOutgoing>(input: CanvasBridgeDocumentSyncInput<TOutgoing>): void {
    const { snapshot, updateSig, dirtyAtSwitch, outgoingSnapshot, onClearOutgoingSnapshot } = input;
    const { document, outlineNodes, comments, bindings, mode, themePayload } = snapshot;
    const outgoingDocId = this.initializedDocId;

    this.initializedDocId = document.id;
    this.setLastDraft(document.id, document.contentMarkdown, document.version);
    this.lastUpdateSig = updateSig;

    if (outgoingDocId === null) {
      this.injectNow(
        toMobileCanvasInitMessage({
          document,
          theme: themePayload,
          mode,
          bindings,
          comments,
          outlineNodes,
        }),
      );
      return;
    }

    const gen = ++this.switchGeneration;
    const mountGen = this.mountGeneration;
    this.clearPendingRotation();
    const updateMessage = toMobileCanvasDocumentUpdateMessage({
      document,
      mode,
      bindings,
      comments,
      outlineNodes,
    });

    void this.runDocumentSwitchRotation({
      outgoingDocId,
      targetDocId: document.id,
      gen,
      mountGen,
      dirtyAtSwitch,
      updateMessage,
      outgoingSnapshot,
      onClearOutgoingSnapshot,
    });
  }

  private async runDocumentSwitchRotation<TOutgoing>(params: {
    readonly outgoingDocId: string;
    readonly targetDocId: string;
    readonly gen: number;
    readonly mountGen: number;
    readonly dirtyAtSwitch: boolean;
    readonly updateMessage: MobileHostToCanvasMessage;
    readonly outgoingSnapshot?: TOutgoing | undefined;
    readonly onClearOutgoingSnapshot?: ((outgoingDocId: string, expected: TOutgoing) => void) | undefined;
  }): Promise<void> {
    let flushOk = true;
    if (params.dirtyAtSwitch) {
      this.outgoingFlushDocId = params.outgoingDocId;
      try {
        flushOk = await this.flushLedger.request("session_fence_doc_switch", {
          generation: params.gen,
          documentId: params.outgoingDocId,
        });
      } finally {
        if (this.outgoingFlushDocId === params.outgoingDocId) {
          this.outgoingFlushDocId = null;
        }
      }
    }

    await this.options.onBeforeDocumentSwitch?.(params.outgoingDocId, params.targetDocId);
    if (flushOk && params.dirtyAtSwitch && params.outgoingSnapshot !== undefined) {
      params.onClearOutgoingSnapshot?.(params.outgoingDocId, params.outgoingSnapshot);
    }

    if (
      this.destroyed ||
      this.switchGeneration !== params.gen ||
      this.mountGeneration !== params.mountGen ||
      !this.canvasReady
    ) {
      return;
    }

    const nextToken = this.createSessionToken();
    this.rotationSeq += 1;
    const requestId = `rot_g${params.gen}_${this.rotationSeq}`;
    const timer = this.scheduleTimer(() => {
      if (this.pendingRotation?.requestId === requestId) {
        this.pendingRotation = null;
        this.resetSession({ incrementReload: true });
      }
    }, this.rotationTimeoutMs);

    this.pendingRotation = {
      requestId,
      nextToken,
      generation: params.gen,
      mountGeneration: params.mountGen,
      documentUpdate: params.updateMessage,
      timer,
    };
    this.options.onRecordDocReuse?.(params.outgoingDocId, params.targetDocId);
    this.injectNow({
      kind: "rotate_session_token",
      sessionToken: nextToken,
      requestId,
    });
  }

  private handleSessionTokenRotated(
    ack: Extract<MobileCanvasToHostMessage, { kind: "session_token_rotated" }>,
  ): void {
    const pending = this.pendingRotation;
    if (
      !pending ||
      pending.requestId !== ack.requestId ||
      pending.generation !== this.switchGeneration ||
      pending.mountGeneration !== this.mountGeneration ||
      this.destroyed ||
      !this.canvasReady
    ) {
      return;
    }
    this.cancelTimer(pending.timer);
    this.pendingRotation = null;
    if (!ack.ok) {
      this.resetSession({ incrementReload: true });
      return;
    }
    this.activeToken = pending.nextToken;
    this.injectNow(pending.documentUpdate, pending.nextToken);
    const queued = this.pendingMessages;
    this.pendingMessages = [];
    for (const message of queued) {
      this.injectNow(message, pending.nextToken);
    }
    this.options.getHandlers().onSessionTokenRotated?.(ack);
  }

  private handleRuntimeError(errorMessage: string): void {
    if (this.destroyed) return;
    this.clearPendingRotation();
    this.watchdog.clear();
    this.canvasReady = false;
    this.initializedDocId = null;
    this.handshakeGate.reset();
    this.flushLedger.settleAll(false);
    this.setInitState("error");
    this.emitStateChange();
    this.options.onCanvasReset?.();
    this.options.onLoadError?.(errorMessage);
  }

  private handleReady(readyDocId: string): void {
    if (this.destroyed) return;
    this.watchdog.clear();
    const snap = this.options.getDocContext();
    const plan = planCanvasHandshake({
      gate: this.handshakeGate,
      readyDocumentId: readyDocId,
      sessionToken: this.activeToken,
      init: toMobileCanvasInitMessage({
        document: snap.document,
        theme: snap.themePayload,
        mode: snap.mode,
        bindings: snap.bindings,
        comments: snap.comments,
        outlineNodes: snap.outlineNodes,
      }),
      queued: this.pendingMessages,
    });
    if (!plan.accept) return;
    if (snap.activeOrigin) {
      this.options.onPrewarmed?.(snap.activeOrigin);
    }
    this.initializedDocId = snap.document.id;
    if (!snap.isDirty || this.lastDraftDocId !== snap.document.id) {
      this.setLastDraft(snap.document.id, snap.document.contentMarkdown, snap.document.version);
    }
    this.lastUpdateSig = buildUpdateSignature(snap);
    this.pendingMessages = [];
    for (const message of [...plan.messages, ...plan.drained]) {
      this.injectNow(message);
    }
    this.canvasReady = true;
    this.setInitState("ready");
    this.emitStateChange();
    this.options.getHandlers().onReady?.(readyDocId);
  }
}
