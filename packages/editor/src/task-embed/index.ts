export { InkadeTaskBlock, type InkadeTaskBlockProps } from "./InkadeTaskBlock.tsx";
export {
  createInkadeTaskExtension,
  InkadeTaskExtension,
  type InkadeTaskAttrs,
  type InkadeTaskExtensionOptions,
} from "./inkade-task-extension.ts";
export {
  findActiveChecklistItem,
  promoteChecklistItemToTask,
  replaceChecklistItemWithTaskEmbed,
  type ActiveChecklistItemInfo,
  type PromoteChecklistItemOutcome,
} from "./checklist-promote.ts";
export type {
  PromoteChecklistToTaskHandler,
  PromotedTaskEmbedResult,
  QuickCreateTaskEmbedHandler,
  TaskEmbedSummary,
} from "../core/task-embed-types.ts";
