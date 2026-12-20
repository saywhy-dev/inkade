"use client";

import {
  CORE_ENTITY_TYPES,
  type EntityType,
  type EntityTypePattern,
  type Space,
  type TokenScope,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import type React from "react";
import type { SharedI18nTranslateFn } from "../shared/formatters.ts";
import { getPermissionLabels } from "../shared/scope-labels.ts";

const CORE_ENTITY_TYPE_SET: ReadonlySet<string> = new Set<string>(CORE_ENTITY_TYPES.values);

export function formatEntityTypePatternLabel(
  pattern: EntityTypePattern,
  t: SharedI18nTranslateFn,
): string {
  if (pattern === "*") return t("scope.allEntityTypes");
  if (pattern === "custom:*") return t("scope.customWildcardEntityType");
  if (CORE_ENTITY_TYPE_SET.has(pattern)) {
    return t(`entities.${pattern as EntityType}`);
  }
  return pattern;
}

type ScopeSentenceInput = Pick<
  TokenScope,
  | "permission"
  | "spaceIds"
  | "includeDescendants"
  | "allowedEntityTypes"
  | "allowedTrustTiers"
  | "tagAllowlist"
  | "denyHardDelete"
>;

export interface ScopeSentenceProps {
  readonly className?: string;
  readonly scope: ScopeSentenceInput;
  readonly spaces: readonly Space[];
}

function formatScopeSentence(
  scope: ScopeSentenceInput,
  spaces: readonly Space[],
  t: SharedI18nTranslateFn,
): string {
  const permissionLabels = getPermissionLabels(t);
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
  if (scope.allowedEntityTypes !== undefined) {
    if (scope.allowedEntityTypes.length === 0) {
      clauses.push(t("scope.denyAllEntityTypes"));
    } else {
      clauses.push(
        t("scopeSentence.kinds", {
          kinds: scope.allowedEntityTypes
            .map((pattern) => formatEntityTypePatternLabel(pattern, t))
            .join(separator),
        }),
      );
    }
  }
  if (scope.allowedTrustTiers !== undefined) {
    clauses.push(
      t("scopeSentence.trustTiers", {
        tiers: scope.allowedTrustTiers.map((tier) => t(`connect.trustTiers.${tier}`)).join(separator),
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
 * allowed entity types, tags and the hard-delete rule, instead of counts and raw ids.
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
