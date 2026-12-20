"use client";

import { CONTENT_TRUST_TIERS, type ContentTrustTier, type TokenScope } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import type React from "react";

export function ScopeTrustTiersSection({
  value,
  onClear,
  onToggle,
}: {
  readonly value: TokenScope;
  readonly onClear: () => void;
  readonly onToggle: (tier: ContentTrustTier) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {t("scope.allowedTrustTiers")}
      </span>
      <span className="text-xs text-muted-foreground">{t("scope.allowedTrustTiersDesc")}</span>
      <div className="flex flex-wrap gap-1.5">
        <Button
          data-testid="scope-trust-all-btn"
          onClick={onClear}
          size="xs"
          variant={value.allowedTrustTiers === undefined ? "default" : "outline"}
        >
          {t("scope.allTrustTiers")}
        </Button>
        {CONTENT_TRUST_TIERS.values.map((tier) => (
          <Button
            data-testid={`scope-trust-${tier}`}
            key={tier}
            onClick={() => onToggle(tier)}
            size="xs"
            variant={value.allowedTrustTiers?.includes(tier) ? "default" : "outline"}
          >
            {t(`connect.trustTiers.${tier}`)}
          </Button>
        ))}
      </div>
    </div>
  );
}
