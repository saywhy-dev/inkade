import type { InboxTabPref } from "@inkade/core";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";

export interface ShareTargetParams {
  readonly title?: string | undefined;
  readonly text?: string | undefined;
  readonly url?: string | undefined;
}

export type InboxFilterTab = InboxTabPref;

export interface InboxViewUrlState {
  readonly tab?: InboxFilterTab | undefined;
  readonly q?: string | undefined;
  readonly item?: string | undefined;
  readonly filter?: string | undefined;
}

export interface InboxViewProps {
  readonly shareTarget?: ShareTargetParams | undefined;
  readonly readonly?: boolean | undefined;
  readonly initialTab?: InboxFilterTab | undefined;
  readonly initialQuery?: string | undefined;
  readonly initialItemId?: string | undefined;
  readonly urlState?: InboxViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<InboxViewUrlState>) => void) | undefined;
  readonly onClearShareTarget?: (() => void) | undefined;
}

export type UnifiedInboxItem = UnifiedInboxEntry;
