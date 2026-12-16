import type {
  AppendDailyOfflinePayload,
  ClipperOfflineQueueItemError,
} from "../shared/storage/types.ts";
import { formatQueueItemErrorText } from "./offline-queue-policy.ts";

export function buildDailyAppendMarkdown(payload: AppendDailyOfflinePayload): string {
  return payload.customMarkdown?.trim() || `- [[${payload.title}]] ([source](${payload.url})) #clip`;
}

export interface OfflineMarkdownEntrySpec {
  readonly heading: string;
  readonly url?: string | undefined;
  readonly host?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly error: ClipperOfflineQueueItemError | null;
  readonly sections?: readonly string[] | undefined;
}

/** Renders any offline queue item uniformly as recoverable Markdown. */
export function assembleOfflineQueueMarkdown(spec: OfflineMarkdownEntrySpec): string {
  const lines: string[] = [`# ${spec.heading}`, ""];
  if (spec.url) lines.push(`- URL: ${spec.url}`);
  if (spec.host) lines.push(`- Host: ${spec.host}`);
  if (spec.tags && spec.tags.length > 0) {
    lines.push(`- Tags: ${spec.tags.map((tag) => `#${tag}`).join(" ")}`);
  }
  const errSummary = formatQueueItemErrorText(
    { lastError: spec.error },
    { includeHttpPrefix: true, includeCode: true },
  );
  if (errSummary) {
    lines.push(`- Error: ${errSummary}`);
  }
  for (const section of spec.sections ?? []) {
    if (section.trim()) {
      lines.push("");
      lines.push(section);
    }
  }
  return lines.join("\n").trimEnd();
}
