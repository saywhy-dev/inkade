import type { ThreadBindingId } from "@inkade/core";
import type { ThreadsAskView } from "./thread-projections.ts";

export type ThreadsViewMode = "status" | "conflicts";

export interface ThreadsViewUrlState {
  readonly mode?: ThreadsViewMode | undefined;
  readonly host?: string | undefined;
  readonly q?: string | undefined;
  readonly selectedId?: ThreadBindingId | undefined;
  readonly askView?: ThreadsAskView | undefined;
}

export interface ThreadsViewProps {
  readonly readonly?: boolean | undefined;
  readonly urlState?: ThreadsViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<ThreadsViewUrlState>) => void) | undefined;
}
