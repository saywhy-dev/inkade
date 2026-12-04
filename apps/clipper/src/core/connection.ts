import {
  todayLocalDateString,
  type ClipLookupResult,
  type OutlineNode,
  type ScopeEffectiveSummary,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { createInkadeClient, type FetchLike, type InkadeClient } from "@inkade/sdk";

export interface ClipperConnectionInfo {
  readonly tokenName: string;
  readonly principalKind: "token" | "user";
  readonly scopeSummary: ScopeEffectiveSummary;
  readonly visibleSpaces: readonly Space[];
  readonly defaultSpaceId: SpaceId | "";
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
 * Appends a clipped document reference to Today's Daily outline without overwriting existing nodes.
 */
export async function appendClipToDaily(
  client: InkadeClient,
  input: {
    readonly title: string;
    readonly url: string;
    readonly documentId: string;
    readonly customMarkdown?: string | undefined;
    readonly date?: string | undefined;
  },
): Promise<OutlineNode> {
  const dateStr = input.date ?? todayLocalDateString();
  const daily = await client.documents.getDaily(dateStr);
  const contentMarkdown =
    input.customMarkdown?.trim() ||
    `- [[${input.title}]] ([source](${input.url})) #clip`;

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
  } catch {
    return undefined;
  }
}
