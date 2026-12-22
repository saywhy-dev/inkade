import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import type { ReaderRailTab } from "./ReaderSideRail.tsx";

interface ReaderOverlayChromeParams {
  readonly open: boolean;
  readonly onTopClipChange?: ((px: number) => void) | undefined;
}

export interface ReaderOverlayChrome {
  readonly prefsOpen: boolean;
  readonly setPrefsOpen: Dispatch<SetStateAction<boolean>>;
  readonly railOpen: boolean;
  readonly setRailOpen: Dispatch<SetStateAction<boolean>>;
  readonly railTab: ReaderRailTab;
  readonly setRailTab: Dispatch<SetStateAction<ReaderRailTab>>;
  readonly zenMode: boolean;
  readonly setZenMode: Dispatch<SetStateAction<boolean>>;
  readonly zenHovered: boolean;
  readonly setZenHovered: Dispatch<SetStateAction<boolean>>;
  readonly isDesktopWide: boolean;
  readonly progressBarRef: RefObject<HTMLDivElement | null>;
  readonly stickyTitleRef: RefObject<HTMLSpanElement | null>;
  readonly closePrefs: () => void;
}

export function useReaderOverlayChrome({
  open,
  onTopClipChange,
}: ReaderOverlayChromeParams): ReaderOverlayChrome {
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [railTab, setRailTab] = useState<ReaderRailTab>("toc");
  const [zenMode, setZenMode] = useState(false);
  const [zenHovered, setZenHovered] = useState(false);
  const [isDesktopWide, setIsDesktopWide] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1280 : true,
  );
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const stickyTitleRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let prevWide = window.innerWidth >= 1280;
    const onResize = () => {
      const nextWide = window.innerWidth >= 1280;
      setIsDesktopWide(nextWide);
      // Auto-collapse the side rail into a closed toggleable drawer when shrinking below 1280px.
      if (prevWide && !nextWide) {
        setRailOpen(false);
      }
      prevWide = nextWide;
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    const headerVisible = open && (!zenMode || zenHovered);
    onTopClipChange?.(headerVisible ? 52 : 0);
  }, [onTopClipChange, open, zenHovered, zenMode]);

  const closePrefs = useCallback(() => setPrefsOpen(false), []);

  return {
    prefsOpen,
    setPrefsOpen,
    railOpen,
    setRailOpen,
    railTab,
    setRailTab,
    zenMode,
    setZenMode,
    zenHovered,
    setZenHovered,
    isDesktopWide,
    progressBarRef,
    stickyTitleRef,
    closePrefs,
  };
}
