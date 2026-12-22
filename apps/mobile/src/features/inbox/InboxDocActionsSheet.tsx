import { resolveDocumentDisplayTitle, type DocumentSummary } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ArchiveDownIcon } from "@solar-icons/react-native/linear/archive-down";
import { ClockCircleIcon } from "@solar-icons/react-native/linear/clock-circle";
import { MoveToFolderIcon } from "@solar-icons/react-native/linear/move-to-folder";
import { NotesIcon } from "@solar-icons/react-native/linear/notes";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React from "react";
import { StyleSheet, View } from "react-native";
import {
  InsetGroup,
  MobileBottomSheet,
  MobileRow,
  useSerialSheetTransition,
} from "../../components/native/index.ts";
import { buildMobileDocumentRoutePath } from "../../shell/deep-link-mapper.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { ClipReaderSheet } from "./ClipReaderSheet.tsx";
import { InboxArchiveNoteSheet } from "./InboxArchiveNoteSheet.tsx";
import { InboxSpacePickerSheet } from "./InboxSpacePickerSheet.tsx";
import type { useInboxTabState } from "./useInboxTabState.ts";
import type { useRouter } from "expo-router";

export interface InboxDocActionsSheetProps {
  readonly visible: boolean;
  readonly document: DocumentSummary | null;
  readonly isOperatorReadOnly?: boolean | undefined;
  readonly onClose: () => void;
  readonly onArchive: (doc: DocumentSummary) => void;
  readonly onArchiveNote: (doc: DocumentSummary) => void;
  readonly onSnooze: (doc: DocumentSummary) => void;
  readonly onMove: (doc: DocumentSummary) => void;
  readonly onTrash: (doc: DocumentSummary) => void;
}

/**
 * Explicit discoverable action menu for an Inbox document row, pairing with swipe gestures
 * so triage actions never rely solely on hidden gestures.
 */
function InboxDocActionsSheet({
  visible,
  document,
  isOperatorReadOnly = false,
  onClose,
  onArchive,
  onArchiveNote,
  onSnooze,
  onMove,
  onTrash,
}: InboxDocActionsSheetProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (!document) {
    return (
      <MobileBottomSheet visible={false} onClose={onClose} detent="compact">
        <View />
      </MobileBottomSheet>
    );
  }

  const title = resolveDocumentDisplayTitle(document, t("document.untitledPlaceholder"));
  const surface = theme.isDark ? "elevated" : "canvas";
  const rows = [
    {
      key: "archive",
      testID: "inbox-doc-action-archive",
      label: t("mobile.inbox.swipeArchive"),
      icon: <ArchiveDownIcon size={20} color={theme.colors.success} />,
      onPress: () => {
        onClose();
        onArchive(document);
      },
    },
    {
      key: "archive-note",
      testID: "inbox-doc-action-archive-note",
      label: t("mobile.inbox.leaveArchiveNote"),
      icon: <NotesIcon size={20} color={theme.colors.statusIconForeground} />,
      onPress: () => {
        onClose();
        onArchiveNote(document);
      },
    },
    {
      key: "snooze",
      testID: "inbox-doc-action-snooze",
      label: t("mobile.inbox.triageLater"),
      icon: <ClockCircleIcon size={20} color={theme.colors.warning} />,
      onPress: () => {
        onClose();
        onSnooze(document);
      },
    },
    {
      key: "move",
      testID: "inbox-doc-action-move",
      label: t("mobile.inbox.triageMoveSpace"),
      icon: <MoveToFolderIcon size={20} color={theme.colors.actionTint} />,
      onPress: () => {
        onClose();
        onMove(document);
      },
    },
    {
      key: "trash",
      testID: "inbox-doc-action-trash",
      label: t("mobile.inbox.swipeTrash"),
      icon: <TrashBinMinimalisticIcon size={20} color={theme.colors.destructive} />,
      onPress: () => {
        onClose();
        onTrash(document);
      },
    },
  ];

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="compact"
      scrollable={false}
      title={t("mobile.inbox.moreActionsTitle")}
      subtitle={title}
      testID="inbox-doc-actions-sheet"
    >
      <View style={styles.body}>
        <InsetGroup surface={surface} padding={16}>
          {rows.map((row, idx) => (
            <MobileRow
              key={row.key}
              testID={row.testID}
              inset="none"
              surface={surface}
              title={row.label}
              leading={row.icon}
              disabled={isOperatorReadOnly}
              showDivider={idx < rows.length - 1}
              onPress={row.onPress}
            />
          ))}
        </InsetGroup>
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingBottom: 16 },
});

/**
 * Serialized bottom-sheet host for Inbox so at most one sheet is ever open at a time.
 */
export function InboxSheetsHost({
  state,
  router,
}: {
  readonly state: ReturnType<typeof useInboxTabState>;
  readonly router: ReturnType<typeof useRouter>;
}): React.ReactElement {
  let desiredSheet: "archiveNote" | "move" | "docActions" | "clip" | null = null;
  if (state.archiveNoteTarget) desiredSheet = "archiveNote";
  else if (state.movingDoc) desiredSheet = "move";
  else if (state.docActionsTarget) desiredSheet = "docActions";
  else if (state.activeClip) desiredSheet = "clip";
  const activeSheet = useSerialSheetTransition(desiredSheet);

  return (
    <>
      <ClipReaderSheet
        clip={state.activeClip}
        visible={activeSheet === "clip"}
        onClose={() => state.setActiveClip(null)}
        onArchive={(doc) => void state.actions.archiveDoc(doc)}
        onArchiveNote={state.handleOpenArchiveNote}
        onReadLater={(doc) => void state.actions.snoozeForLater(doc)}
        onMoveSpace={state.handleMoveFromClipSheet}
        onOpenFullDoc={(clip) => router.push(buildMobileDocumentRoutePath(clip.id))}
      />
      <InboxDocActionsSheet
        visible={activeSheet === "docActions"}
        document={state.docActionsTarget}
        isOperatorReadOnly={state.isOperatorReadOnly}
        onClose={() => state.setDocActionsTarget(null)}
        onArchive={(doc) => void state.actions.archiveDoc(doc)}
        onArchiveNote={state.handleOpenArchiveNote}
        onSnooze={(doc) => void state.actions.snoozeForLater(doc)}
        onMove={state.setMovingDoc}
        onTrash={(doc) => void state.actions.trashDoc(doc)}
      />
      <InboxSpacePickerSheet
        visible={activeSheet === "move"}
        spaces={state.activeSpaces}
        currentSpaceId={state.movingDoc?.spaceId ?? null}
        onClose={() => state.setMovingDoc(null)}
        onSelectSpace={(space) => {
          if (state.movingDoc) {
            void state.actions.moveToSpace(state.movingDoc, space);
          }
        }}
      />
      <InboxArchiveNoteSheet
        visible={activeSheet === "archiveNote"}
        document={state.archiveNoteTarget}
        saving={state.savingArchiveNote}
        errorMessage={state.archiveNoteError}
        onSave={state.handleSaveArchiveNote}
        onClose={state.closeArchiveNote}
      />
    </>
  );
}
