// Icons
export {
  AntigravityLogo,
  AtSignIcon,
  CaseSensitiveIcon,
  ClaudeCodeLogo,
  CodexLogo,
  CopilotLogo,
  CornerDownLeftIcon,
  CursorLogo,
  DEFAULT_INKADE_ICON_PACK_ID,
  DEFAULT_INKADE_ICON_PACK_PREFERENCE,
  GeminiLogo,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  HOST_BRAND_MAP,
  HOST_BRAND_REGISTRY,
  HostBrandIcon,
  ImageOffIcon,
  INKADE_ICON_NAMES,
  INKADE_ICON_PACK_IDS,
  INKADE_ICON_PACK_PREFERENCES,
  InkadeIcon,
  isInkadeIconPackId,
  isInkadeIconPackPreference,
  KNOWN_BRAND_HOST_KINDS,
  ListTreeIcon,
  McpLogo,
  normalizeHostSlug,
  OpenCodeLogo,
  PiLogo,
  resolveEffectiveIconPackId,
  resolveHostBrand,
  SigmaIcon,
  SKIN_DEFAULT_ICON_PACKS,
  SlashIcon,
  TerminalPromptIcon,
  useIconPack,
  WebhookIcon,
  type BrandIconProps,
  type HostBadgeTone,
  type HostBrandDescriptor,
  type HostBrandIconComponent,
  type HostBrandIconProps,
  type InkadeDynamicIconProps,
  type InkadeIconComponent,
  type InkadeIconContextValue,
  type InkadeIconName,
  type InkadeIconPack,
  type InkadeIconPackId,
  type InkadeIconPackPreference,
  type InkadeIconProps,
  type SolarCustomIconProps,
} from "./icons/index.ts";

// Utilities & Breakpoints
export { INKADE_BREAKPOINTS, INKADE_MEDIA_QUERIES } from "./lib/breakpoints.ts";
export { saveBlob } from "./lib/download.ts";
export { normalizeTagKey, stripTagPrefix } from "./lib/tag.ts";
export { useReducedMotion } from "./lib/use-reduced-motion.ts";
export { useResolvedTheme, type ResolvedUiTheme } from "./lib/use-resolved-theme.ts";
export { clamp, cn, prefersReducedMotion } from "./lib/utils.ts";
export {
  getSemanticHueEntry,
  SEMANTIC_HUES,
  SEMANTIC_PALETTE,
  type SemanticHue,
  type SemanticPaletteEntry,
} from "./theme/semantic-palette.ts";

// UI Primitives
export {
  Autocomplete,
  AutocompleteClear,
  AutocompleteCollection,
  AutocompleteEmpty,
  AutocompleteGroup,
  AutocompleteGroupLabel,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
  AutocompletePrimitive,
  AutocompleteRow,
  AutocompleteSeparator,
  AutocompleteStatus,
  AutocompleteTrigger,
  AutocompleteValue,
  useAutocompleteFilter,
} from "./primitives/autocomplete.tsx";
export {
  Badge,
  type BadgeProps,
  type BadgeSize,
  type BadgeVariant,
} from "./primitives/index.ts";
export {
  Button,
  ButtonLabel,
  type ButtonLabelProps,
  type ButtonProps,
  type ButtonSize,
  type ButtonVariant,
} from "./primitives/index.ts";
export { Checkbox, type CheckboxProps } from "./primitives/index.ts";
export {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "./primitives/index.ts";
export { CopyButton, type CopyButtonProps } from "./primitives/copy-button.tsx";
export {
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldItem,
  FieldLabel,
} from "./primitives/index.ts";
export {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useFormField,
} from "./primitives/form.tsx";
export {
  computeGlideRect,
  GLIDE_HIGHLIGHT_SUPPRESS_CLASS,
  GlideHighlight,
  type GlideHighlightProps,
  type GlideRect,
} from "./primitives/glide-highlight.tsx";
export { GridDisclosure, type GridDisclosureProps } from "./primitives/grid-disclosure.tsx";
export {
  ALMOST_READY_THRESHOLD,
  advanceHoldProgress,
  DEFAULT_HOLD_DURATION_MS,
  HoldConfirmButton,
  type HoldConfirmButtonProps,
  type HoldConfirmSize,
} from "./primitives/hold-confirm-button.tsx";
export {
  Input,
  type InputProps,
  type InputSize,
} from "./primitives/index.ts";
export { Kbd, KbdGroup } from "./primitives/index.ts";
export {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
  PreviewCard,
  PreviewCardPopup,
  PreviewCardPrimitive,
  PreviewCardTrigger,
} from "./primitives/preview-card.tsx";
export {
  getPropertyOptionColorStyle,
  PROPERTY_OPTION_COLOR_STYLES,
  PropertyOptionPill,
  type OptionPillColor,
  type PropertyOptionColorStyle,
  type PropertyOptionPillProps,
} from "./primitives/property-option-pill.tsx";
export {
  clampPaneWidth,
  ResizeHandle,
  useResizablePane,
  type ResizeHandleProps,
  type UseResizablePaneOptions,
  type UseResizablePaneResult,
} from "./primitives/resize-handle.tsx";
export { clampScrubValue, ScrubInput, type ScrubInputProps } from "./primitives/scrub-input.tsx";
export {
  SegmentedControl,
  SegmentedControlItem,
  segmentedControlIndicatorSurfaceClassName,
  segmentedControlItemLayoutClassName,
  segmentedControlItemSizeClassNames,
  type SegmentedControlSize,
} from "./primitives/segmented-control.tsx";
export { Separator } from "./primitives/index.ts";
export { Skeleton } from "./primitives/index.ts";
export {
  getSpaceColorToken,
  isEmojiIcon,
  resolveSpaceIconComponent,
  SPACE_COLOR_NAMES,
  SPACE_COLOR_PALETTE,
  SPACE_ICON_NAMES,
  SPACE_ICON_REGISTRY,
  SpaceColorBadge,
  SpaceIcon,
  SpaceIconPicker,
  type SpaceColorBadgeProps,
  type SpaceColorName,
  type SpaceColorToken,
  type SpaceIconName,
  type SpaceIconPickerProps,
  type SpaceIconProps,
  type SpaceIconSize,
  type SpaceIconTone,
} from "./primitives/space-icon.tsx";
export { Spinner, type SpinnerProps } from "./primitives/index.ts";
export { splitStreamTail, StreamText, type StreamTextProps } from "./primitives/stream-text.tsx";
export { Switch, type SwitchProps } from "./primitives/index.ts";
export { computeVisibleTagCount, TagList, type TagListProps } from "./primitives/tag-list.tsx";
export {
  AdePlatformBadge,
  DocumentKindIcon,
  getHostToneStyle,
  getTagColor,
  getTagIconName,
  HOST_TONE_STYLES,
  normalizeTagName,
  TagPill,
  type AdePlatformBadgeProps,
  type DocumentKindIconProps,
  type HostToneStyle,
  type TagConName,
  type TagPillProps,
  type UiDocumentKind,
  type UiHostBadgeTone,
} from "./primitives/index.ts";
export { Textarea, type TextareaProps } from "./primitives/index.ts";
export {
  computeElapsedSecondsFromIso,
  formatElapsedTimer,
  getThinkingDotDelayStep,
  ThinkingIndicator,
  type ThinkingIndicatorProps,
  type ThinkingIndicatorSize,
} from "./primitives/thinking-indicator.tsx";
export {
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
  ToolbarInput,
  ToolbarLink,
  ToolbarSeparator,
} from "./primitives/index.ts";
export {
  Tooltip,
  TooltipContent,
  TooltipCreateHandle,
  TooltipProvider,
  TooltipTrigger,
} from "./primitives/index.ts";
export {
  buildControlUiLabels,
  CONTROL_UI_LABEL_KEYS,
  type ControlUiLabelName,
  type ControlUiLabels,
  useControlUiLabels,
} from "./control-ui/labels.ts";
export {
  createInkadeSkin,
  DEFAULT_INKADE_SKIN_ID,
  INKADE_SKIN_IDS,
  type InkadeSkinId,
  isInkadeSkinId,
  INKADE_SKIN_ICONS,
  InkadeSkinBoundary,
  inkadeSkin,
  type InkadeSkin,
} from "./control-ui/skin.tsx";
export {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPanel,
  AlertDialogPopup,
  type AlertDialogPopupProps,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "./primitives/index.ts";
export {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  type CardProps,
  CardTitle,
} from "./primitives/index.ts";
export {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandFooter,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  CommandSeparator,
  CommandShortcut,
} from "./primitives/index.ts";
export {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuGroup,
  ContextMenuGroupLabel,
  ContextMenuItem,
  ContextMenuPopup,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubPopup,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "./primitives/index.ts";
export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  type DialogPanelProps,
  DialogPopup,
  type DialogPopupProps,
  DialogTitle,
  DialogTrigger,
} from "./primitives/index.ts";
export {
  Drawer,
  DrawerBar,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerPanel,
  type DrawerPanelProps,
  DrawerPopup,
  type DrawerPopupProps,
  type DrawerPosition,
  type DrawerSide,
  type DrawerSurface,
  type DrawerVariant,
  DrawerTitle,
  DrawerTrigger,
} from "./primitives/index.ts";
export {
  Empty,
  EmptyContent,
  EmptyDescription,
  type EmptyDensity,
  EmptyHeader,
  EmptyMedia,
  type EmptyProps,
  EmptyTitle,
} from "./primitives/index.ts";
export {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  type MenuItemProps,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "./primitives/index.ts";
export {
  Popover,
  PopoverAnchor,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverPopup,
  type PopoverPopupProps,
  PopoverTitle,
  PopoverTrigger,
} from "./primitives/index.ts";
export {
  findClosestScrollAreaViewport,
  isScrollAreaViewport,
  ScrollArea,
  type ScrollAreaProps,
} from "./primitives/index.ts";
export {
  Select,
  SelectContent,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  type SelectPopupProps,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "./primitives/index.ts";
export {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
  type TableProps,
  type TableVariant,
} from "./primitives/index.ts";
export {
  Tabs,
  TabsContent,
  TabsList,
  TabsPanel,
  TabsTab,
  TabsTrigger,
  type TabsSize,
  type TabsVariant,
} from "./primitives/index.ts";
export {
  toastManager,
  ToastProvider,
  type ToastProviderProps,
} from "./primitives/index.ts";
export {
  BoardLane,
  type BoardLaneProps,
  BoardTrack,
  type BoardTrackProps,
  ConfirmActionDialog,
  type ConfirmActionDialogProps,
  CopyableField,
  type CopyableFieldProps,
  DangerZone,
  type DangerZoneProps,
  EditorPopoverSurface,
  type EditorPopoverDensity,
  type EditorPopoverSurfaceProps,
  EmptyState,
  type EmptyStateProps,
  FilterSelect,
  type FilterSelectProps,
  FloatingBulkActionBar,
  type FloatingBulkActionBarProps,
  InlineCallout,
  type InlineCalloutProps,
  type InlineCalloutTone,
  KbdChordGroup,
  type KbdChordGroupProps,
  type KbdChordSize,
  KeyValueGrid,
  type KeyValueGridProps,
  type KeyValueRow,
  MonoPreviewBlock,
  type MonoPreviewBlockProps,
  OptionalSelect,
  type OptionalSelectProps,
  type SelectOption,
  SettingRow,
  type SettingRowProps,
  SettingsEmptyCard,
  type SettingsEmptyCardProps,
  SettingsGroup,
  type SettingsGroupProps,
  SettingsSectionHeader,
  type SettingsSectionHeaderProps,
  SidebarHoverPeek,
  type SidebarHoverPeekProps,
  TagChipsInput,
  type TagChipsInputProps,
  type TagSuggestionItem,
} from "./composites/index.ts";
// High-level Control UI surfaces (web/editor only; never in clipper primitives).
export {
  Calendar,
  type CalendarProps,
  DatePicker,
  type DatePickerProps,
  normalizeTimeHmInput,
  TimePicker,
  type TimePickerProps,
} from "./control-ui/adapters/inkade-calendar.tsx";
export {
  CodeDiff,
  type CodeDiffAnnotation,
  type CodeDiffProps,
  type DiffLineRange,
  type DiffSide,
} from "./control-ui/adapters/inkade-diff.tsx";
export {
  ResizableFloatingPanel,
  type ResizableFloatingPanelProps,
  ResizableHandle,
  type ResizableHandleProps,
  type ResizableLayout,
  ResizablePanel,
  ResizablePanelGroup,
  type ResizablePanelGroupProps,
  type ResizablePanelProps,
  type ResizablePanelSize,
} from "@ctrl-ui/react/ui/resizable";
export {
  Timeline,
  TimelineContent,
  type TimelineContentProps,
  TimelineDescription,
  TimelineIndicator,
  TimelineItem,
  type TimelineItemProps,
  TimelineMeta,
  TimelineSeparator,
  type TimelineState,
  TimelineTitle,
  type TimelineProps,
} from "@ctrl-ui/react/ui/timeline";
