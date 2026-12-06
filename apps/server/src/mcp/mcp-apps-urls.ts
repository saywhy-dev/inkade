import { documentIdSchema, InkadeError } from "@inkade/core";
import { z } from "zod";

export const MCP_APPS_READY_TIMEOUT_MS = 10_000;

export const SHOW_INKADE_VIEW_TARGETS = [
  "daily",
  "document",
  "tasks",
  "diff",
  "inbox",
] as const;

export type ShowInkadeViewTarget = (typeof SHOW_INKADE_VIEW_TARGETS)[number];

export const showInkadeViewInputShape = {
  target: z.enum(SHOW_INKADE_VIEW_TARGETS),
  documentId: documentIdSchema.optional(),
  headingSlug: z.string().trim().min(1).max(200).optional(),
  fromVersion: z.number().int().positive().optional(),
  toVersion: z.number().int().positive().optional(),
};

export const showInkadeViewInputSchema = z.object(showInkadeViewInputShape);
export type ShowInkadeViewInput = z.infer<typeof showInkadeViewInputSchema>;

/**
 * Builds the CSP `frameDomains` allowlist for MCP Apps hosts, including loopback siblings
 * (`127.0.0.1` <-> `localhost`) when running locally.
 */
export function buildMcpAppsFrameDomains(baseUrl: string): readonly string[] {
  const domains = new Set<string>();
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      domains.add(parsed.origin);
      const portSuffix = parsed.port ? `:${parsed.port}` : "";
      if (parsed.hostname === "127.0.0.1") {
        domains.add(`${parsed.protocol}//localhost${portSuffix}`);
      } else if (parsed.hostname === "localhost") {
        domains.add(`${parsed.protocol}//127.0.0.1${portSuffix}`);
      }
    }
  } catch {
    domains.add("http://127.0.0.1:4311");
    domains.add("http://localhost:4311");
  }
  return [...domains];
}

export interface BuildMcpAppsUiMetaOptions {
  readonly baseUrl: string;
  readonly resourceUri?: string | undefined;
  readonly embedUrl?: string | undefined;
  readonly browserUrl?: string | undefined;
  readonly target?: ShowInkadeViewTarget | undefined;
  readonly expiresAt?: string | undefined;
  readonly embedSessionId?: string | undefined;
}

/**
 * Produces `_meta` adhering to both MCP Apps (`_meta.ui.csp.frameDomains`) and OpenAI Apps
 * (`_meta["openai/ui"].permissions.loopbackNetwork`) conventions.
 */
export function buildMcpAppsUiMeta(options: BuildMcpAppsUiMetaOptions): Record<string, unknown> {
  const frameDomains = buildMcpAppsFrameDomains(options.baseUrl);
  return {
    ui: {
      ...(options.resourceUri ? { resourceUri: options.resourceUri } : {}),
      csp: {
        frameDomains,
        connectDomains: frameDomains,
      },
      prefersBorder: true,
    },
    "openai/ui": {
      permissions: {
        loopbackNetwork: true,
      },
      ...(options.resourceUri ? { outputTemplate: options.resourceUri } : {}),
      widgetAccessible: true,
    },
    ...(options.embedUrl ? { embedUrl: options.embedUrl } : {}),
    ...(options.browserUrl ? { browserUrl: options.browserUrl } : {}),
    ...(options.target ? { target: options.target } : {}),
    ...(options.expiresAt ? { expiresAt: options.expiresAt } : {}),
    ...(options.embedSessionId ? { embedSessionId: options.embedSessionId } : {}),
  };
}

export interface ResolvedInkadeViewTarget {
  readonly routePath: string;
  readonly queryParams: Readonly<Record<string, string>>;
  readonly label: string;
}

export function resolveInkadeViewRoute(input: ShowInkadeViewInput): ResolvedInkadeViewTarget {
  switch (input.target) {
    case "daily":
      return { routePath: "/daily", queryParams: {}, label: "Daily Outline" };
    case "tasks":
      return { routePath: "/tasks", queryParams: {}, label: "Tasks" };
    case "inbox":
      return { routePath: "/inbox", queryParams: {}, label: "Inbox" };
    case "document": {
      if (!input.documentId) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          'Target "document" requires a non-empty documentId',
        );
      }
      const queryParams: Record<string, string> = {};
      if (input.headingSlug) {
        queryParams.heading = input.headingSlug;
      }
      return {
        routePath: `/docs/${encodeURIComponent(input.documentId)}`,
        queryParams,
        label: "Document",
      };
    }
    case "diff": {
      if (!input.documentId) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          'Target "diff" requires a non-empty documentId',
        );
      }
      const queryParams: Record<string, string> = { view: "diff" };
      if (input.headingSlug) {
        queryParams.heading = input.headingSlug;
      }
      if (input.fromVersion !== undefined) {
        queryParams.fromVersion = String(input.fromVersion);
      }
      if (input.toVersion !== undefined) {
        queryParams.toVersion = String(input.toVersion);
      }
      return {
        routePath: `/docs/${encodeURIComponent(input.documentId)}`,
        queryParams,
        label: "Revision Diff",
      };
    }
    default: {
      const _exhaustive: never = input.target;
      return _exhaustive;
    }
  }
}

export function buildInkadeViewUrls(options: {
  readonly baseUrl: string;
  readonly routePath: string;
  readonly queryParams?: Readonly<Record<string, string>> | undefined;
  readonly embedTicket: string;
}): {
  readonly embedUrl: string;
  readonly browserUrl: string;
  readonly expectedOrigin: string;
} {
  const cleanBase = options.baseUrl.replace(/\/+$/, "");
  const browserUrlObj = new URL(`${cleanBase}${options.routePath}`);
  for (const [key, val] of Object.entries(options.queryParams ?? {})) {
    browserUrlObj.searchParams.set(key, val);
  }

  const embedUrlObj = new URL(browserUrlObj.toString());
  embedUrlObj.searchParams.set("embed", "1");
  embedUrlObj.searchParams.set("chrome", "minimal");
  embedUrlObj.searchParams.set("embedTicket", options.embedTicket);

  return {
    embedUrl: embedUrlObj.toString(),
    browserUrl: browserUrlObj.toString(),
    expectedOrigin: embedUrlObj.origin,
  };
}
