"use client";

import * as React from "react";
import { cn } from "../lib/utils.ts";

export type LiveRegionPoliteness = "polite" | "assertive";

export interface LiveRegionProps {
  readonly message: string;
  readonly politeness?: LiveRegionPoliteness | undefined;
  readonly announcementKey?: number | string | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

export interface UseLiveAnnounceResult {
  readonly message: string;
  readonly politeness: LiveRegionPoliteness;
  readonly seq: number;
  readonly announce: (nextMessage: string, nextPoliteness?: LiveRegionPoliteness) => void;
  readonly clear: () => void;
}

/**
 * Visually hidden ARIA live region for announcing transient keyboard or state changes.
 * Keying the inner text node lets screen readers re-announce identical consecutive messages.
 */
export function LiveRegion({
  message,
  politeness = "polite",
  announcementKey,
  className,
  testId,
}: LiveRegionProps): React.ReactElement {
  return (
    <span
      aria-atomic="true"
      aria-live={politeness}
      className={cn("sr-only", className)}
      data-slot="live-region"
      data-testid={testId}
      role={politeness === "assertive" ? "alert" : "status"}
    >
      <span key={announcementKey}>{message}</span>
    </span>
  );
}

/** Manages polite/assertive announcements paired with `<LiveRegion />`. */
export function useLiveAnnounce(): UseLiveAnnounceResult {
  const [state, setState] = React.useState<{
    readonly message: string;
    readonly politeness: LiveRegionPoliteness;
    readonly seq: number;
  }>({
    message: "",
    politeness: "polite",
    seq: 0,
  });

  const announce = React.useCallback(
    (nextMessage: string, nextPoliteness: LiveRegionPoliteness = "polite"): void => {
      setState((prev) => ({
        message: nextMessage,
        politeness: nextPoliteness,
        seq: prev.seq + 1,
      }));
    },
    [],
  );

  const clear = React.useCallback((): void => {
    setState((prev) =>
      prev.message === "" ? prev : { message: "", politeness: "polite", seq: prev.seq + 1 },
    );
  }, []);

  return {
    message: state.message,
    politeness: state.politeness,
    seq: state.seq,
    announce,
    clear,
  };
}
