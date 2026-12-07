export { detectEditorTrigger, triggersEqual, type TriggerKind, type TriggerMatch } from "@inkade/core";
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
