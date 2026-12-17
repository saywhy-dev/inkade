import type { DatasetLocale, RichDatasetSpec } from "../types.ts";
import { buildRichDocsPart } from "./content-docs.ts";
import { buildRichExtrasPart } from "./content-extras.ts";
import { buildRichWorkPart } from "./content-work.ts";

export function buildRichDatasetSpec(locale: DatasetLocale): RichDatasetSpec {
  const docsPart = buildRichDocsPart(locale);
  const workPart = buildRichWorkPart(locale);
  const extras = buildRichExtrasPart(locale);
  return {
    locale,
    spaces: docsPart.spaces,
    propertySchemas: docsPart.propertySchemas,
    docs: docsPart.docs,
    projects: workPart.projects,
    tasks: workPart.tasks,
    outlines: workPart.outlines,
    dailyEntries: workPart.dailyEntries,
    artifacts: extras.artifacts,
    attachments: extras.attachments,
    objectTypes: extras.objectTypes,
    objects: extras.objects,
    links: extras.links,
    comments: extras.comments,
    threads: extras.threads,
    bridgeSessions: extras.bridgeSessions,
    templates: extras.templates,
    savedViews: extras.savedViews,
    contextPacks: extras.contextPacks,
    publicSites: extras.publicSites,
    tokens: extras.tokens,
    scopeRules: extras.scopeRules,
    webhooks: extras.webhooks,
    importNotes: extras.importNotes,
    pdf: extras.pdf,
    tagMeta: extras.tagMeta,
  };
}
