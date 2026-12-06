import {
  evaluateScopeAccess,
  InkadeError,
  isInkadeError,
  type ApiTokenId,
  type DocumentId,
  type DocumentRecord,
  type Space,
  type SpaceId,
  type TokenScope,
  type WorkspaceId,
} from "@inkade/core";
import type { DocumentRepo, SpaceRepo, TokenRuleRepo } from "@inkade/db";
import {
  resolveCurrentPrincipalScope,
  resolvePrincipalContextFromRequest,
  type PrincipalResolverDeps,
} from "../auth/principal.ts";
import { sha256Hex } from "../auth/tokens.ts";
import { randomBase64Url } from "../lib/crypto-tokens.ts";
import { EphemeralTicketStore } from "../lib/ephemeral-ticket-store.ts";
import { sanitizeLogUrl, type ServerLogger } from "../logger.ts";
import type { Principal } from "../types.ts";
import {
  parseSyncRouteDocumentId,
  type BunWebSocketUpgradeServer,
  type SyncTicketRecord,
  type YjsSyncTicketResult,
  type YjsUpgradeAuditEvent,
} from "./yjs-protocol.ts";

const DEFAULT_SYNC_TICKET_TTL_MS = 30_000;
const DEFAULT_MAX_SYNC_TICKETS = 10_000;

export interface YjsDocumentAuthzResult {
  readonly allowed: boolean;
  readonly doc: DocumentRecord | null;
  readonly scope: TokenScope | null;
  readonly allSpaces: readonly Space[];
  readonly reason?: string | undefined;
}

export interface YjsAuthzDeps {
  readonly documentRepo: DocumentRepo;
  readonly spaceRepo: SpaceRepo;
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly principalDeps: PrincipalResolverDeps;
  readonly syncTicketTtlMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly logger?: ServerLogger | undefined;
  readonly isAllowedOrigin?: ((origin: string, req: Request) => boolean) | undefined;
  readonly onUpgradeAudit?: ((event: YjsUpgradeAuditEvent) => void | Promise<void>) | undefined;
}

function isDefaultSameOrigin(rawOrigin: string, reqUrl: URL): boolean {
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed.toLowerCase() === "null") return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return trimmed.toLowerCase() === parsed.origin.toLowerCase() && parsed.origin === reqUrl.origin;
  } catch {
    return false;
  }
}

export class YjsAuthzService {
  private readonly syncTickets: EphemeralTicketStore<SyncTicketRecord>;

  constructor(private readonly deps: YjsAuthzDeps) {
    this.syncTickets = new EphemeralTicketStore<SyncTicketRecord>({
      ttlMs: deps.syncTicketTtlMs ?? DEFAULT_SYNC_TICKET_TTL_MS,
      maxEntries: DEFAULT_MAX_SYNC_TICKETS,
      pruneThrottleMs: 60_000,
      now: deps.now,
    });
  }

  async authorizeDocumentAccess(
    principal: Principal,
    documentId: DocumentId,
    action: "read" | "write",
  ): Promise<YjsDocumentAuthzResult> {
    const scope = await resolveCurrentPrincipalScope(principal, this.deps.tokenRuleRepo);
    if (!scope) {
      return { allowed: false, doc: null, scope: null, allSpaces: [], reason: "Token is revoked or expired" };
    }
    const [doc, allSpaces] = await Promise.all([
      this.deps.documentRepo.getDocumentById(principal.workspaceId, documentId),
      this.deps.spaceRepo.listSpaces(principal.workspaceId, { includeArchived: true }),
    ]);
    if (!doc || doc.trashedAt !== null) {
      return { allowed: false, doc: null, scope, allSpaces, reason: `Document "${documentId}" not found` };
    }
    const decision = evaluateScopeAccess(
      scope,
      action,
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    );
    return { allowed: decision.allowed, doc, scope, allSpaces, reason: decision.reason };
  }

  evaluateReadAccessInMemory(
    scope: TokenScope,
    doc: DocumentRecord,
    allSpaces: readonly Pick<Space, "id" | "parentId">[],
  ): boolean {
    return evaluateScopeAccess(
      scope,
      "read",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    ).allowed;
  }

  async issueSyncTicket(principal: Principal, documentId: DocumentId): Promise<YjsSyncTicketResult> {
    const authz = await this.authorizeDocumentAccess(principal, documentId, "read");
    if (!authz.doc) {
      throw new InkadeError(
        authz.scope ? "NOT_FOUND" : "UNAUTHORIZED",
        authz.reason ?? (authz.scope ? `Document "${documentId}" not found` : "Token is revoked or expired"),
      );
    }
    if (!authz.allowed) {
      throw new InkadeError("FORBIDDEN", authz.reason ?? "Access denied");
    }
    const ticket = `ytk_${randomBase64Url(24)}`;
    const { expiresAtMs } = this.syncTickets.set(await sha256Hex(ticket), {
      workspaceId: principal.workspaceId,
      documentId,
      principal,
      tokenId: principal.kind === "token" ? principal.tokenId : null,
    });
    return { ticket, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  async revalidatePeerAccess<T extends { readonly principal: Principal; readonly documentId: DocumentId }>(
    peers: readonly T[],
    onRevoke: (peer: T) => Promise<void>,
    filterTokenId?: ApiTokenId,
  ): Promise<void> {
    for (const peer of peers) {
      if (filterTokenId !== undefined && (peer.principal.kind !== "token" || peer.principal.tokenId !== filterTokenId)) {
        continue;
      }
      const authz = await this.authorizeDocumentAccess(peer.principal, peer.documentId, "read");
      if (!authz.allowed) await onRevoke(peer);
    }
  }

  async filterAuthorizedBroadcastPeers<T extends { readonly peerId: string; readonly principal: Principal }>(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    candidates: readonly T[],
    isPeerActive: (peer: T) => boolean,
    onRevoke: (peer: T) => Promise<void>,
    onAuthorized: (peer: T) => void,
  ): Promise<void> {
    const [doc, allSpaces] = await Promise.all([
      this.deps.documentRepo.getDocumentById(workspaceId, documentId),
      this.deps.spaceRepo.listSpaces(workspaceId, { includeArchived: true }),
    ]);
    const activeDoc = doc && doc.trashedAt === null ? doc : null;
    const scopeCache = new Map<string, TokenScope | null>();

    for (const peer of candidates) {
      if (!isPeerActive(peer)) continue;
      let allowed = false;
      if (activeDoc) {
        const key = peer.principal.kind === "token" ? `token:${peer.principal.tokenId}` : `user:${peer.principal.userId}`;
        let scope = scopeCache.get(key);
        if (scope === undefined) {
          scope = await resolveCurrentPrincipalScope(peer.principal, this.deps.tokenRuleRepo);
          scopeCache.set(key, scope);
        }
        if (scope) allowed = this.evaluateReadAccessInMemory(scope, activeDoc, allSpaces);
      }
      if (!allowed) {
        await onRevoke(peer);
        continue;
      }
      if (isPeerActive(peer)) onAuthorized(peer);
    }
  }

  private logUpgradeOutcome(
    req: Request,
    url: URL,
    documentId: DocumentId,
    requestId: string,
    startMs: number,
    status: number,
    extra: { origin: string | null; principal?: Principal | undefined; peerId?: string | undefined; reason?: string | undefined },
  ): void {
    const payload = {
      requestId,
      method: req.method,
      path: url.pathname,
      url: sanitizeLogUrl(req.url),
      status,
      durationMs: Number((performance.now() - startMs).toFixed(2)),
      documentId,
      ...(extra.origin != null ? { origin: extra.origin } : {}),
      ...(extra.principal ? { principalKind: extra.principal.kind } : {}),
      ...(extra.peerId ? { peerId: extra.peerId } : {}),
      ...(extra.reason ? { reason: extra.reason } : {}),
    };
    if (status >= 400) this.deps.logger?.warn(payload, "ws upgrade rejected");
    else this.deps.logger?.info(payload, "ws upgrade");
  }

  private emitUpgradeAudit(event: YjsUpgradeAuditEvent): void {
    if (!this.deps.onUpgradeAudit) return;
    try {
      const pending = this.deps.onUpgradeAudit(event);
      if (pending && typeof pending === "object" && "catch" in pending) {
        void pending.catch((err: unknown) => {
          this.deps.logger?.warn({ err }, "WebSocket upgrade audit callback rejected");
        });
      }
    } catch (err) {
      this.deps.logger?.warn({ err }, "WebSocket upgrade audit callback threw");
    }
  }

  async handleHttpUpgrade(req: Request, server?: BunWebSocketUpgradeServer): Promise<Response | undefined> {
    if (req.method.toUpperCase() !== "GET") return undefined;
    if (req.headers.get("upgrade")?.trim().toLowerCase() !== "websocket") return undefined;
    const url = new URL(req.url);
    const documentId = parseSyncRouteDocumentId(url.pathname);
    if (!documentId) return undefined;

    const startMs = performance.now();
    const incomingId = req.headers.get("x-request-id")?.trim();
    const requestId = incomingId && incomingId.length > 0 ? incomingId : crypto.randomUUID();
    const origin = req.headers.get("origin");

    const reject = (status: number, code: string, reason: string, message: string, principal?: Principal, auditSpaceId?: SpaceId | null): Response => {
      this.logUpgradeOutcome(req, url, documentId, requestId, startMs, status, { origin, principal, reason });
      if (principal && auditSpaceId !== undefined) {
        this.emitUpgradeAudit({
          principal, documentId, spaceId: auditSpaceId, decision: "denied",
          action: "WS /api/v1/sync/:docId", resource: url.pathname,
          summary: `WS upgrade denied: ${message}`, reason: message,
        });
      }
      return new Response(JSON.stringify({ error: { code, message } }), {
        status,
        headers: { "content-type": "application/json", "x-request-id": requestId },
      });
    };

    if (origin !== null) {
      const allowed = this.deps.isAllowedOrigin ? this.deps.isAllowedOrigin(origin, req) : isDefaultSameOrigin(origin, url);
      if (!allowed) return reject(403, "FORBIDDEN", "origin_rejected", "Cross-origin WebSocket upgrade rejected");
    }
    if (url.searchParams.has("token")) {
      return reject(401, "UNAUTHORIZED", "query_token_rejected", "Bearer token in WebSocket URL query is not allowed; use a single-use sync ticket");
    }

    let principal: Principal;
    if (url.searchParams.has("ticket")) {
      const rawTicket = url.searchParams.get("ticket")?.trim() ?? "";
      if (!rawTicket) return reject(401, "UNAUTHORIZED", "empty_ticket", "Invalid or expired sync ticket");
      const ticketRecord = this.syncTickets.take(await sha256Hex(rawTicket));
      if (!ticketRecord || ticketRecord.documentId !== documentId) {
        return reject(401, "UNAUTHORIZED", ticketRecord ? "ticket_document_mismatch" : "invalid_or_expired_ticket", "Invalid, expired, or mismatched sync ticket");
      }
      principal = ticketRecord.principal;
    } else {
      try {
        principal = (await resolvePrincipalContextFromRequest(req, this.deps.principalDeps)).principal;
      } catch (error) {
        return reject(401, "UNAUTHORIZED", "unauthorized", isInkadeError(error) ? error.message : "Unauthorized");
      }
    }

    const authz = await this.authorizeDocumentAccess(principal, documentId, "read");
    if (!authz.doc) {
      return reject(
        authz.scope ? 404 : 401,
        authz.scope ? "NOT_FOUND" : "UNAUTHORIZED",
        authz.scope ? "document_not_found" : "token_revoked_or_expired",
        authz.reason ?? "Document not found",
        principal,
        authz.scope ? undefined : null,
      );
    }
    if (!authz.allowed) {
      return reject(403, "FORBIDDEN", "scope_forbidden", authz.reason ?? "Access denied", principal, authz.doc.spaceId);
    }
    if (!server) {
      return reject(426, "UPGRADE_REQUIRED", "upgrade_required", "WebSocket upgrade server is required for /api/v1/sync/:docId", principal);
    }

    const peerId = `peer_${crypto.randomUUID()}`;
    if (!server.upgrade(req, { data: { peerId, documentId, principal } })) {
      this.logUpgradeOutcome(req, url, documentId, requestId, startMs, 400, { origin, principal, reason: "upgrade_failed" });
      return new Response("WebSocket upgrade failed", { status: 400, headers: { "x-request-id": requestId } });
    }

    this.logUpgradeOutcome(req, url, documentId, requestId, startMs, 101, { origin, principal, peerId });
    this.emitUpgradeAudit({
      principal, documentId, spaceId: authz.doc.spaceId, decision: "allowed",
      action: "WS /api/v1/sync/:docId", resource: url.pathname, summary: `WS /api/v1/sync/${documentId} -> 101`,
    });
    return undefined;
  }
}
