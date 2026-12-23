import { todayLocalDateString } from "@inkade/core/pure";
import type {
  AuditPrincipalKind,
  ClipLookupResult,
  OutlineNode,
  OutlineNodeId,
  ScopeEffectiveSummary,
  Space,
  SpaceId,
} from "@inkade/core";
import { createInkadeClient, type FetchLike, type InkadeClient } from "@inkade/sdk";
import { formatRedactedDiagnostic } from "../shared/webext.ts";
import {
  createClipperOutlineNodeId,
  hasSyncPushSupport,
  pushSingleSyncMutation,
  resolveDailyNodeFromSyncResult,
} from "./sync-protocol.ts";

export interface ClipperConnectionInfo {
  readonly tokenName: string;
  readonly principalKind: AuditPrincipalKind;
  readonly scopeSummary: ScopeEffectiveSummary;
  readonly visibleSpaces: readonly Space[];
  readonly defaultSpaceId: SpaceId | "";
  readonly workspaceId: string;
  readonly userId: string | null;
  readonly tokenId: string | null;
}

export function createClipperSdkClient(config: {
  readonly serverUrl: string;
  readonly token: string;
  readonly fetch?: FetchLike | typeof fetch | undefined;
}): InkadeClient {
  return createInkadeClient({
    baseUrl: config.serverUrl,
    token: config.token,
    ...(config.fetch ? { fetch: config.fetch } : {}),
  });
}

export async function resolveClipperConnection(
  client: InkadeClient,
): Promise<ClipperConnectionInfo> {
  const whoami = await client.auth.whoami();
  const visibleSpaces = whoami.visibleSpaces;
  const activeSpaces = visibleSpaces.filter((space) => space.archivedAt === null);
  const inbox =
    activeSpaces.find((space) => space.slug === "inbox") ??
    activeSpaces[0] ??
    visibleSpaces[0];

  return {
    tokenName: whoami.tokenName,
    principalKind: whoami.principalKind,
    scopeSummary: whoami.effectiveSummary,
    visibleSpaces,
    defaultSpaceId: inbox?.id ?? "",
    workspaceId: whoami.workspaceId,
    userId: whoami.userId,
    tokenId: whoami.tokenId,
  };
}

export async function resolveTargetSpaceId(
  client: InkadeClient,
  preferredSpaceId: SpaceId | undefined,
): Promise<SpaceId> {
  if (preferredSpaceId) {
    return preferredSpaceId;
  }
  const connection = await resolveClipperConnection(client);
  if (!connection.defaultSpaceId) {
    throw new Error("No visible target Space available for this token");
  }
  return connection.defaultSpaceId;
}

export async function lookupClipState(
  client: InkadeClient,
  pageUrl: string,
): Promise<ClipLookupResult> {
  return client.clips.lookup(pageUrl);
}

/**
 * Appends a clipped document reference to Today's Daily outline via `/api/v1/sync/push`
 * (`daily.append` with deterministic `nod_<ulid>` IDs) so retries are 100% idempotent,
 * falling back to legacy REST calls when `client.sync` isn't mocked.
 */
export async function appendClipToDaily(
  client: InkadeClient,
  input: {
    readonly title: string;
    readonly url: string;
    readonly customMarkdown?: string | undefined;
    readonly date?: string | undefined;
    readonly nodeId?: OutlineNodeId | undefined;
    readonly mutationId?: string | undefined;
    readonly clientId?: string | undefined;
    readonly clientSeq?: number | undefined;
  },
): Promise<OutlineNode> {
  const dateStr = input.date ?? todayLocalDateString();
  const nodeId = input.nodeId ?? createClipperOutlineNodeId();
  const contentMarkdown =
    input.customMarkdown?.trim() ||
    `- [[${input.title}]] ([source](${input.url})) #clip`;

  if (hasSyncPushSupport(client)) {
    const pushed = await pushSingleSyncMutation(client, {
      mutationId: input.mutationId,
      clientId: input.clientId,
      clientSeq: input.clientSeq,
      op: {
        op: "daily.append",
        entityId: `daily:${dateStr}`,
        date: dateStr,
        nodeId,
        input: { contentMarkdown },
      },
      metaForRetry: {
        entityId: nodeId,
        nodeId,
        dailyDate: dateStr,
      },
    });
    return resolveDailyNodeFromSyncResult(pushed.result, {
      nodeId,
      date: dateStr,
      contentMarkdown,
    });
  }

  const daily = await client.documents.getDaily(dateStr);
  return client.outlineNodes.create({
    documentId: daily.document.id,
    contentMarkdown,
  });
}

/**
 * Daily append variant for clips whose Daily Space may sit outside the token scope:
 * a failure must never fail the clip itself.
 */
export async function appendClipToDailySafely(
  client: InkadeClient,
  input: Parameters<typeof appendClipToDaily>[1],
): Promise<OutlineNode | undefined> {
  try {
    return await appendClipToDaily(client, input);
  } catch (err) {
    // Daily append is optional and can be rejected when Daily is outside the token scope.
    // Keep the clip successful, but record the diagnostic instead of silently dropping it.
    console.warn(
      "[Inkade Clipper] Daily append failed; clip was saved without a daily entry:",
      formatRedactedDiagnostic(err),
    );
    return undefined;
  }
}
