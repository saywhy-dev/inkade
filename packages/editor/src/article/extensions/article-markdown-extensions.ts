/**
 * Single source of truth for article-layer Markdown extensions. The editor composer and the
 * automated roundtrip suite must always exercise exactly the same extension set.
 */
import type { Extensions } from "@tiptap/react";
import { InkadeHighlightMark } from "../../core/extensions/highlight.ts";
import { InkadeTaskExtension } from "../../task-embed/inkade-task-extension.ts";
import { AdeThreadChipExtension } from "./ade-thread-chip-extension.tsx";
import { AgentMentionExtension } from "./agent-mention.tsx";
import { InkadeCalloutExtension } from "./callout.ts";
import { InkadeCodeBlockExtension } from "./code-block.ts";
import { InkadeColumnExtension, InkadeColumnsExtension } from "./columns.ts";
import { InkadeImageExtension } from "./image.ts";
import { InkadeArtifactExtension } from "./inkade-artifact.ts";
import { InkadePendingExtension } from "./inkade-pending.ts";
import { InkadeViewExtension } from "./inkade-view.ts";
import { InkadeInlineMathExtension, InkadeMathBlockExtension } from "./math.ts";
import { InkadeSpeakerNoteExtension } from "./speaker-note.ts";
import { InkadeToggleExtension } from "./toggle.ts";
import { InkadeWikilinkExtension } from "./wikilink.ts";

export const ARTICLE_MARKDOWN_EXTENSIONS = [
  InkadeImageExtension,
  InkadePendingExtension,
  InkadeViewExtension,
  InkadeArtifactExtension,
  InkadeTaskExtension,
  InkadeCodeBlockExtension,
  InkadeCalloutExtension,
  InkadeToggleExtension,
  InkadeColumnsExtension,
  InkadeColumnExtension,
  InkadeMathBlockExtension,
  InkadeInlineMathExtension,
  InkadeSpeakerNoteExtension,
  AdeThreadChipExtension,
  AgentMentionExtension,
  InkadeWikilinkExtension,
  InkadeHighlightMark,
] as const satisfies Extensions;
