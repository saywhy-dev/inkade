import type { ExtractedArticle, ExtractedHighlightAnchor } from "@inkade/clipper-core/utils";
import type { DocumentId, SpaceId } from "@inkade/core";
import type { MutableRefObject } from "react";
import type { OutboundConfirmPayload } from "../popup/OutboundConfirmDialog.tsx";
import type { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { normalizeSidePanelUrl, resolveSidePanelScopeKey } from "./sidepanel-draft-isolation.ts";

export interface SidePanelOutboundConfirmPayload extends OutboundConfirmPayload {
  readonly contextKey: string;
  readonly scopeKey: string;
  readonly includeFullPage: boolean;
  readonly selectedText: string;
  readonly fullText: string;
  readonly target: string;
  readonly preset: string;
  readonly targetUrl: string;
  readonly targetTitle: string;
  readonly spaceId: SpaceId | undefined;
  readonly tags: readonly string[];
  readonly extracted: ExtractedArticle | null;
  readonly selection: ExtractedHighlightAnchor | null;
  readonly existingDocumentId: DocumentId | undefined;
  readonly appendToDaily: boolean;
  readonly offline: boolean;
  readonly serverUrl: string;
  readonly token: string;
}

export function readContextKey(ref?: MutableRefObject<string>): string {
  return ref ? ref.current : "";
}

export function readLiveContextKey(
  ref: MutableRefObject<string> | undefined,
  state: ReturnType<typeof useSidePanelStore.getState>,
): string {
  if (ref) return ref.current;
  const tabId = state.activeTab?.id;
  let rawUrl = "";
  if (state.extracted?.url) {
    rawUrl = state.extracted.url;
  } else if (state.activeTab?.url) {
    rawUrl = state.activeTab.url;
  }
  return `${tabId === undefined ? "none" : String(tabId)}|${normalizeSidePanelUrl(rawUrl)}`;
}

export function readLiveScopeKey(
  ref: MutableRefObject<string> | undefined,
  serverUrl: string,
  token: string,
): string {
  const fromSettings = resolveSidePanelScopeKey(serverUrl, token);
  if (serverUrl.trim() || token.trim()) {
    return fromSettings;
  }
  if (ref?.current) return ref.current;
  return fromSettings;
}

export function isBrowserOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

export function buildHandoffContextText(input: {
  readonly prompt: string;
  readonly url: string;
  readonly title: string;
  readonly quote?: string | undefined;
  readonly includeFullPage?: boolean | undefined;
  readonly fullPageMarkdown?: string | undefined;
}): string {
  const parts: string[] = [];
  if (input.prompt.trim()) parts.push(input.prompt.trim());
  if (input.title || input.url) {
    parts.push(`Source: ${input.title ? `${input.title} (${input.url})` : input.url}`);
  }
  if (input.quote?.trim()) {
    parts.push(`> ${input.quote.trim().replace(/\n/g, "\n> ")}`);
  }
  if (input.includeFullPage && input.fullPageMarkdown?.trim()) {
    parts.push(input.fullPageMarkdown.trim());
  }
  return parts.join("\n\n");
}
