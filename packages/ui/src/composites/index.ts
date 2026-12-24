// Zero-business pure UI composites: no domain packages or router dependency.
export {
  BoardLane,
  type BoardLaneProps,
  BoardTrack,
  type BoardTrackProps,
} from "./BoardLane.tsx";
export {
  ConfirmActionDialog,
  type ConfirmActionDialogProps,
} from "./ConfirmActionDialog.tsx";
export { CopyableField, type CopyableFieldProps } from "./CopyableField.tsx";
export {
  EditorPopoverSurface,
  type EditorPopoverDensity,
  type EditorPopoverSurfaceProps,
} from "./EditorPopoverSurface.tsx";
export {
  EmptyState,
  type EmptyStateProps,
  SettingsEmptyCard,
  type SettingsEmptyCardProps,
} from "./EmptyState.tsx";
export {
  EntityPickerPopover,
  type EntityPickerMultiProps,
  type EntityPickerOption,
  type EntityPickerPopoverBaseProps,
  type EntityPickerPopoverProps,
  type EntityPickerSingleProps,
} from "./EntityPickerPopover.tsx";
export {
  FloatingBulkActionBar,
  type FloatingBulkActionBarProps,
} from "./FloatingBulkActionBar.tsx";
export {
  HostKindPicker,
  type HostKindOption,
  type HostKindPickerProps,
} from "./HostKindPicker.tsx";
export {
  InlineCallout,
  type InlineCalloutProps,
  type InlineCalloutTone,
} from "./InlineCallout.tsx";
export {
  KbdChordGroup,
  type KbdChordGroupProps,
  type KbdChordSize,
} from "./KbdChordGroup.tsx";
export {
  KeyValueGrid,
  type KeyValueGridProps,
  type KeyValueRow,
} from "./KeyValueGrid.tsx";
export {
  MonoPreviewBlock,
  type MonoPreviewBlockProps,
} from "./MonoPreviewBlock.tsx";
export {
  createInkadeNotifier,
  ERROR_CATEGORY_KEY_MAP,
  ERROR_CODE_KEY_MAP,
  inkadeNotifier,
  isUnknownWriteOutcomeLike,
  presentUserFacingError,
  redactTechnicalDetail,
  resolveUserFacingError,
  UI_ERROR_CATEGORIES,
  UI_ERROR_CODE_METADATA,
  type ActionToastOptions,
  type InkadeNotifier,
  type PresentUserFacingErrorOptions,
  type ResolvedUserFacingError,
  type ToastManagerLike,
  type UiErrorCategory,
  type UiErrorMetadata,
  type UndoToastActionOptions,
} from "./notifier.ts";
export {
  PaneHeader,
  type PaneHeaderProps,
} from "./PaneHeader.tsx";
export {
  SecretInput,
  type SecretInputProps,
} from "./SecretInput.tsx";
export {
  SelectPopoverList,
  type SelectPopoverCreateOption,
  type SelectPopoverListProps,
  type SelectPopoverOption,
} from "./SelectPopoverList.tsx";
export {
  FilterSelect,
  type FilterSelectProps,
  OptionalSelect,
  type OptionalSelectProps,
  type SelectOption,
} from "./optional-select.tsx";
export {
  DangerZone,
  type DangerZoneProps,
  SettingRow,
  type SettingRowProps,
  SettingsDisclosure,
  type SettingsDisclosureProps,
  SettingsGroup,
  type SettingsGroupProps,
  SettingsSectionHeader,
  type SettingsSectionHeaderProps,
} from "./SettingRow.tsx";
export {
  SidebarHoverPeek,
  type SidebarHoverPeekProps,
} from "./SidebarHoverPeek.tsx";
export {
  StepperNumberInput,
  type StepperNumberInputProps,
} from "./StepperNumberInput.tsx";
export {
  TagChipsInput,
  type TagChipsInputHandle,
  type TagChipsInputProps,
  type TagSuggestionItem,
} from "./TagChipsInput.tsx";
