export { detectEditorTrigger, triggersEqual } from "@inkade/core/pure";
export type { TriggerKind, TriggerMatch } from "@inkade/core";
export {
  buildMentionDateTriggerItems,
  computeMentionDateCandidates,
  type MentionDateTriggerCandidate,
} from "./trigger-date-items.ts";
export type {
  MentionDateCandidate,
  MentionDocumentCandidate,
  SlashCommandCategory,
  SlashCommandItem,
  TriggerCandidate,
} from "./types.ts";
export {
  useTriggerNavigation,
  type TriggerKeyboardState,
  type UseTriggerNavigationOptions,
} from "./useTriggerNavigation.ts";
