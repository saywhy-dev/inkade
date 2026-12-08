import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentSummary,
  type MobileCanvasTrigger,
  type MobileCanvasTriggerKind,
  type MobileEditorCommand,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { CodeSquareIcon } from "@solar-icons/react-native/linear/code-square";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import { HashtagIcon } from "@solar-icons/react-native/linear/hashtag";
import { ListUnorderedIcon } from "@solar-icons/react-native/linear/list-unordered";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { MinusIcon } from "@solar-icons/react-native/linear/minus";
import { QuoteIcon } from "@solar-icons/react-native/linear/quote";
import { TextHeadingIcon } from "@solar-icons/react-native/linear/text-heading";
import React, { useEffect, useMemo, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileBottomSheet,
  MobileEmptyState,
  MobileRow,
} from "../components/native/index.ts";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useOfflineSearch } from "../shell/useOfflineSearch.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export interface DocumentTriggerSheetProps {
  readonly visible: boolean;
  readonly kind: MobileCanvasTriggerKind;
  readonly trigger: MobileCanvasTrigger | null;
  readonly currentDocumentId: DocumentId;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly onInsertText: (text: string, replaceFrom?: number, replaceTo?: number) => void;
  readonly onExecCommand: (command: MobileEditorCommand) => void;
  readonly onClose: () => void;
}

interface SlashBlockOption {
  readonly id: string;
  readonly command: MobileEditorCommand;
  readonly titleKey:
    | "editor.slashHeading1"
    | "editor.slashHeading2"
    | "editor.slashHeading3"
    | "editor.slashTaskList"
    | "editor.slashBulletList"
    | "editor.slashBlockquote"
    | "editor.slashCodeBlock"
    | "editor.slashDivider";
  readonly descKey:
    | "editor.slashHeading1Desc"
    | "editor.slashHeading2Desc"
    | "editor.slashHeading3Desc"
    | "editor.slashTaskListDesc"
    | "editor.slashBulletListDesc"
    | "editor.slashBlockquoteDesc"
    | "editor.slashCodeBlockDesc"
    | "editor.slashDividerDesc";
}

interface DocCandidate {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
}

const SLASH_BLOCK_OPTIONS: readonly SlashBlockOption[] = [
  { id: "h1", command: "heading1", titleKey: "editor.slashHeading1", descKey: "editor.slashHeading1Desc" },
  { id: "h2", command: "heading2", titleKey: "editor.slashHeading2", descKey: "editor.slashHeading2Desc" },
  { id: "h3", command: "heading3", titleKey: "editor.slashHeading3", descKey: "editor.slashHeading3Desc" },
  { id: "task", command: "taskList", titleKey: "editor.slashTaskList", descKey: "editor.slashTaskListDesc" },
  { id: "bullet", command: "bulletList", titleKey: "editor.slashBulletList", descKey: "editor.slashBulletListDesc" },
  { id: "quote", command: "blockquote", titleKey: "editor.slashBlockquote", descKey: "editor.slashBlockquoteDesc" },
  { id: "code", command: "codeBlock", titleKey: "editor.slashCodeBlock", descKey: "editor.slashCodeBlockDesc" },
  { id: "divider", command: "horizontalRule", titleKey: "editor.slashDivider", descKey: "editor.slashDividerDesc" },
];

function resolveTriggerSheetTitleKey(kind: MobileCanvasTriggerKind) {
  if (kind === "tag") return MOBILE_NATIVE_I18N_KEYS.doc.triggerTagTitle;
  if (kind === "slash") return MOBILE_NATIVE_I18N_KEYS.doc.triggerBlockTitle;
  return MOBILE_NATIVE_I18N_KEYS.doc.triggerLinkTitle;
}

function renderBlockOptionIcon(command: MobileEditorCommand, color: string): React.ReactElement {
  switch (command) {
    case "heading1":
    case "heading2":
    case "heading3":
      return <TextHeadingIcon size={20} color={color} />;
    case "taskList":
      return <ChecklistMinimalisticIcon size={20} color={color} />;
    case "bulletList":
      return <ListUnorderedIcon size={20} color={color} />;
    case "blockquote":
      return <QuoteIcon size={20} color={color} />;
    case "codeBlock":
      return <CodeSquareIcon size={20} color={color} />;
    case "horizontalRule":
      return <MinusIcon size={20} color={color} />;
    default:
      return <DocumentTextIcon size={20} color={color} />;
  }
}

function buildDocCandidates(
  currentDocumentId: DocumentId,
  offlineHits: readonly { readonly id: string; readonly title: string; readonly excerpt: string }[],
  workspaceDocs: readonly DocumentSummary[],
  query: string,
  untitledLabel: string,
): readonly DocCandidate[] {
  const seen = new Set<string>();
  const out: DocCandidate[] = [];
  const lowered = query.trim().toLowerCase();

  for (const hit of offlineHits) {
    if (hit.id === currentDocumentId || seen.has(hit.id)) continue;
    seen.add(hit.id);
    out.push({ id: hit.id, title: hit.title.trim() || untitledLabel, subtitle: hit.excerpt.trim() });
  }

  for (const doc of workspaceDocs) {
    if (doc.trashedAt !== null || doc.id === currentDocumentId || seen.has(doc.id)) continue;
    const title = resolveDocumentDisplayTitle(doc, untitledLabel);
    const matchesQuery =
      !lowered ||
      title.toLowerCase().includes(lowered) ||
      doc.slug.toLowerCase().includes(lowered) ||
      doc.tags.some((tag) => tag.toLowerCase().includes(lowered));
    if (!matchesQuery) continue;
    seen.add(doc.id);
    out.push({ id: doc.id, title, subtitle: doc.excerpt.trim() });
    if (out.length >= 24) break;
  }
  return out;
}

function buildTagCandidates(workspaceDocs: readonly DocumentSummary[], query: string): readonly string[] {
  const counts = new Map<string, number>();
  for (const doc of workspaceDocs) {
    if (doc.trashedAt !== null) continue;
    for (const rawTag of doc.tags) {
      const clean = rawTag.replace(/^#/, "").trim();
      if (clean) counts.set(clean, (counts.get(clean) ?? 0) + 1);
    }
  }
  const lowered = query.replace(/^#/, "").trim().toLowerCase();
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => tag)
    .filter((tag) => !lowered || tag.toLowerCase().includes(lowered))
    .slice(0, 24);
}

function TriggerDocCandidatesList({
  candidates,
  onSelect,
}: {
  readonly candidates: readonly DocCandidate[];
  readonly onSelect: (candidate: DocCandidate) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  if (candidates.length === 0) {
    return <MobileEmptyState compact title={t("editor.noMatchingDocs")} />;
  }
  return (
    <View style={styles.list}>
      {candidates.map((item, idx) => (
        <MobileRow
          key={item.id}
          surface="popover"
          title={item.title}
          subtitle={item.subtitle || undefined}
          leading={<DocumentTextIcon size={18} color={theme.colors.actionTint} />}
          showDivider={idx < candidates.length - 1}
          onPress={() => onSelect(item)}
        />
      ))}
    </View>
  );
}

function TriggerTagCandidatesList({
  cleanTagQuery,
  tagCandidates,
  onSelectTag,
}: {
  readonly cleanTagQuery: string;
  readonly tagCandidates: readonly string[];
  readonly onSelectTag: (tag: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const showCreateRow =
    cleanTagQuery.length > 0 &&
    !tagCandidates.some((tag) => tag.toLowerCase() === cleanTagQuery.toLowerCase());

  return (
    <View style={styles.list}>
      {showCreateRow ? (
        <MobileRow
          surface="popover"
          title={t("outline.tagMenuEmpty", { tag: cleanTagQuery })}
          leading={<HashtagIcon size={18} color={theme.colors.actionTint} />}
          showDivider={tagCandidates.length > 0}
          onPress={() => onSelectTag(cleanTagQuery)}
        />
      ) : null}
      {tagCandidates.map((tag, idx) => (
        <MobileRow
          key={tag}
          surface="popover"
          title={`#${tag}`}
          leading={<HashtagIcon size={18} color={theme.colors.statusIconForeground} />}
          showDivider={idx < tagCandidates.length - 1}
          onPress={() => onSelectTag(tag)}
        />
      ))}
      {!showCreateRow && tagCandidates.length === 0 ? (
        <MobileEmptyState compact title={t("mobile.common.empty")} />
      ) : null}
    </View>
  );
}

export function DocumentTriggerSheet({
  visible,
  kind,
  trigger,
  currentDocumentId,
  workspaceDocs,
  onInsertText,
  onExecCommand,
  onClose,
}: DocumentTriggerSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [query, setQuery] = useState(trigger?.query ?? "");

  useEffect(() => {
    if (visible) setQuery(trigger?.query ?? "");
  }, [trigger?.query, visible]);

  const isDocLinkMode = kind === "wikilink" || kind === "mention" || kind === "blockref";
  const offlineSearch = useOfflineSearch(visible && isDocLinkMode ? query.trim() : "", 15);
  const untitledLabel = t("common.untitled");

  const docCandidates = useMemo(
    () =>
      isDocLinkMode
        ? buildDocCandidates(currentDocumentId, offlineSearch.results, workspaceDocs, query, untitledLabel)
        : [],
    [currentDocumentId, isDocLinkMode, offlineSearch.results, query, untitledLabel, workspaceDocs],
  );
  const tagCandidates = useMemo(
    () => (kind === "tag" ? buildTagCandidates(workspaceDocs, query) : []),
    [kind, query, workspaceDocs],
  );

  const handleSelectDoc = (candidate: DocCandidate): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    onInsertText(`[[${candidate.title}]] `, trigger?.from, trigger?.to);
    onClose();
  };
  const handleSelectTag = (tag: string): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    onInsertText(`#${tag} `, trigger?.from, trigger?.to);
    onClose();
  };
  const handleSelectBlock = (command: MobileEditorCommand): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    if (trigger && trigger.kind === "slash") onInsertText("", trigger.from, trigger.to);
    onExecCommand(command);
    onClose();
  };

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      title={t(resolveTriggerSheetTitleKey(kind))}
      detent="half"
      testID="doc-trigger-sheet"
    >
      {kind !== "slash" ? (
        <View
          style={[
            styles.searchBox,
            { backgroundColor: theme.colors.subtleSurface, borderRadius: theme.radii.control },
          ]}
        >
          <MagnifierIcon size={18} color={theme.colors.statusIconForeground} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={kind === "tag" ? t("document.addTagPlaceholder") : t("editor.filterWorkspaceDocs")}
            placeholderTextColor={theme.colors.mutedForeground}
            cursorColor={theme.colors.actionTint}
            keyboardAppearance={theme.isDark ? "dark" : "light"}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.searchInput, { color: theme.colors.foreground }]}
          />
        </View>
      ) : null}

      {isDocLinkMode ? <TriggerDocCandidatesList candidates={docCandidates} onSelect={handleSelectDoc} /> : null}
      {kind === "tag" ? (
        <TriggerTagCandidatesList
          cleanTagQuery={query.replace(/^#/, "").replace(/\s+/g, "-").trim()}
          tagCandidates={tagCandidates}
          onSelectTag={handleSelectTag}
        />
      ) : null}
      {kind === "slash" ? (
        <View style={styles.list}>
          {SLASH_BLOCK_OPTIONS.map((opt, idx) => (
            <MobileRow
              key={opt.id}
              surface="popover"
              title={t(opt.titleKey)}
              subtitle={t(opt.descKey)}
              leading={renderBlockOptionIcon(opt.command, theme.colors.actionTint)}
              showDivider={idx < SLASH_BLOCK_OPTIONS.length - 1}
              onPress={() => handleSelectBlock(opt.command)}
            />
          ))}
        </View>
      ) : null}
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    minHeight: 44,
    gap: 8,
    marginBottom: 8,
  },
  searchInput: { flex: 1, fontSize: 15, lineHeight: 20, paddingVertical: 8 },
  list: { marginHorizontal: -16 },
});
