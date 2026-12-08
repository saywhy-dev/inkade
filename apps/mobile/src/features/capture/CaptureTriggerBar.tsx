import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeDocuments, useInkadeWorkspaceSummary } from "@inkade/sdk/react";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { HashtagIcon } from "@solar-icons/react-native/linear/hashtag";
import { LayersIcon } from "@solar-icons/react-native/linear/layers";
import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import {
  MobileBottomSheet,
  MobileChip,
  MobileEmptyState,
  MobileRow,
} from "../../components/native/index.ts";
import { useOfflineSearch } from "../../shell/useOfflineSearch.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  filterDocSuggestions,
  filterTagSuggestions,
  type CaptureDocCandidate,
  type CaptureTriggerMatch,
} from "./capture-helpers.ts";

export interface CaptureTriggerBarProps {
  readonly trigger: CaptureTriggerMatch | null;
  readonly onSelectValue: (value: string) => void;
  readonly onDismiss: () => void;
}

function CaptureTriggerStrip({
  isWikilink,
  isTag,
  docCandidates,
  tagCandidates,
  hasCustomTagOption,
  effectiveQuery,
  sheetTitle,
  onChoose,
  onOpenSheet,
}: {
  readonly isWikilink: boolean;
  readonly isTag: boolean;
  readonly docCandidates: readonly CaptureDocCandidate[];
  readonly tagCandidates: readonly string[];
  readonly hasCustomTagOption: boolean;
  readonly effectiveQuery: string;
  readonly sheetTitle: string;
  readonly onChoose: (val: string) => void;
  readonly onOpenSheet: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View
      style={[
        styles.strip,
        { backgroundColor: theme.colors.canvas, borderTopColor: theme.colors.hairline },
      ]}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.stripContent}
      >
        {isWikilink
          ? docCandidates.map((doc) => (
              <MobileChip
                key={doc.id}
                icon={<DocumentTextIcon size={14} color={theme.colors.actionTint} />}
                label={doc.title}
                tone="accent"
                onPress={() => onChoose(doc.title)}
              />
            ))
          : null}
        {isTag
          ? tagCandidates.map((tag) => (
              <MobileChip
                key={tag}
                icon={<HashtagIcon size={14} color={theme.colors.actionTint} />}
                label={tag}
                tone="accent"
                onPress={() => onChoose(tag)}
              />
            ))
          : null}
        {hasCustomTagOption ? (
          <MobileChip
            icon={<HashtagIcon size={14} color={theme.colors.actionTint} />}
            label={effectiveQuery.trim()}
            selected
            onPress={() => onChoose(effectiveQuery.trim())}
          />
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={sheetTitle}
          onPress={onOpenSheet}
          style={({ pressed }) => [
            styles.browseBtn,
            {
              backgroundColor: theme.colors.subtleSurface,
              borderRadius: theme.radii.pill,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <LayersIcon size={15} color={theme.colors.statusIconForeground} />
          <Text style={[styles.browseText, { color: theme.colors.foreground }]}>
            {t("mobile.capture.browseTags")}
          </Text>
        </Pressable>
      </ScrollView>
    </View>
  );
}

function CaptureTriggerBrowseSheet({
  visible,
  sheetTitle,
  sheetQuery,
  isWikilink,
  isTag,
  docCandidates,
  tagCandidates,
  hasCustomTagOption,
  onChangeQuery,
  onChoose,
  onClose,
}: {
  readonly visible: boolean;
  readonly sheetTitle: string;
  readonly sheetQuery: string;
  readonly isWikilink: boolean;
  readonly isTag: boolean;
  readonly docCandidates: readonly CaptureDocCandidate[];
  readonly tagCandidates: readonly string[];
  readonly hasCustomTagOption: boolean;
  readonly onChangeQuery: (query: string) => void;
  readonly onChoose: (val: string) => void;
  readonly onClose: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <MobileBottomSheet visible={visible} onClose={onClose} detent="half" title={sheetTitle}>
      <View style={styles.sheetBody}>
        <TextInput
          value={sheetQuery}
          onChangeText={onChangeQuery}
          placeholder={
            isWikilink ? t("editor.filterWorkspaceDocs") : t("mobile.capture.tagsPlaceholder")
          }
          placeholderTextColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.actionTint}
          keyboardAppearance={theme.isDark ? "dark" : "light"}
          autoCapitalize="none"
          autoCorrect={false}
          style={[
            styles.sheetInput,
            {
              color: theme.colors.foreground,
              backgroundColor: theme.colors.subtleSurface,
              borderRadius: theme.radii.control,
            },
          ]}
        />
        {isWikilink && docCandidates.length === 0 ? (
          <MobileEmptyState compact title={t("editor.noMatchingDocs")} />
        ) : null}
        {isWikilink
          ? docCandidates.map((doc, idx) => (
              <MobileRow
                key={doc.id}
                surface="popover"
                title={doc.title}
                leading={<DocumentTextIcon size={18} color={theme.colors.actionTint} />}
                showDivider={idx < docCandidates.length - 1}
                onPress={() => onChoose(doc.title)}
              />
            ))
          : null}
        {isTag && tagCandidates.length === 0 && !hasCustomTagOption ? (
          <MobileEmptyState compact title={t("mobile.common.empty")} />
        ) : null}
        {isTag
          ? tagCandidates.map((tag, idx) => (
              <MobileRow
                key={tag}
                surface="popover"
                title={`#${tag}`}
                leading={<HashtagIcon size={18} color={theme.colors.statusIconForeground} />}
                showDivider={idx < tagCandidates.length - 1}
                onPress={() => onChoose(tag)}
              />
            ))
          : null}
      </View>
    </MobileBottomSheet>
  );
}

export function CaptureTriggerBar({
  trigger,
  onSelectValue,
  onDismiss,
}: CaptureTriggerBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetQuery, setSheetQuery] = useState("");

  const isWikilink = trigger?.kind === "wikilink";
  const isTag = trigger?.kind === "tag";
  const effectiveQuery =
    sheetOpen && sheetQuery.trim() ? sheetQuery.trim() : (trigger?.query ?? "");

  const offlineSearch = useOfflineSearch(isWikilink ? effectiveQuery : "", 12);
  const docsQuery = useInkadeDocuments({ limit: 40 }, { enabled: Boolean(isWikilink) });
  const summaryQuery = useInkadeWorkspaceSummary({ enabled: Boolean(isTag) });

  const docCandidates = useMemo<readonly CaptureDocCandidate[]>(() => {
    if (!isWikilink) return [];
    const merged: CaptureDocCandidate[] = [];
    for (const hit of offlineSearch.results) {
      if (hit.title) merged.push({ id: hit.id, title: hit.title });
    }
    for (const doc of docsQuery.data ?? []) {
      merged.push({ id: doc.id, title: doc.title });
    }
    return filterDocSuggestions(merged, effectiveQuery, sheetOpen ? 25 : 8);
  }, [docsQuery.data, effectiveQuery, isWikilink, offlineSearch.results, sheetOpen]);

  const tagCandidates = useMemo<readonly string[]>(() => {
    if (!isTag) return [];
    const rawTags = (summaryQuery.data?.tags ?? []).map((item) => item.tag);
    return filterTagSuggestions(rawTags, effectiveQuery, sheetOpen ? 30 : 10);
  }, [effectiveQuery, isTag, sheetOpen, summaryQuery.data?.tags]);

  if (!trigger) return null;

  const handleChoose = (val: string): void => {
    setSheetOpen(false);
    setSheetQuery("");
    onSelectValue(val);
  };
  const sheetTitle = isWikilink
    ? t("mobile.doc.triggerLinkTitle")
    : t("mobile.doc.triggerTagTitle");
  const hasCustomTagOption =
    isTag &&
    effectiveQuery.trim().length > 0 &&
    !tagCandidates.some((tag) => tag.toLowerCase() === effectiveQuery.trim().toLowerCase());

  return (
    <>
      <CaptureTriggerStrip
        isWikilink={isWikilink}
        isTag={isTag}
        docCandidates={docCandidates}
        tagCandidates={tagCandidates}
        hasCustomTagOption={hasCustomTagOption}
        effectiveQuery={effectiveQuery}
        sheetTitle={sheetTitle}
        onChoose={handleChoose}
        onOpenSheet={() => {
          setSheetQuery(trigger.query);
          setSheetOpen(true);
        }}
      />
      <CaptureTriggerBrowseSheet
        visible={sheetOpen}
        sheetTitle={sheetTitle}
        sheetQuery={sheetQuery}
        isWikilink={isWikilink}
        isTag={isTag}
        docCandidates={docCandidates}
        tagCandidates={tagCandidates}
        hasCustomTagOption={hasCustomTagOption}
        onChangeQuery={setSheetQuery}
        onChoose={handleChoose}
        onClose={() => {
          setSheetOpen(false);
          setSheetQuery("");
          onDismiss();
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  strip: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 6 },
  stripContent: { paddingHorizontal: 12, alignItems: "center", gap: 8 },
  browseBtn: {
    minHeight: 38,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  browseText: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  sheetBody: { gap: 10, paddingBottom: 16 },
  sheetInput: { minHeight: 46, paddingHorizontal: 12, fontSize: 15 },
});
