import {
  CORE_ENTITY_TYPES,
  formatHostDisplayName,
  formatRelativeTime,
  type AdeThreadBinding,
  type EntityRef,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { DangerTriangleIcon } from "@solar-icons/react-native/linear/danger-triangle";
import React, { useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { MobileButton, MobileRow } from "../../components/native/index.ts";
import { ThreadDiffPreview } from "../../components/threads/ThreadDiffPreview.tsx";
import { buildThreadDiffViewModel } from "../../components/threads/thread-diff-helpers.ts";
import {
  resolveBindingEndActionKind,
  resolveThreadStatusLabelKey,
} from "../../components/threads/threads-helpers.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileInboxConflictEntry } from "./inbox-helpers.ts";

const LEADING_ICON_SIZE = 18;

export interface InboxConflictCardProps {
  readonly entry: MobileInboxConflictEntry;
  readonly locale: string;
  readonly isOperatorReadOnly?: boolean | undefined;
  readonly isFocused?: boolean | undefined;
  readonly onPressIn?: (() => void) | undefined;
  readonly onOpenConflict?: ((entry: MobileInboxConflictEntry) => void) | undefined;
  readonly onCancelBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onArchiveBinding?: ((binding: AdeThreadBinding) => void) | undefined;
  readonly onOpenTarget?:
    | ((target: EntityRef, options?: { readonly reviewDiff?: boolean | undefined }) => void)
    | undefined;
}

/**
 * Renders sync conflicts (pushing `/settings/conflicts`) and concurrent Agent thread conflicts
 * inline inside `/inbox` with "stop one" (`cancelBinding`), mutually exclusive stop/remove
 * semantics, and direct document Diff / entity navigation — never redirecting to `/threads`.
 */
export function InboxConflictCard({
  entry,
  locale,
  isOperatorReadOnly = false,
  isFocused,
  onPressIn,
  onOpenConflict,
  onCancelBinding,
  onArchiveBinding,
  onOpenTarget,
}: InboxConflictCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [diffExpanded, setDiffExpanded] = useState(false);

  const conflict = entry.conflict;
  const firstDiff = useMemo(() => {
    if (!conflict) return null;
    for (const binding of conflict.bindings) {
      const model = buildThreadDiffViewModel(binding);
      if (model) return { binding, model };
    }
    return null;
  }, [conflict]);

  if (entry.origin === "sync" || !conflict) {
    return (
      <MobileRow
        testID={`inbox-conflict-${entry.id}`}
        density="card"
        inset="screen"
        surface="canvas"
        selected={isFocused}
        leading={<DangerTriangleIcon size={LEADING_ICON_SIZE} color={theme.colors.warning} />}
        alignLeadingToTop
        title={entry.title}
        subtitle={entry.subtitle || t("mobile.inbox.conflictItemLabel")}
        meta={[
          { key: "kind", label: t("mobile.inbox.conflictItemLabel"), tone: "warning" },
          { key: "time", label: formatRelativeTime(entry.sortAt, { locale }), tone: "default" },
        ]}
        onPress={onOpenConflict ? () => onOpenConflict(entry) : undefined}
      />
    );
  }

  const openTargetDiff = (): void => {
    if (onOpenTarget) {
      onOpenTarget(conflict.target, {
        reviewDiff: conflict.target.entityType === CORE_ENTITY_TYPES.byKey.Document,
      });
    } else {
      onOpenConflict?.(entry);
    }
  };

  return (
    <MobileRow
      testID={`inbox-conflict-${entry.id}`}
      density="card"
      inset="screen"
      surface="canvas"
      selected={isFocused}
      leading={<DangerTriangleIcon size={LEADING_ICON_SIZE} color={theme.colors.warning} />}
      alignLeadingToTop
      title={entry.title}
      subtitle={
        <View style={styles.stack}>
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
            style={[styles.bodyText, { color: theme.colors.mutedForeground }]}
          >
            {entry.subtitle || t("agentControl.conflictBannerTitle")}
          </Text>

          <View style={styles.bindingsList}>
            {conflict.bindings.map((binding) => {
              const endAction = resolveBindingEndActionKind(binding.status);
              const hostName = formatHostDisplayName(binding.adeKind);
              const statusText = t(resolveThreadStatusLabelKey(binding.status));
              return (
                <View
                  key={binding.id}
                  testID={`inbox-conflict-binding-${binding.id}`}
                  style={[
                    styles.bindingItem,
                    {
                      backgroundColor: theme.colors.subtleSurface,
                      borderColor: theme.colors.hairline,
                      borderRadius: theme.radii.control,
                    },
                  ]}
                >
                  <View style={styles.bindingMeta}>
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
                      style={[styles.bindingTitle, { color: theme.colors.foreground }]}
                    >
                      {binding.title}
                    </Text>
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                      style={[styles.bindingSub, { color: theme.colors.mutedForeground }]}
                    >
                      {`${hostName} · ${statusText}`}
                    </Text>
                  </View>
                  {endAction === "stop" && onCancelBinding ? (
                    <MobileButton
                      testID={`inbox-conflict-stop-${binding.id}`}
                      size="compact"
                      compact
                      variant="destructive"
                      disabled={Boolean(isOperatorReadOnly)}
                      label={t("tasks.delegateStopBtn")}
                      onPress={() => onCancelBinding(binding)}
                    />
                  ) : null}
                  {endAction === "remove" && onArchiveBinding ? (
                    <MobileButton
                      testID={`inbox-conflict-remove-${binding.id}`}
                      size="compact"
                      compact
                      variant="ghost"
                      disabled={Boolean(isOperatorReadOnly)}
                      label={t("common.remove")}
                      onPress={() => onArchiveBinding(binding)}
                    />
                  ) : null}
                </View>
              );
            })}
          </View>

          <View style={styles.actionsRow}>
            {firstDiff ? (
              <MobileButton
                testID={`inbox-conflict-diff-${entry.id}`}
                size="sm"
                compact
                variant="tonal"
                label={t("mobile.inbox.inlineDiff")}
                onPress={() => setDiffExpanded((prev) => !prev)}
              />
            ) : null}
            <MobileButton
              testID={`inbox-conflict-open-doc-${entry.id}`}
              size="sm"
              compact
              variant="tonal"
              label={
                conflict.target.entityType === CORE_ENTITY_TYPES.byKey.Document
                  ? t("inbox.openDocForConflict")
                  : t("mobile.inbox.openOriginal")
              }
              onPress={openTargetDiff}
            />
          </View>

          {diffExpanded && firstDiff ? (
            <View testID={`inbox-conflict-inline-diff-${entry.id}`}>
              <ThreadDiffPreview
                lines={firstDiff.model.lines}
                tokens={firstDiff.model.tokens}
                oldText={firstDiff.model.oldText}
                newText={firstDiff.model.newText}
                additions={firstDiff.model.additions}
                deletions={firstDiff.model.deletions}
              />
            </View>
          ) : null}
        </View>
      }
      meta={[
        { key: "kind", label: t("inbox.kindConflict"), tone: "warning" },
        { key: "time", label: formatRelativeTime(entry.sortAt, { locale }), tone: "default" },
      ]}
      onPressIn={onPressIn}
      onPress={openTargetDiff}
    />
  );
}

const styles = StyleSheet.create({
  stack: { gap: 8 },
  bodyText: { fontSize: 14, lineHeight: 20 },
  bindingsList: { gap: 6 },
  bindingItem: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  bindingMeta: { flex: 1, gap: 2 },
  bindingTitle: { fontSize: 13.5, fontWeight: "500", lineHeight: 18 },
  bindingSub: { fontSize: 12, lineHeight: 16 },
  actionsRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
});
