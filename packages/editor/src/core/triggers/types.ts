import type { EditableDocumentKind } from "@inkade/core/pure";
import type {
  AdeKind,
  AdeThreadStatus,
  DocumentKind,
  ThreadBindingId,
  TriggerKind,
  TriggerMatch,
} from "@inkade/core";
import type React from "react";

export type { TriggerKind, TriggerMatch };

export interface MentionDocumentCandidate {
  readonly id: string;
  readonly title: string;
  readonly kind: DocumentKind;
}

export interface MentionDateCandidate {
  readonly id: "date-today" | "date-tomorrow" | "date-next-monday";
  readonly isoDate: string;
}

export type SlashCommandCategory = "basic" | "media" | "layout" | "knowledge";

export interface SlashCommandItem {
  readonly id: string;
  readonly category: SlashCommandCategory;
  readonly label: string;
  readonly description: string;
  readonly keywords: string;
  readonly shortcut?: string | undefined;
  readonly icon: React.ReactElement;
  readonly run: () => void;
}

/**
 * Discriminated trigger item union eliminating unsafe `as` type casts across
 * article triggers, composer triggers, and floating command menus.
 */
export type TriggerCandidate =
  | ({ readonly triggerKind: "slash" } & SlashCommandItem)
  | {
      readonly triggerKind: "wikilink";
      readonly id: string;
      readonly title: string;
      readonly kind: DocumentKind;
    }
  | {
      readonly triggerKind: "blockref";
      readonly id: string;
      readonly label: string;
      readonly display: string;
    }
  | {
      readonly triggerKind: "mention-doc";
      readonly id: string;
      readonly title: string;
      readonly docKind: DocumentKind;
    }
  | {
      readonly triggerKind: "mention-date";
      readonly id: "date-today" | "date-tomorrow" | "date-next-monday";
      readonly label: string;
      readonly description: string;
      readonly isoDate: string;
      readonly keywords: string;
    }
  | {
      readonly triggerKind: "mention-agent";
      readonly id: string;
      readonly bindingId: ThreadBindingId;
      readonly label: string;
      readonly adeKind: AdeKind;
      readonly status: AdeThreadStatus;
    }
  | {
      readonly triggerKind: "mention-create-doc";
      readonly id: "create-article" | "create-outline";
      readonly docKind: EditableDocumentKind;
      readonly title: string;
    }
  | {
      readonly triggerKind: "mention-bind-ade";
      readonly id: "bind-ade";
      readonly query: string;
    };
