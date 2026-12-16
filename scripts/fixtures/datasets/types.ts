import type {
  DocumentKind,
  DocumentStatus,
  PropertyFieldDefinitionInput,
  TaskPriority,
  TaskRecurrenceMode,
  TaskRecurrenceRule,
  TaskScheduleSlot,
} from "../../../packages/core/src/index.ts";

export type DatasetLocale = "en-US" | "zh-CN";
export type DatasetProfile = "rich" | "e2e" | "showcase";

export interface DatasetRef {
  readonly kind: "doc" | "task" | "project" | "object" | "node";
  readonly key: string;
}

export interface DatasetSpaceSpec {
  readonly key: string;
  readonly parentKey?: string;
  readonly slug: string;
  readonly name: string;
  readonly icon: string;
  readonly color: string;
  readonly defaultKind: DocumentKind;
  readonly sortOrder?: number;
}

export interface DatasetPropertySchemaSpec {
  readonly entityType: "document" | "task" | "project" | "custom:experiment" | "custom:book" | "custom:customer_feedback";
  readonly fields: readonly PropertyFieldDefinitionInput[];
}

export interface DatasetDocRevisionSpec {
  readonly appendMarkdown: string;
  readonly changeSummary: string;
}

export interface DatasetDocSpec {
  readonly key: string;
  readonly spaceKey: string;
  readonly kind: DocumentKind;
  readonly title: string;
  readonly icon?: string;
  readonly docStatus?: DocumentStatus;
  readonly tags: readonly string[];
  readonly pinned?: boolean;
  readonly sourceUrl?: string;
  readonly sourceMeta?: Record<string, unknown>;
  readonly properties?: Record<string, unknown>;
  readonly contentMarkdown: string;
  readonly revisionAppends?: readonly DatasetDocRevisionSpec[];
  readonly trashed?: boolean;
  readonly guidanceForSpaceSlugs?: readonly string[];
}

export interface DatasetMilestoneSpec {
  readonly key: string;
  readonly name: string;
  readonly description: string;
  readonly targetDayOffset: number;
  readonly sortOrder: number;
  readonly completed?: boolean;
}

export interface DatasetProjectSpec {
  readonly key: string;
  readonly spaceKey: string;
  readonly slug: string;
  readonly keyPrefix: string;
  readonly name: string;
  readonly summary: string;
  readonly icon: string;
  readonly color: string;
  readonly status: "planned" | "in_progress" | "completed" | "paused" | "backlog" | "canceled";
  readonly startDayOffset: number;
  readonly targetDayOffset: number;
  readonly descriptionDocKey?: string;
  readonly properties: Record<string, unknown>;
  readonly sortOrder: number;
  readonly milestones: readonly DatasetMilestoneSpec[];
  readonly archived?: boolean;
}

export type DatasetTaskStatus = "triage" | "backlog" | "todo" | "in_progress" | "done" | "canceled" | "in_review";

export interface DatasetTaskSpec {
  readonly key: string;
  readonly spaceKey: string;
  readonly projectKey?: string;
  readonly milestoneKey?: string;
  readonly parentKey?: string;
  readonly title: string;
  readonly descriptionMarkdown?: string;
  readonly status: DatasetTaskStatus;
  readonly priority: TaskPriority;
  readonly scheduledDayOffset?: number;
  readonly scheduledEndDayOffset?: number;
  readonly scheduledSlot?: TaskScheduleSlot;
  readonly scheduledStartMin?: number;
  readonly durationMin?: number;
  readonly dueDayOffset?: number;
  readonly recurrenceRule?: TaskRecurrenceRule;
  readonly recurrenceMode?: TaskRecurrenceMode;
  readonly tags: readonly string[];
  readonly estimate?: number;
  readonly properties?: Record<string, unknown>;
  readonly trashed?: boolean;
  readonly assignSelf?: boolean;
  readonly reminders?: readonly { readonly minutesFromNow: number; readonly channel: "in_app" | "push" }[];
  readonly focusSessions?: readonly {
    readonly mode: "pomodoro" | "deep_work" | "stopwatch";
    readonly plannedMinutes?: number;
    readonly actualSeconds: number;
    readonly completed: boolean;
    readonly note: string;
  }[];
}

export interface DatasetOutlineNodeSpec {
  readonly key: string;
  readonly parentKey?: string;
  readonly contentMarkdown: string;
  readonly noteMarkdown?: string;
  readonly checked?: boolean;
  readonly collapsed?: boolean;
  readonly embedTaskKey?: string;
  readonly embedDocKey?: string;
}

export interface DatasetOutlineSpec {
  readonly docKey: string;
  readonly nodes: readonly DatasetOutlineNodeSpec[];
}

export interface DatasetDailySpec {
  readonly dayOffset: number;
  readonly heading: string;
  readonly items: readonly {
    readonly contentMarkdown: string;
    readonly noteMarkdown?: string;
    readonly checked?: boolean;
    readonly embedTaskKey?: string;
  }[];
  readonly extraNodes: readonly string[];
}

export interface DatasetArtifactSpec {
  readonly key: string;
  readonly docKey: string;
  readonly title: string;
  readonly htmlSource: string;
  readonly fallbackMarkdown: string;
  readonly heightPx: number;
  readonly capabilities: { readonly theme?: boolean; readonly sources?: boolean; readonly comment?: boolean; readonly network?: "none" };
  readonly handoffNote?: string;
}

export interface DatasetAttachmentSpec {
  readonly key: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly content: string;
  readonly extractedText?: string;
  readonly bind?: { readonly targetKind: "doc" | "project" | "object"; readonly targetKey: string; readonly role: "primary" | "inline" | "cover" | "source" | "attachment" | "companion" };
}

export interface DatasetObjectTypeSpec {
  readonly typeId: "custom:experiment" | "custom:book" | "custom:customer_feedback";
  readonly name: string;
  readonly pluralName: string;
  readonly icon: string;
  readonly description: string;
  readonly defaultLayout: "table" | "cards" | "board";
  readonly allowAgentWrite: boolean;
}

export interface DatasetObjectSpec {
  readonly key: string;
  readonly typeId: "custom:experiment" | "custom:book" | "custom:customer_feedback";
  readonly spaceKey: string;
  readonly title: string;
  readonly summary: string;
  readonly icon: string;
  readonly data: Record<string, unknown>;
  readonly tags: readonly string[];
}

export interface DatasetLinkSpec {
  readonly src: DatasetRef;
  readonly dst?: DatasetRef;
  readonly unresolvedKey?: string;
  readonly relationKind: "wikilink" | "embeds" | "derived_from" | "blocks" | "duplicate" | "relates_to" | "mirrors_block" | "governs";
}

export interface DatasetCommentSpec {
  readonly key: string;
  readonly target: DatasetRef;
  readonly anchorKind: "entity" | "text_quote";
  readonly color: "amber" | "rose" | "emerald" | "sky" | "violet" | "slate";
  readonly quote?: string;
  readonly bodyMarkdown: string;
  readonly replies?: readonly { readonly bodyMarkdown: string; readonly authorType?: "human" | "agent"; readonly authorName?: string }[];
  readonly resolve?: boolean;
  readonly reopen?: boolean;
}

export interface DatasetThreadSpec {
  readonly key: string;
  readonly target: DatasetRef;
  readonly parentKey?: string;
  readonly adeKind: string;
  readonly externalThreadId: string;
  readonly title: string;
  readonly status: "queued" | "running" | "waiting_input" | "completed" | "failed" | "archived" | "canceled" | "expired";
  readonly lastSummary: string;
  readonly runningMinutesAgo?: number;
  readonly leaseMinutesFromNow?: number;
  readonly unreadResult?: boolean;
  readonly steps?: readonly { readonly id: string; readonly label: string; readonly status: "pending" | "running" | "completed" | "failed"; readonly durationMs?: number }[];
  readonly activities?: readonly { readonly id: string; readonly kind: "thought" | "action" | "plan" | "elicitation" | "response" | "error"; readonly summary: string; readonly detail?: string; readonly minutesAgo: number }[];
  readonly approval?: {
    readonly id: string;
    readonly action: string;
    readonly risk: "low" | "medium" | "high";
    readonly context: string;
    readonly options: readonly string[];
    readonly urgency: "normal" | "high";
    readonly oldSnippet: string;
    readonly newSnippet: string;
    readonly expiresMinutesFromNow: number;
  };
  readonly steering?: readonly { readonly id: string; readonly text: string; readonly mode: "queued" | "interrupt"; readonly minutesAgo: number }[];
}

export interface DatasetBridgeSessionSpec {
  readonly harnessName: string;
  readonly adeKind: string;
  readonly externalThreadId: string;
  readonly workspacePath?: string | null;
  readonly pid?: number | null;
  readonly capabilities: Record<string, unknown>;
}

export interface DatasetTemplateSpec {
  readonly key: string;
  readonly name: string;
  readonly kind: DocumentKind;
  readonly description: string;
  readonly contentMarkdown: string;
  readonly applySpaceKey?: string;
  readonly applyTitle?: string;
  readonly applyTags?: readonly string[];
}

export interface DatasetSavedViewSpec {
  readonly key: string;
  readonly name: string;
  readonly targetEntityType: string;
  readonly icon: string;
  readonly color: string;
  readonly displayMode: "grid" | "table" | "board";
  readonly groupByField?: string;
  readonly filter: Record<string, unknown>;
  readonly visibleColumns?: readonly string[];
  readonly sortRules?: readonly { readonly field: string; readonly dir: "asc" | "desc" }[];
  readonly sortOrder: number;
}

export interface DatasetContextPackSpec {
  readonly key: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly rules: Record<string, unknown>;
  readonly maxTokens: number;
}

export interface DatasetPublicSiteSpec {
  readonly key: string;
  readonly slug: string;
  readonly title: string;
  readonly subtitle: string;
  readonly sourceType: "space" | "saved_view";
  readonly sourceKey: string;
  readonly exposedFields: readonly string[];
  readonly enableRss: boolean;
}

export interface DatasetTokenSpec {
  readonly key: string;
  readonly name: string;
  readonly scope: Record<string, unknown>;
  readonly expired?: boolean;
}

export interface DatasetScopeRuleSpec {
  readonly key: string;
  readonly matchType: "git_remote" | "repo_name" | "path_glob";
  readonly pattern: string;
  readonly writableSpaceKeys: readonly string[];
  readonly readonlySpaceKeys: readonly string[];
  readonly defaultInboxSpaceKey?: string;
  readonly defaultResearchSpaceKey?: string;
  readonly extraInstructions?: string;
  readonly priority: number;
}

export interface DatasetWebhookSpec {
  readonly key: string;
  readonly name: string;
  readonly targetSpaceKey: string;
  readonly defaultKind: DocumentKind;
  readonly tags: readonly string[];
  readonly ingest?: {
    readonly title: string;
    readonly contentMarkdown: string;
    readonly tags: readonly string[];
    readonly sourceMeta?: Record<string, unknown>;
  };
}

export interface DatasetImportNoteSpec {
  readonly path: string;
  readonly title: string;
  readonly contentMarkdown: string;
}

export interface DatasetPdfSpec {
  readonly key: string;
  readonly spaceKey: string;
  readonly title: string;
  readonly tags: readonly string[];
  readonly lines: readonly string[];
}

export interface RichDatasetSpec {
  readonly locale: DatasetLocale;
  readonly spaces: readonly DatasetSpaceSpec[];
  readonly propertySchemas: readonly DatasetPropertySchemaSpec[];
  readonly docs: readonly DatasetDocSpec[];
  readonly projects: readonly DatasetProjectSpec[];
  readonly tasks: readonly DatasetTaskSpec[];
  readonly outlines: readonly DatasetOutlineSpec[];
  readonly dailyEntries: readonly DatasetDailySpec[];
  readonly artifacts: readonly DatasetArtifactSpec[];
  readonly attachments: readonly DatasetAttachmentSpec[];
  readonly objectTypes: readonly DatasetObjectTypeSpec[];
  readonly objects: readonly DatasetObjectSpec[];
  readonly links: readonly DatasetLinkSpec[];
  readonly comments: readonly DatasetCommentSpec[];
  readonly threads: readonly DatasetThreadSpec[];
  readonly bridgeSessions: readonly DatasetBridgeSessionSpec[];
  readonly templates: readonly DatasetTemplateSpec[];
  readonly savedViews: readonly DatasetSavedViewSpec[];
  readonly contextPacks: readonly DatasetContextPackSpec[];
  readonly publicSites: readonly DatasetPublicSiteSpec[];
  readonly tokens: readonly DatasetTokenSpec[];
  readonly scopeRules: readonly DatasetScopeRuleSpec[];
  readonly webhooks: readonly DatasetWebhookSpec[];
  readonly importNotes: readonly DatasetImportNoteSpec[];
  readonly pdf: DatasetPdfSpec;
  readonly tagMeta: Readonly<Record<string, { readonly displayName?: string; readonly color?: string; readonly icon?: string; readonly description?: string }>>;
}

export interface DatasetSeedManifest {
  readonly locale: DatasetLocale;
  readonly profile: DatasetProfile;
  readonly spaces: Readonly<Record<string, string>>;
  readonly docs: Readonly<Record<string, string>>;
  readonly projects: Readonly<Record<string, string>>;
  readonly tasks: Readonly<Record<string, string>>;
  readonly objects: Readonly<Record<string, string>>;
  readonly threads: Readonly<Record<string, string>>;
  readonly templates: Readonly<Record<string, string>>;
  readonly savedViews: Readonly<Record<string, string>>;
  readonly contextPacks: Readonly<Record<string, string>>;
  readonly publicSites: Readonly<Record<string, string>>;
  readonly tokens: Readonly<Record<string, string>>;
  readonly webhooks: Readonly<Record<string, string>>;
  readonly attachments: Readonly<Record<string, string>>;
  readonly counts: Readonly<Record<string, number>>;
}
