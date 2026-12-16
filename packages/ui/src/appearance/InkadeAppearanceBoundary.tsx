"use client";

import type React from "react";
import { useMemo } from "react";
import { createInkadeSkin, InkadeSkinBoundary } from "../control-ui/skin.tsx";
import type { InkadeSkinId } from "../control-ui/skin-ids.ts";
import {
  DEFAULT_INKADE_ICON_PACK_PREFERENCE,
  resolveEffectiveIconPackId,
} from "../icons/icon-packs-meta.ts";
import type { InkadeIconPackPreference } from "../icons/icon-types.ts";
import { IconPackProvider } from "../icons/packs.tsx";

export interface InkadeAppearanceBoundaryProps {
  readonly skinId: InkadeSkinId;
  readonly iconPackPreference?: InkadeIconPackPreference | undefined;
  readonly previewSkinId?: InkadeSkinId | null | undefined;
  readonly previewIconPackPreference?: InkadeIconPackPreference | null | undefined;
  readonly skinMenuOpen?: boolean | undefined;
  readonly children: React.ReactNode;
}

/**
 * Unified multi-surface appearance boundary combining Inkade's Control UI skin scope
 * and lazy semantic icon-pack switching (with automatic skin->icon-pack pairing and
 * live hover preview support) for Web, Desktop, and Browser Extension pages.
 */
export function InkadeAppearanceBoundary({
  skinId,
  iconPackPreference = DEFAULT_INKADE_ICON_PACK_PREFERENCE,
  previewSkinId,
  previewIconPackPreference,
  skinMenuOpen = false,
  children,
}: InkadeAppearanceBoundaryProps): React.ReactElement {
  const effectiveSkinId = previewSkinId ?? skinId;
  const effectiveIconPref = previewIconPackPreference ?? iconPackPreference;
  const resolvedIconPackId = resolveEffectiveIconPackId(effectiveIconPref, effectiveSkinId);
  const skin = useMemo(() => createInkadeSkin({ id: effectiveSkinId }), [effectiveSkinId]);

  return (
    <IconPackProvider packId={resolvedIconPackId}>
      <div className="contents" data-skin-menu-open={skinMenuOpen ? "true" : undefined}>
        <InkadeSkinBoundary skin={skin}>{children}</InkadeSkinBoundary>
      </div>
    </IconPackProvider>
  );
}
