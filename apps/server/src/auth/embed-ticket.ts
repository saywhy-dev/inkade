import { randomBase64Url } from "../lib/crypto-tokens.ts";
import { EphemeralTicketStore } from "../lib/ephemeral-ticket-store.ts";
import { sha256Hex } from "./tokens.ts";
import type { Principal } from "../types.ts";

export const DEFAULT_EMBED_TICKET_TTL_MS = 60_000;
export const DEFAULT_EMBED_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
export const DEFAULT_MAX_EMBED_TICKETS = 10_000;
export const DEFAULT_MAX_EMBED_SESSIONS = 10_000;
const PRUNE_THROTTLE_MS = 60_000;

interface TicketEntry {
  readonly principal: Principal;
  readonly embedSessionId: string;
}

interface SessionEntry {
  readonly principal: Principal;
  readonly embedSessionId: string;
}

interface SessionRegistryEntry {
  readonly state: "issued" | "active";
  readonly principal: Principal;
  readonly ticketHash?: string | undefined;
  readonly sessionHash?: string | undefined;
}

export interface EmbedTicketManagerOptions {
  readonly ticketTtlMs?: number | undefined;
  readonly sessionTtlMs?: number | undefined;
  readonly maxTickets?: number | undefined;
  readonly maxSessions?: number | undefined;
  readonly now?: (() => number) | undefined;
}

/**
 * In-memory manager for single-use 60s embed tickets and short-lived embed bearer sessions.
 * Both tickets and issued session tokens preserve the exact issuing Principal and AgentScope.
 */
export class EmbedTicketManager {
  private readonly tickets: EphemeralTicketStore<TicketEntry>;
  private readonly sessions: EphemeralTicketStore<SessionEntry>;
  private readonly sessionsById: EphemeralTicketStore<SessionRegistryEntry>;
  private readonly ticketTtlMs: number;
  private readonly sessionTtlMs: number;

  constructor(options: EmbedTicketManagerOptions = {}) {
    this.ticketTtlMs = options.ticketTtlMs ?? DEFAULT_EMBED_TICKET_TTL_MS;
    this.sessionTtlMs = options.sessionTtlMs ?? DEFAULT_EMBED_SESSION_TTL_MS;
    const maxTickets = Math.max(1, options.maxTickets ?? DEFAULT_MAX_EMBED_TICKETS);
    const maxSessions = Math.max(1, options.maxSessions ?? DEFAULT_MAX_EMBED_SESSIONS);

    this.sessionsById = new EphemeralTicketStore<SessionRegistryEntry>({
      ttlMs: Math.max(this.ticketTtlMs, this.sessionTtlMs),
      maxEntries: maxSessions + maxTickets,
      pruneThrottleMs: PRUNE_THROTTLE_MS,
      now: options.now,
      onEvict: (_id, reg, reason) => {
        if (reason === "expired") {
          if (reg.ticketHash) this.tickets.delete(reg.ticketHash);
          if (reg.sessionHash) this.sessions.delete(reg.sessionHash);
        }
      },
    });
    this.tickets = new EphemeralTicketStore<TicketEntry>({
      ttlMs: this.ticketTtlMs,
      maxEntries: maxTickets,
      pruneThrottleMs: PRUNE_THROTTLE_MS,
      now: options.now,
      onEvict: (_hash, entry) => {
        const reg = this.sessionsById.get(entry.embedSessionId);
        if (reg?.state === "issued") {
          this.sessionsById.delete(entry.embedSessionId);
        }
      },
    });
    this.sessions = new EphemeralTicketStore<SessionEntry>({
      ttlMs: this.sessionTtlMs,
      maxEntries: maxSessions,
      pruneThrottleMs: PRUNE_THROTTLE_MS,
      now: options.now,
      onEvict: (_hash, entry) => {
        this.sessionsById.delete(entry.embedSessionId);
      },
    });
  }

  get activeTicketCount(): number {
    return this.tickets.size;
  }

  get activeSessionCount(): number {
    return this.sessions.size;
  }

  async issueTicket(principal: Principal): Promise<{
    readonly ticket: string;
    readonly expiresAt: string;
    readonly ttlSeconds: number;
    readonly embedSessionId: string;
  }> {
    const ticket = `etk_${randomBase64Url(24)}`;
    const embedSessionId = `esid_${randomBase64Url(18)}`;
    const hash = await sha256Hex(ticket);
    const { expiresAtMs } = this.tickets.set(hash, {
      principal,
      embedSessionId,
    });
    this.sessionsById.set(
      embedSessionId,
      {
        state: "issued",
        principal,
        ticketHash: hash,
      },
      this.ticketTtlMs,
    );
    return {
      ticket,
      expiresAt: new Date(expiresAtMs).toISOString(),
      ttlSeconds: Math.max(1, Math.round(this.ticketTtlMs / 1000)),
      embedSessionId,
    };
  }

  async exchangeTicket(ticket: string): Promise<{
    readonly accessToken: string;
    readonly expiresAt: string;
    readonly expiresInSeconds: number;
    readonly embedSessionId: string;
  } | null> {
    const trimmed = ticket.trim();
    if (!trimmed.startsWith("etk_")) {
      return null;
    }
    const hash = await sha256Hex(trimmed);
    const entry = this.tickets.take(hash);
    if (!entry) {
      return null;
    }

    const accessToken = `ink_emb_${randomBase64Url(24)}`;
    const sessionHash = await sha256Hex(accessToken);
    const { expiresAtMs } = this.sessions.set(sessionHash, {
      principal: entry.principal,
      embedSessionId: entry.embedSessionId,
    });
    this.sessionsById.set(
      entry.embedSessionId,
      {
        state: "active",
        principal: entry.principal,
        sessionHash,
      },
      this.sessionTtlMs,
    );
    return {
      accessToken,
      expiresAt: new Date(expiresAtMs).toISOString(),
      expiresInSeconds: Math.max(1, Math.round(this.sessionTtlMs / 1000)),
      embedSessionId: entry.embedSessionId,
    };
  }

  async resolveSessionDetails(
    rawToken: string,
  ): Promise<{ readonly principal: Principal; readonly embedSessionId: string } | null> {
    if (!rawToken.startsWith("ink_emb_")) {
      return null;
    }
    const hash = await sha256Hex(rawToken);
    const session = this.sessions.get(hash, { touchLru: true });
    if (!session) {
      return null;
    }
    return { principal: session.principal, embedSessionId: session.embedSessionId };
  }

  async resolveSessionToken(rawToken: string): Promise<Principal | null> {
    const details = await this.resolveSessionDetails(rawToken);
    return details?.principal ?? null;
  }

  resolveSessionById(embedSessionId: string): {
    readonly embedSessionId: string;
    readonly principal: Principal;
    readonly state: "issued" | "active";
  } | null {
    const trimmed = embedSessionId.trim();
    if (!trimmed.startsWith("esid_")) {
      return null;
    }
    const entry = this.sessionsById.get(trimmed);
    if (!entry) {
      return null;
    }
    return {
      embedSessionId: trimmed,
      principal: entry.principal,
      state: entry.state,
    };
  }
}
