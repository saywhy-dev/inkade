"use client";

import type { DocumentKind, Space, TokenPermission, TokenScope } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { cn } from "../lib/utils.ts";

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

  const permissionLabels: Readonly<Record<TokenPermission, string>> = {
    read: t("common.permissionRead"),
    append: t("common.permissionAppend"),
    write: t("common.permissionWrite"),
    admin: t("common.permissionAdmin"),
  };
  const kindLabels: Readonly<Record<DocumentKind, string>> = {
    outline: t("common.kindOutline"),
    article: t("common.kindArticle"),
    clip: t("common.kindClip"),
  };

  const sentence = (() => {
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
  })();

  return (
    <p
      className={cn("text-[11px] leading-relaxed text-muted-foreground", className)}
      data-slot="scope-sentence"
    >
      {sentence}
    </p>
  );
}
