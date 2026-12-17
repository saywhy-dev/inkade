import {
  getOutlineBreadcrumbs,
  type DocumentId,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useLocalFirstOutlineBatch } from "@inkade/sdk/react";
import { AltArrowLeftIcon } from "@solar-icons/react-native/linear/alt-arrow-left";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { PenNewSquareIcon } from "@solar-icons/react-native/linear/pen-new-square";
import React, { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileEmptyState,
  MobileTaskCheckbox,
  NativeInlineMarkdown,
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { flattenDailyOutlineNodes, type FlattenedDailyOutlineRow } from "./daily-helpers.ts";

export interface DailyOutlineStreamProps {
  readonly documentId: DocumentId | undefined;
  readonly dailyDate?: string | undefined;
  readonly selectedDate: string;
  readonly isViewingToday?: boolean | undefined;
  readonly nodes: readonly OutlineNode[];
  readonly isLoading: boolean;
  readonly canWrite?: boolean | undefined;
  readonly onOpenFullEdit: (documentId: DocumentId) => void;
  readonly onOpenWikilink: (target: string) => void;
  readonly onClickTag: (tag: string) => void;
}

const INDENT_STEP_PX = 16;

function DailyOutlineNodeRow({
  row,
  documentId,
  canToggleTodo,
  onToggleTodo,
  onBulletPress,
  onOpenFullEdit,
  onOpenWikilink,
  onClickTag,
}: {
  readonly row: FlattenedDailyOutlineRow;
  readonly documentId: DocumentId | undefined;
  readonly canToggleTodo: boolean;
  readonly onToggleTodo: (node: OutlineNode) => void;
  readonly onBulletPress: (row: FlattenedDailyOutlineRow) => void;
  readonly onOpenFullEdit: (documentId: DocumentId) => void;
  readonly onOpenWikilink: (target: string) => void;
  readonly onClickTag: (tag: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const minTouch = resolveMobileTouchTarget(theme);
  const bulletHitSlop = resolveCompactHitSlop(36, minTouch, 4);
  const isTodo = row.node.checked !== null;
  const isChecked = row.node.checked === true;
  const indentPx = row.visualDepth * INDENT_STEP_PX;

  return (
    <View style={[styles.nodeRow, { paddingLeft: indentPx }]}>
      {isTodo ? (
        <MobileTaskCheckbox
          checked={isChecked}
          disabled={!canToggleTodo}
          hitAreaSize={minTouch}
          accessibilityLabel={t("outline.todoMarkCompleteAria")}
          onPress={() => onToggleTodo(row.node)}
          style={styles.todoCheckbox}
        />
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            row.hasChildren ? t("outline.zoomIntoNode") : t("mobile.daily.fullEdit")
          }
          hitSlop={bulletHitSlop}
          onPress={() => onBulletPress(row)}
          style={({ pressed }) => [
            styles.bulletTouchTarget,
            pressed ? { backgroundColor: theme.colors.subtleSurface } : undefined,
          ]}
        >
          <View
            style={[
              styles.bulletHalo,
              row.hasChildren ? { backgroundColor: theme.colors.actionTintSubtle } : undefined,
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
        style={[styles.nodeContent, { minHeight: minTouch }]}
      >
        <NativeInlineMarkdown
          text={row.node.contentMarkdown || row.node.contentText}
          variant="prose"
          muted={isChecked}
          color={isChecked ? theme.colors.mutedForeground : theme.colors.foreground}
          style={isChecked ? styles.checkedProse : undefined}
          onOpenWikilink={onOpenWikilink}
          onClickTag={onClickTag}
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
}

function DailyOutlineHeader({
  streamTitle,
  documentId,
  hapticsEnabled,
  onOpenFullEdit,
}: {
  readonly streamTitle: string;
  readonly documentId: DocumentId | undefined;
  readonly hapticsEnabled: boolean;
  readonly onOpenFullEdit: (documentId: DocumentId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;
  const fullEditHitSlop = resolveCompactHitSlop(28, resolveMobileTouchTarget(theme), 8);

  return (
    <View style={styles.sectionHeader}>
      <Text
        maxFontSizeMultiplier={1.25}
        style={[styles.sectionTitle, { color: theme.colors.mutedForeground }]}
      >
        {streamTitle}
      </Text>
      {documentId ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("mobile.daily.fullEdit")}
          hitSlop={fullEditHitSlop}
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
  );
}

export function DailyOutlineStream({
  documentId,
  dailyDate,
  selectedDate,
  isViewingToday = true,
  nodes,
  isLoading,
  canWrite = true,
  onOpenFullEdit,
  onOpenWikilink,
  onClickTag,
}: DailyOutlineStreamProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const minTouch = resolveMobileTouchTarget(theme);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [focusRootId, setFocusRootId] = useState<OutlineNodeId | null>(null);
  const outlineBatch = useLocalFirstOutlineBatch();

  useEffect(() => {
    setFocusRootId(null);
  }, [selectedDate]);

  const dateMismatch = dailyDate !== undefined && dailyDate !== selectedDate;
  const safeNodes = useMemo(
    () => (isLoading || dateMismatch ? [] : nodes),
    [dateMismatch, isLoading, nodes],
  );
  const canToggleTodo = canWrite && !isLoading && !dateMismatch && Boolean(documentId);

  const activeFocusRootId = useMemo(() => {
    if (!focusRootId) return null;
    return safeNodes.some((n) => n.id === focusRootId && n.deletedAt === null)
      ? focusRootId
      : null;
  }, [focusRootId, safeNodes]);
  const rows = useMemo(
    () =>
      flattenDailyOutlineNodes(safeNodes, { focusRootId: activeFocusRootId, maxVisualDepth: 4 }),
    [activeFocusRootId, safeNodes],
  );
  const streamTitle = isViewingToday ? t("mobile.daily.todayStream") : t("mobile.daily.dayStream");
  const breadcrumbs = useMemo(
    () =>
      activeFocusRootId
        ? getOutlineBreadcrumbs(safeNodes, activeFocusRootId, streamTitle, t("common.untitled"))
        : [],
    [activeFocusRootId, safeNodes, streamTitle, t],
  );

  const handleToggleNodeTodo = async (node: OutlineNode): Promise<void> => {
    if (!canToggleTodo || !documentId || node.checked === null) return;
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    try {
      await outlineBatch.mutateAsync({
        documentId,
        dailyDate: selectedDate,
        operations: [{ op: "update", nodeId: node.id, checked: !node.checked }],
      });
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };
  const handleBulletPress = (row: FlattenedDailyOutlineRow): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    if (row.hasChildren) setFocusRootId(row.node.id);
    else if (documentId) onOpenFullEdit(documentId);
  };

  const showLoadingState = isLoading && rows.length === 0;
  const showEmptyState = !showLoadingState && rows.length === 0;

  return (
    <View style={styles.section}>
      <DailyOutlineHeader
        streamTitle={streamTitle}
        documentId={documentId}
        hapticsEnabled={hapticsEnabled}
        onOpenFullEdit={onOpenFullEdit}
      />

      {activeFocusRootId && breadcrumbs.length > 1 ? (
        <View
          style={[
            styles.breadcrumbBar,
            { backgroundColor: theme.colors.subtleSurface, borderRadius: theme.radii.control },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.common.back")}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              setFocusRootId(null);
            }}
            style={[styles.breadcrumbBackBtn, { minHeight: minTouch }]}
          >
            <AltArrowLeftIcon size={16} color={theme.colors.actionTint} />
            <Text numberOfLines={1} style={[styles.breadcrumbText, { color: theme.colors.actionTint }]}>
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
          {rows.map((row) => (
            <DailyOutlineNodeRow
              key={row.node.id}
              row={row}
              documentId={documentId}
              canToggleTodo={canToggleTodo}
              onToggleTodo={(node) => void handleToggleNodeTodo(node)}
              onBulletPress={handleBulletPress}
              onOpenFullEdit={onOpenFullEdit}
              onOpenWikilink={onOpenWikilink}
              onClickTag={onClickTag}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 4 },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minHeight: 28,
  },
  sectionTitle: { fontSize: 12.5, lineHeight: 17, fontWeight: "600", letterSpacing: 0.4 },
  fullEditBtn: { minHeight: 28, paddingLeft: 8, flexDirection: "row", alignItems: "center", gap: 5 },
  fullEditLabel: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  breadcrumbBar: { paddingHorizontal: 10, paddingVertical: 4, marginTop: 4 },
  breadcrumbBackBtn: { minHeight: 40, flexDirection: "row", alignItems: "center", gap: 6 },
  breadcrumbText: { flex: 1, fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  emptyWrap: { paddingVertical: 4 },
  streamList: { paddingTop: 0 },
  nodeRow: { flexDirection: "row", alignItems: "flex-start", paddingVertical: 6, minHeight: 44, gap: 4 },
  todoCheckbox: {},
  bulletTouchTarget: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  bulletHalo: { width: 18, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center" },
  bulletDot: { width: 5.5, height: 5.5, borderRadius: 3 },
  nodeContent: { flex: 1, paddingVertical: 2, gap: 4, justifyContent: "center" },
  checkedProse: { textDecorationLine: "line-through", opacity: 0.72 },
});
