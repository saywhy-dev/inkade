// Lightweight @inkade/ui primitives entry point for browser extensions and thin hosts.
// Keeps TipTap, Mermaid, Shiki, Yjs, and d3-force out of the extension bundle graph.

export {
  INKADE_BREAKPOINTS,
  INKADE_MEDIA_QUERIES,
} from "../lib/breakpoints.ts";
export { clamp, cn, prefersReducedMotion } from "../lib/utils.ts";
export { saveBlob } from "../lib/download.ts";
export { useOverflowFadeX, type OverflowFadeXState } from "../lib/use-overflow-fade-x.ts";
export {
  Badge,
  type BadgeProps,
  type BadgeSize,
  type BadgeVariant,
} from "../control-ui/adapters/inkade-badge.tsx";
export {
  Button,
  ButtonLabel,
  type ButtonLabelProps,
  type ButtonProps,
  type ButtonSize,
  type ButtonVariant,
} from "../control-ui/adapters/inkade-button.tsx";
export {
  INKADE_UI_OVERLAY_ATTR,
  InkadePaperScopeProvider,
  InkadePortal,
  isInsideInkadeOverlay,
  OVERLAY_OWNER_ATTR,
  useOverlayDismiss,
  useSkinScopeAttributes,
  type InkadePortalProps,
  type InkadeSkinScopeAttributes,
  type UseOverlayDismissOptions,
  type UseSkinScopeAttributesOptions,
} from "../lib/overlay.ts";
export {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardPanel,
  type CardProps,
  type CardSurface,
  CardTitle,
} from "../control-ui/adapters/inkade-card.tsx";
export { Checkbox, type CheckboxProps } from "@ctrl-ui/react/ui/checkbox";
export {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ctrl-ui/react/ui/collapsible";
export {
  ColorSwatchPicker,
  type ColorSwatchLayout,
  type ColorSwatchOption,
  type ColorSwatchPickerProps,
  type ColorSwatchSelectionMode,
  type ColorSwatchSize,
} from "./color-swatch-picker.tsx";
export { CopyButton, type CopyButtonProps } from "./copy-button.tsx";
export {
  DropIndicator,
  type DropIndicatorOrientation,
  type DropIndicatorPlacement,
  type DropIndicatorProps,
} from "./drop-indicator.tsx";
export {
  FilterChip,
  type FilterChipProps,
  type FilterChipShape,
  type FilterChipSize,
  type FilterChipVariant,
} from "./filter-chip.tsx";
export {
  Field,
  FieldControl,
  FieldDescription,
  FieldError,
  FieldItem,
  FieldLabel,
} from "@ctrl-ui/react/ui/field";
export {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useFormField,
} from "./form.tsx";
export {
  computeGlideRect,
  GlideHighlight,
  type GlideHighlightProps,
  type GlideRect,
} from "./glide-highlight.tsx";
export {
  getSemanticHueEntry,
  isSemanticHue,
  SEMANTIC_HUES,
  SEMANTIC_PALETTE,
  type SemanticHue,
  type SemanticPaletteEntry,
} from "../theme/semantic-palette.ts";
export {
  GridDisclosure,
  type GridDisclosureDuration,
  type GridDisclosureProps,
} from "./grid-disclosure.tsx";
export {
  ALMOST_READY_THRESHOLD,
  advanceHoldProgress,
  DEFAULT_HOLD_DURATION_MS,
  HoldConfirmButton,
  type HoldConfirmButtonProps,
  type HoldConfirmSize,
} from "./hold-confirm-button.tsx";
export {
  Input,
  type InputProps,
  type InputSize,
} from "../control-ui/adapters/inkade-input.tsx";
export { Kbd, KbdGroup } from "@ctrl-ui/react/ui/kbd";
export {
  LiveRegion,
  useLiveAnnounce,
  type LiveRegionPoliteness,
  type LiveRegionProps,
  type UseLiveAnnounceResult,
} from "./live-announcer.tsx";
export {
  type OptionPillColor,
  PROPERTY_OPTION_COLOR_STYLES,
  PropertyOptionPill,
  type PropertyOptionColorStyle,
  type PropertyOptionPillProps,
  getPropertyOptionColorStyle,
} from "./property-option-pill.tsx";
export {
  clampScrubValue,
  ScrubInput,
  type ScrubInputProps,
} from "./scrub-input.tsx";
export {
  findClosestScrollAreaViewport,
  isScrollAreaViewport,
  ScrollArea,
  type ScrollAreaProps,
} from "../control-ui/adapters/inkade-scroll-area.tsx";
export {
  SegmentedControl,
  SegmentedControlItem,
  type SegmentedControlSize,
  segmentedControlIndicatorSurfaceClassName,
  segmentedControlItemLayoutClassName,
  segmentedControlItemSizeClassNames,
} from "./segmented-control.tsx";
export {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  type SelectPopupProps,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "../control-ui/adapters/inkade-select.tsx";
export { Separator } from "@ctrl-ui/react/ui/separator";
export { Skeleton } from "@ctrl-ui/react/ui/skeleton";
export {
  getSpaceColorToken,
  isEmojiIcon,
  resolveSpaceIconComponent,
  SPACE_COLOR_NAMES,
  SPACE_COLOR_PALETTE,
  SPACE_ICON_NAMES,
  SPACE_ICON_REGISTRY,
  SpaceColorBadge,
  type SpaceColorBadgeProps,
  type SpaceColorName,
  type SpaceColorToken,
  SpaceIcon,
  type SpaceIconName,
  SpaceIconPicker,
  type SpaceIconPickerProps,
  type SpaceIconProps,
  type SpaceIconSize,
  type SpaceIconTone,
} from "./space-icon.tsx";
export { Spinner, type SpinnerProps } from "../control-ui/adapters/inkade-spinner.tsx";
export {
  StatusDot,
  type StatusDotProps,
  type StatusDotSize,
  type StatusDotTone,
} from "./status-dot.tsx";
export {
  splitStreamTail,
  StreamText,
  type StreamTextProps,
} from "./stream-text.tsx";
export { Switch, type SwitchProps } from "@ctrl-ui/react/ui/switch";
export {
  Tabs,
  TabsContent,
  TabsList,
  TabsPanel,
  TabsTab,
  TabsTrigger,
  type TabsSize,
  type TabsVariant,
} from "../control-ui/adapters/inkade-tabs.tsx";
export {
  computeVisibleTagCount,
  TAG_OVERFLOW_PILL_BASE_CLASS,
  TAG_OVERFLOW_PILL_SIZE_CLASS,
  TagList,
  type TagListProps,
} from "./tag-list.tsx";
export {
  getTagColor,
  normalizeTagName,
  TagPill,
  type TagPillProps,
} from "./tag-pill.tsx";
export {
  AdePlatformBadge,
  type AdePlatformBadgeProps,
  DocumentKindIcon,
  type DocumentKindIconProps,
  getHostToneStyle,
  HOST_TONE_STYLES,
  type HostToneStyle,
  type UiDocumentKind,
  type UiHostBadgeTone,
} from "./domain-badges.tsx";
export {
  TaskCheckbox,
  type TaskCheckboxProps,
  type TaskCheckboxVariant,
} from "./task-checkbox.tsx";
export { Textarea, type TextareaProps } from "../control-ui/adapters/inkade-textarea.tsx";
export {
  computeElapsedSecondsFromIso,
  formatElapsedTimer,
  getThinkingDotDelayStep,
  ThinkingIndicator,
  type ThinkingIndicatorProps,
  type ThinkingIndicatorSize,
} from "./thinking-indicator.tsx";
export {
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
  ToolbarInput,
  ToolbarLink,
  ToolbarSeparator,
} from "@ctrl-ui/react/ui/toolbar";
export {
  Tooltip,
  TooltipContent,
  type TooltipContentProps,
  TooltipCreateHandle,
  TooltipProvider,
  TooltipTrigger,
} from "../control-ui/adapters/inkade-tooltip.tsx";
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
} from "../control-ui/adapters/inkade-table.tsx";
export {
  Empty,
  EmptyContent,
  EmptyDescription,
  type EmptyDensity,
  EmptyHeader,
  EmptyMedia,
  type EmptyProps,
  type EmptySurface,
  EmptyTitle,
} from "../control-ui/adapters/inkade-empty.tsx";
export {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  type DialogPanelProps,
  DialogPopup,
  type DialogPopupProps,
  DialogTitle,
  DialogTrigger,
} from "../control-ui/adapters/inkade-dialog.tsx";
export {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPanel,
  AlertDialogPopup,
  type AlertDialogPopupProps,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../control-ui/adapters/inkade-alert-dialog.tsx";
export {
  Drawer,
  DrawerBar,
  DrawerClose,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerPanel,
  type DrawerPanelProps,
  type DrawerPanelScroll,
  DrawerPopup,
  type DrawerPopupProps,
  type DrawerPosition,
  type DrawerSide,
  type DrawerSurface,
  type DrawerVariant,
  DrawerTitle,
  DrawerTrigger,
} from "../control-ui/adapters/inkade-drawer.tsx";
export {
  Popover,
  PopoverAnchor,
  PopoverClose,
  PopoverDescription,
  PopoverHeader,
  PopoverPopup,
  type PopoverPopupProps,
  PopoverTitle,
  PopoverTrigger,
} from "../control-ui/adapters/inkade-popover.tsx";
export {
  Menu,
  MenuCheckboxItem,
  type MenuCheckboxItemProps,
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
} from "../control-ui/adapters/inkade-menu.tsx";
export {
  ContextMenu,
  ContextMenuCheckboxItem,
  type ContextMenuCheckboxItemProps,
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
} from "../control-ui/adapters/inkade-context-menu.tsx";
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
} from "../control-ui/adapters/inkade-command.tsx";
export {
  toastManager,
  ToastProvider,
  type ToastProviderProps,
} from "../control-ui/adapters/inkade-toast.tsx";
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
} from "../control-ui/skin.tsx";
