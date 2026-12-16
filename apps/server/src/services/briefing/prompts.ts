import { todayLocalDateString, type AgentBriefingJobRecord } from "@inkade/core";
import type { GatheredBriefingEvidence } from "./types.ts";

/** Hard budget for one briefing generation call; the per-job queue must never wedge on a stall. */
export const BRIEFING_GENERATION_TIMEOUT_MS = 90_000;

const BRIEFING_SYSTEM_PROMPT = [
  "You are Inkade's scheduled briefing agent. Write concise, factual Markdown grounded strictly in the provided evidence.",
  "Cite sources inline using [1], [2], etc. Do not invent facts or links not present in the evidence.",
].join("\n");

export interface BriefingPromptInput {
  readonly job: AgentBriefingJobRecord;
  readonly renderedPrompt: string;
  readonly evidence: GatheredBriefingEvidence;
}

/** System + user prompts for one grounded briefing generation call. */
export function buildBriefingPrompts(input: BriefingPromptInput): {
  readonly system: string;
  readonly prompt: string;
} {
  return {
    system: BRIEFING_SYSTEM_PROMPT,
    prompt: [
      `Briefing Job: ${input.job.name}`,
      `Date: ${todayLocalDateString()}`,
      `Instruction: ${input.renderedPrompt}`,
      "",
      "Grounded Evidence:",
      input.evidence.evidencePrompt || "(No evidence items available in authorized scope.)",
    ].join("\n"),
  };
}
