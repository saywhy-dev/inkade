import type { AdeThreadBinding, AgentSteeringNote, SteeringNoteId } from "@inkade/core";
import type { ThreadBindingStore } from "./thread-sync.ts";
import { AGENT_STEERING_MODES } from "@inkade/core";

/**
 * Extracts undelivered steering notes from a binding queue, prioritizing `interrupt` notes
 * before `queued` notes while preserving chronological order within each priority tier.
 */
export function getPendingSteeringNotes(
  binding: Pick<AdeThreadBinding, "steeringQueue">,
): readonly AgentSteeringNote[] {
  const queue = binding.steeringQueue ?? [];
  const pending = queue.filter((note) => note.deliveredAt == null);
  return [...pending].sort((a, b) => {
    if (a.mode !== b.mode) {
      return a.mode === AGENT_STEERING_MODES.byKey.Interrupt ? -1 : 1;
    }
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
      return ta - tb;
    }
    return a.id.localeCompare(b.id);
  });
}

function stripControlChars(value: string, keepNewlines: boolean): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (keepNewlines && code === 0x0a) {
      out += "\n";
    } else if (keepNewlines && code === 0x0d) {
      if (value.charCodeAt(i + 1) !== 0x0a) {
        out += "\n";
      }
    } else if (code < 0x20 || code === 0x7f) {
      continue;
    } else {
      out += value[i]!;
    }
  }
  return out;
}

function sanitizeSteeringAttr(value: string): string {
  return stripControlChars(value, false)
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function sanitizeSteeringBody(value: string): string {
  return stripControlChars(value, true).replace(
    /<\/?\s*user_steering_message\b[^<>]*>?/gi,
    (match) => match.replace(/</g, "&lt;").replace(/>/g, "&gt;"),
  );
}

/**
 * Formats pending human steering notes for injection into a live ADE thread turn.
 */
export function formatSteeringPromptAppendix(notes: readonly AgentSteeringNote[]): string {
  if (notes.length === 0) return "";
  const lines = ["## Human Steering Notes"];
  for (const note of notes) {
    const tag = note.mode === AGENT_STEERING_MODES.byKey.Interrupt ? "[INTERRUPT]" : "[QUEUED]";
    const mode = sanitizeSteeringAttr(note.mode);
    const timestamp = sanitizeSteeringAttr(note.createdAt);
    const body = sanitizeSteeringBody(note.text);
    lines.push(
      `${tag}\n<user_steering_message mode="${mode}" timestamp="${timestamp}">\n${body}\n</user_steering_message>`,
    );
  }
  return lines.join("\n");
}

/**
 * Marks the specified steering note IDs as delivered on the server binding record.
 */
export async function markSteeringNotesDelivered(
  store: ThreadBindingStore,
  binding: Pick<AdeThreadBinding, "id" | "steeringQueue">,
  noteIds: readonly SteeringNoteId[],
  deliveredAt = new Date().toISOString(),
): Promise<AdeThreadBinding | null> {
  if (noteIds.length === 0) return null;
  const targetSet = new Set(noteIds);
  const currentQueue = binding.steeringQueue ?? [];
  let changed = false;

  const nextQueue = currentQueue.map((note) => {
    if (targetSet.has(note.id) && note.deliveredAt == null) {
      changed = true;
      return { ...note, deliveredAt };
    }
    return note;
  });

  if (!changed) return null;
  return store.updateThreadBinding(binding.id, {
    steeringQueue: nextQueue,
    lastSyncedAt: deliveredAt,
  });
}

/**
 * Delivers all pending steering notes on a binding via `deliver` and marks them delivered.
 */
export async function deliverPendingSteeringNotes(
  store: ThreadBindingStore,
  binding: Pick<AdeThreadBinding, "id" | "steeringQueue">,
  deliver: (notes: readonly AgentSteeringNote[], formattedPrompt: string) => Promise<void>,
  options: { readonly now?: (() => string) | undefined } = {},
): Promise<{
  readonly delivered: readonly AgentSteeringNote[];
  readonly binding: AdeThreadBinding | null;
}> {
  const pending = getPendingSteeringNotes(binding);
  if (pending.length === 0) {
    return { delivered: [], binding: null };
  }

  const prompt = formatSteeringPromptAppendix(pending);
  await deliver(pending, prompt);
  const ts = options.now ? options.now() : new Date().toISOString();
  const updated = await markSteeringNotesDelivered(
    store,
    binding,
    pending.map((n) => n.id),
    ts,
  );
  return { delivered: pending, binding: updated };
}
