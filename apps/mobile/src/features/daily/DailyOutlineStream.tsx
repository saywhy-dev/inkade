import {
  getOutlineBreadcrumbs,
  type DocumentId,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useLocalFirstOutlineBatch } from "@inkade/sdk/react";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { CheckIcon } from "@solar-icons/react-native/linear/check";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { PenNewSquareIcon } from "@solar-icons/react-native/linear/pen-new-square";
import React, { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileEmptyState,
  NativeInlineMarkdown,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { flattenDailyOutlineNodes, type FlattenedDailyOutlineRow } from "./daily-helpers.ts";

export interface DailyOutlineStreamProps {
  readonly documentId: DocumentId | undefined;
  readonly selectedDate: string;
  readonly nodes: readonly OutlineNode[];
  readonly isLoading: boolean;
  readonly onOpenFullEdit: (documentId: DocumentId) => void;
  readonly onOpenWikilink: (target: string) => void;
  readonly onClickTag: (tag: string) => void;
}

const INDENT_STEP_PX = 16;

export function DailyOutlineStream({
  documentId,
  selectedDate,
  nodes,
  isLoading,
  onOpenFullEdit,
  onOpenWikilink,
  onClickTag,
}: DailyOutlineStreamProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [focusRootId, setFocusRootId] = useState<OutlineNodeId | null>(null);
  const outlineBatch = useLocalFirstOutlineBatch();

  const activeFocusRootId = useMemo(() => {
    if (!focusRootId) return null;
    const exists = nodes.some((n) => n.id === focusRootId && n.deletedAt === null);
    return exists ? focusRootId : null;
  }, [focusRootId, nodes]);

  const rows = useMemo(
    () =>
      flattenDailyOutlineNodes(nodes, {
        focusRootId: activeFocusRootId,
        maxVisualDepth: 4,
      }),
    [activeFocusRootId, nodes],
  );

  const breadcrumbs = useMemo(
    () =>
      activeFocusRootId
        ? getOutlineBreadcrumbs(
            nodes,
            activeFocusRootId,
            t("mobile.daily.todayStream"),
            t("common.untitled"),
          )
        : [],
    [activeFocusRootId, nodes, t],
  );

  const handleToggleNodeTodo = async (node: OutlineNode): Promise<void> => {
    if (!documentId || node.checked === null) return;
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    try {
      await outlineBatch.mutateAsync({
        documentId,
        dailyDate: selectedDate,
        operations: [
          {
            op: "update",
            nodeId: node.id,
            checked: !node.checked,
          },
        ],
      });
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };

  const handleBulletPress = (row: FlattenedDailyOutlineRow): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    if (row.hasChildren) {
      setFocusRootId(row.node.id);
      return;
    }
    if (documentId) {
      onOpenFullEdit(documentId);
    }
  };

  const showLoadingState = isLoading && rows.length === 0;
  const showEmptyState = !showLoadingState && rows.length === 0;
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <View style={styles.section}>
      <View
        style={[
          styles.sectionHeader,
          { borderBottomColor: theme.colors.hairline },
        ]}
      >
        <Text
          maxFontSizeMultiplier={1.25}
          style={[styles.sectionTitle, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.daily.todayStream")}
        </Text>

        {documentId ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.daily.fullEdit")}
            hitSlop={6}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onOpenFullEdit(documentId);
            }}
            style={({ pressed }) => [
              styles.fullEditBtn,
              pressed ? { opacity: 0.72, transform: [{ scale: pressScale }] } : undefined,
            ]}
          >
            <PenNewSquareIcon size={15} color={theme.colors.actionTint} />
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.fullEditLabel, { color: theme.colors.actionTint }]}
            >
              {t("mobile.daily.fullEdit")}
            </Text>
          </Pressable>
        ) : null}
      </View>

      {activeFocusRootId && breadcrumbs.length > 1 ? (
        <View
          style={[
            styles.breadcrumbBar,
            {
              backgroundColor: theme.colors.subtleSurface,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.common.back")}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              setFocusRootId(null);
            }}
            style={styles.breadcrumbBackBtn}
          >
            <AltArrowLeftIcon size={16} color={theme.colors.actionTint} />
            <Text
              numberOfLines={1}
              style={[styles.breadcrumbText, { color: theme.colors.actionTint }]}
            >
              {breadcrumbs.map((item) => item.label).join(" / ")}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {showLoadingState ? <MobileEmptyState variant="loading" compact /> : null}

      {showEmptyState ? (
        <View style={styles.emptyWrap}>
          <MobileEmptyState
            compact
            icon={<DocumentTextIcon size={20} color={theme.colors.statusIconForeground} />}
            title={t("mobile.daily.noEntriesToday")}
          />
        </View>
      ) : null}

      {!showLoadingState && !showEmptyState ? (
        <View style={styles.streamList}>
          {rows.map((row, index) => {
            const isTodo = row.node.checked !== null;
            const isChecked = row.node.checked === true;
            const indentPx = row.visualDepth * INDENT_STEP_PX;

            return (
              <View
                key={row.node.id}
                style={[
                  styles.nodeRow,
                  { paddingLeft: indentPx },
                  index > 0
                    ? {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: theme.colors.hairline,
                      }
                    : undefined,
                ]}
              >
                {isTodo ? (
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityLabel={t("outline.todoMarkCompleteAria")}
                    accessibilityState={{ checked: isChecked }}
                    onPress={() => void handleToggleNodeTodo(row.node)}
                    style={({ pressed }) => [
                      styles.bulletTouchTarget,
                      pressed ? { opacity: 0.72 } : undefined,
                    ]}
                  >
                    <View
                      style={[
                        styles.todoCircle,
                        {
                          borderColor: isChecked
                            ? theme.colors.actionTint
                            : theme.colors.checkboxBorder,
                          backgroundColor: isChecked ? theme.colors.actionTint : "transparent",
                        },
                      ]}
                    >
                      {isChecked ? (
                        <CheckIcon size={12} color={theme.colors.actionTintOnSolid} />
                      ) : null}
                    </View>
                  </Pressable>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      row.hasChildren ? t("outline.zoomIntoNode") : t("mobile.daily.fullEdit")
                    }
                    onPress={() => handleBulletPress(row)}
                    style={({ pressed }) => [
                      styles.bulletTouchTarget,
                      pressed ? { backgroundColor: theme.colors.subtleSurface } : undefined,
                    ]}
                  >
                    <View
                      style={[
                        styles.bulletHalo,
                        row.hasChildren
                          ? { backgroundColor: theme.colors.actionTintSubtle }
                          : undefined,
                      ]}
                    >
                      <View
                        style={[
                          styles.bulletDot,
                          {
                            backgroundColor: row.hasChildren
                              ? theme.colors.actionTint
                              : theme.colors.statusIconForeground,
                          },
                        ]}
                      />
                    </View>
                  </Pressable>
                )}

                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    if (documentId) onOpenFullEdit(documentId);
                  }}
                  style={styles.nodeContent}
                >
                  <NativeInlineMarkdown
                    text={row.node.contentMarkdown || row.node.contentText}
                    variant="prose"
                    muted={isChecked}
                    color={isChecked ? theme.colors.mutedForeground : theme.colors.foreground}
                    style={isChecked ? styles.checkedProse : undefined}
                    onOpenWikilink={(target) => onOpenWikilink(target)}
                    onClickTag={(tag) => onClickTag(tag)}
                  />
                  {row.node.noteMarkdown ? (
                    <NativeInlineMarkdown
                      text={row.node.noteMarkdown}
                      variant="secondary"
                      color={theme.colors.mutedForeground}
                    />
                  ) : null}
                </Pressable>
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: 6,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 40,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sectionTitle: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
    letterSpacing: 0.1,
  },
  fullEditBtn: {
    minHeight: 40,
    paddingLeft: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  fullEditLabel: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
  breadcrumbBar: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    marginTop: 4,
  },
  breadcrumbBackBtn: {
    minHeight: 40,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  breadcrumbText: {
    flex: 1,
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
  emptyWrap: {
    paddingVertical: 4,
  },
  streamList: {
    paddingTop: 2,
  },
  nodeRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingVertical: 3,
    minHeight: 48,
  },
  bulletTouchTarget: {
    width: 48,
    height: 48,
    marginLeft: -14,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  bulletHalo: {
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  bulletDot: {
    width: 5.5,
    height: 5.5,
    borderRadius: 3,
  },
  todoCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  nodeContent: {
    flex: 1,
    paddingVertical: 10,
    gap: 4,
  },
  checkedProse: {
    textDecorationLine: "line-through",
    opacity: 0.72,
  },
});
