"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { InkadeIconPackScopeContext } from "../lib/overlay-scope-core.tsx";
import { IconPackContext } from "./context.tsx";
import type {
  InkadeIconContextValue,
  InkadeIconPack,
  InkadeIconPackId,
} from "./icon-types.ts";
import { solarLinearPack } from "./packs/solar-linear.ts";

const packCache = new Map<InkadeIconPackId, InkadeIconPack>([
  ["solar-linear", solarLinearPack],
]);

const pendingLoads = new Map<InkadeIconPackId, Promise<InkadeIconPack>>();

async function importIconPackModule(packId: InkadeIconPackId): Promise<InkadeIconPack> {
  switch (packId) {
    case "solar-linear":
      return solarLinearPack;
    case "solar-duotone": {
      const mod = await import("./packs/solar-duotone.ts");
      return mod.solarDuotonePack;
    }
    case "lucide": {
      const mod = await import("./packs/lucide.ts");
      return mod.lucidePack;
    }
    case "phosphor": {
      const mod = await import("./packs/phosphor.ts");
      return mod.phosphorPack;
    }
    case "pixel": {
      const mod = await import("./packs/pixel.ts");
      return mod.pixelPack;
    }
  }
}

export function getLoadedIconPack(packId: InkadeIconPackId): InkadeIconPack | undefined {
  return packCache.get(packId);
}

export function loadIconPack(packId: InkadeIconPackId): Promise<InkadeIconPack> {
  const cached = packCache.get(packId);
  if (cached) {
    return Promise.resolve(cached);
  }
  const existing = pendingLoads.get(packId);
  if (existing) {
    return existing;
  }
  const promise = importIconPackModule(packId)
    .then((pack) => {
      packCache.set(packId, pack);
      pendingLoads.delete(packId);
      return pack;
    })
    .catch((error: unknown) => {
      pendingLoads.delete(packId);
      throw error;
    });
  pendingLoads.set(packId, promise);
  return promise;
}

export function preloadIconPack(packId: InkadeIconPackId): void {
  if (packCache.has(packId) || pendingLoads.has(packId)) {
    return;
  }
  void loadIconPack(packId).catch(() => {
    // Preloading is best-effort; active selection will retry if needed.
  });
}

export interface IconPackProviderProps {
  readonly packId: InkadeIconPackId;
  readonly children: React.ReactNode;
  /** Optional synchronous pack override for deterministic unit tests. */
  readonly initialPack?: InkadeIconPack | undefined;
}

/**
 * Provides runtime icon-pack switching with keep-previous transitions:
 * when switching to an uncached lazy pack, icons stay rendered in the previous
 * pack until the target chunk resolves, preventing blank flashes or layout shifts.
 */
export function IconPackProvider({
  packId,
  children,
  initialPack,
}: IconPackProviderProps): React.ReactElement {
  const [activePack, setActivePack] = useState<InkadeIconPack>(() => {
    if (initialPack && initialPack.id === packId) {
      return initialPack;
    }
    return packCache.get(packId) ?? solarLinearPack;
  });
  const requestSeqRef = useRef(0);

  const immediatePack =
    initialPack && initialPack.id === packId
      ? initialPack
      : packCache.get(packId);

  useEffect(() => {
    if (immediatePack) {
      setActivePack((current) => (current === immediatePack ? current : immediatePack));
      return;
    }
    const seq = ++requestSeqRef.current;
    let cancelled = false;
    void loadIconPack(packId)
      .then((loaded) => {
        if (!cancelled && requestSeqRef.current === seq) {
          setActivePack(loaded);
        }
      })
      .catch(() => {
        // Keep the currently loaded pack on transient network errors.
      });
    return () => {
      cancelled = true;
    };
  }, [packId, immediatePack]);

  const resolvedPack = immediatePack ?? activePack;
  const isLoading = resolvedPack.id !== packId;

  const contextValue = useMemo<InkadeIconContextValue>(
    () => ({
      packId: resolvedPack.id,
      pack: resolvedPack,
      isLoading,
    }),
    [resolvedPack, isLoading],
  );

  return (
    <IconPackContext.Provider value={contextValue}>
      <InkadeIconPackScopeContext value={contextValue.packId}>
        {children}
      </InkadeIconPackScopeContext>
    </IconPackContext.Provider>
  );
}
