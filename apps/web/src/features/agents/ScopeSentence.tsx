"use client";

import type { Space, TokenScope } from "@inkade/core";
import { getDocumentKindLabelMap } from "@inkade/editor/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import type React from "react";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import { getPermissionLabels } from "../shared/scope-labels.ts";

type ScopeSentenceInput = Pick<
  TokenScope,
  | "permission"
  | "spaceIds"
  | "includeDescendants"
  | "allowedKinds"
  | "tagAllowlist"
  | "denyHardDelete"
>;

export interface ScopeSentenceProps {
  readonly className?: string;
  readonly scope: ScopeSentenceInput;
  readonly spaces: readonly Space[];
}

export function formatScopeSentence(
  scope: ScopeSentenceInput,
  spaces: readonly Space[],
  t: SharedI18nTranslateFn,
): string {
  const permissionLabels = getPermissionLabels(t);
  const kindLabels = getDocumentKindLabelMap(t);
  const separator = t("scopeSentence.listSeparator");
  const clauses: string[] = [permissionLabels[scope.permission]];

  if (scope.spaceIds === "*") {
    clauses.push(t("scopeSentence.allSpaces"));
  } else {
    const names = scope.spaceIds.map(
      (spaceId) => spaces.find((space) => space.id === spaceId)?.name ?? spaceId,
    );
    const shown = names.slice(0, 3).join(separator);
    clauses.push(
      names.length > 3
        ? t("scopeSentence.moreSpaces", { spaces: shown, count: names.length })
        : t("scopeSentence.namedSpaces", { spaces: shown }),
    );
  }
  if (scope.includeDescendants && scope.spaceIds !== "*") {
    clauses.push(t("scopeSentence.withChildren"));
  }
  if (scope.allowedKinds && scope.allowedKinds.length > 0) {
    clauses.push(
      t("scopeSentence.kinds", {
        kinds: scope.allowedKinds.map((kind) => kindLabels[kind]).join(separator),
      }),
    );
  }
  if (scope.tagAllowlist && scope.tagAllowlist.length > 0) {
    clauses.push(
      t("scopeSentence.tags", {
        tags: scope.tagAllowlist.map((tag) => `#${tag}`).join(separator),
      }),
    );
  }
  if (scope.denyHardDelete) {
    clauses.push(t("scope.noHardDeleteBadge"));
  }
  return clauses.join(" · ");
}

/**
 * Renders a token's effective scope as one readable line: permission, the space names,
 * kinds, tags and the hard-delete rule, instead of counts and raw ids.
 */
export function ScopeSentence({
  className,
  scope,
  spaces,
}: ScopeSentenceProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const sentence = formatScopeSentence(scope, spaces, t);

  return (
    <p
      className={cn("text-[11px] leading-relaxed text-muted-foreground", className)}
      data-slot="scope-sentence"
    >
      {sentence}
    </p>
  );
}
