import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core";
import { clipperTemplateSchema, type ClipperTemplate } from "@inkade/core";
import { resolveSiteBrandsFromTriggers, type SiteBrandId } from "@inkade/ui/icons";
import { SITE_EXTRACTOR_CATALOG } from "../shared/site-extractor-catalog.ts";

export interface TemplateStarterBlueprint {
  readonly id: string;
  readonly brands: readonly SiteBrandId[];
  readonly nameKey:
    | "clipper.templateBlueprintDoubanName"
    | "clipper.templateBlueprintXName"
    | "clipper.templateBlueprintPodcastName"
    | "clipper.templateBlueprintForumName";
  readonly descKey:
    | "clipper.templateBlueprintDoubanDesc"
    | "clipper.templateBlueprintXDesc"
    | "clipper.templateBlueprintPodcastDesc"
    | "clipper.templateBlueprintForumDesc";
  readonly template: Omit<ClipperTemplate, "id" | "name" | "description">;
}

export const BUILTIN_TEMPLATE_IDS = new Set<string>(
  BUILTIN_CLIPPER_TEMPLATES.map((tpl) => tpl.id),
);

export const TEMPLATE_STARTER_BLUEPRINTS: readonly TemplateStarterBlueprint[] = [
  {
    id: "bp_douban",
    brands: ["douban"],
    nameKey: "clipper.templateBlueprintDoubanName",
    descKey: "clipper.templateBlueprintDoubanDesc",
    template: {
      enabled: true,
      priority: 25,
      triggers: [
        { type: "glob", pattern: "https://book.douban.com/subject/*" },
        { type: "glob", pattern: "https://movie.douban.com/subject/*" },
        { type: "glob", pattern: "https://music.douban.com/subject/*" },
      ],
      behavior: "create",
      titleTemplate: "{{title}}",
      tagsTemplate: "douban, media",
      contentTemplate: `> Source: [{{site}}]({{url}}) · {{date}}\n\n{{content}}{% if highlights %}\n\n## Highlights\n\n{{highlights}}{% endif %}`,
      properties: [
        { key: "domain", valueTemplate: "{{domain}}", type: "text" },
        { key: "clippedAt", valueTemplate: "{{date}}", type: "date" },
      ],
      appendToDaily: false,
      dailyLineTemplate: "- Logged [[{{title}}]] #douban",
      mirrorImages: true,
      saveHtmlSnapshot: true,
    },
  },
  {
    id: "bp_x_thread",
    brands: ["x"],
    nameKey: "clipper.templateBlueprintXName",
    descKey: "clipper.templateBlueprintXDesc",
    template: {
      enabled: true,
      priority: 25,
      triggers: [
        { type: "url-prefix", pattern: "https://x.com/" },
        { type: "url-prefix", pattern: "https://twitter.com/" },
      ],
      behavior: "create",
      titleTemplate: "{{title}}",
      tagsTemplate: "x, thread",
      contentTemplate: `> Author: {{author}} · [Original Post]({{url}})\n\n{{content}}{% if highlights %}\n\n## Excerpts\n\n{{highlights}}{% endif %}`,
      properties: [
        { key: "author", valueTemplate: "{{author}}", type: "text" },
        { key: "clippedAt", valueTemplate: "{{date}}", type: "date" },
      ],
      appendToDaily: true,
      dailyLineTemplate: "- Saved X thread [[{{title}}]]",
      mirrorImages: true,
      saveHtmlSnapshot: false,
    },
  },
  {
    id: "bp_xiaoyuzhou",
    brands: ["xiaoyuzhou"],
    nameKey: "clipper.templateBlueprintPodcastName",
    descKey: "clipper.templateBlueprintPodcastDesc",
    template: {
      enabled: true,
      priority: 25,
      triggers: [{ type: "url-prefix", pattern: "https://www.xiaoyuzhoufm.com/episode/" }],
      behavior: "create",
      titleTemplate: "[Podcast] {{title}}",
      tagsTemplate: "podcast, audio",
      contentTemplate: `> Episode: [{{url}}]({{url}})\n\n{% if description %}{{description | callout:"INFO"}}\n\n{% endif %}{{content}}`,
      properties: [
        { key: "show", valueTemplate: "{{author}}", type: "text" },
        { key: "listenedAt", valueTemplate: "{{date}}", type: "date" },
      ],
      appendToDaily: true,
      dailyLineTemplate: "- Listened [[{{title}}]] #podcast",
      mirrorImages: true,
      saveHtmlSnapshot: false,
    },
  },
  {
    id: "bp_forum_thread",
    brands: ["hackernews", "reddit"],
    nameKey: "clipper.templateBlueprintForumName",
    descKey: "clipper.templateBlueprintForumDesc",
    template: {
      enabled: true,
      priority: 20,
      triggers: [
        { type: "url-prefix", pattern: "https://news.ycombinator.com/item" },
        { type: "url-prefix", pattern: "https://www.reddit.com/r/" },
      ],
      behavior: "create",
      titleTemplate: "{{title}}",
      tagsTemplate: "discussion, community",
      contentTemplate: `> Thread: [{{site}}]({{url}}) · {{date}}\n\n{{content}}`,
      properties: [
        { key: "platform", valueTemplate: "{{site}}", type: "text" },
        { key: "clippedAt", valueTemplate: "{{date}}", type: "date" },
      ],
      appendToDaily: false,
      dailyLineTemplate: "- Read discussion [[{{title}}]]",
      mirrorImages: false,
      saveHtmlSnapshot: false,
    },
  },
] as const;

export function instantiateBlueprintTemplate(
  blueprint: TemplateStarterBlueprint,
  localizedName: string,
  localizedDescription: string,
): ClipperTemplate {
  return clipperTemplateSchema.parse({
    ...blueprint.template,
    id: `tpl_custom_${blueprint.id}_${Date.now().toString(36)}`,
    name: localizedName,
    description: localizedDescription,
  });
}

export interface SampleUrlChip {
  readonly label: string;
  readonly url: string;
  readonly brand: SiteBrandId | null;
}

/** Derive 2–4 clickable sample URLs for the live Dry-Run Tester based on a template's triggers. */
export function getSampleUrlsForTemplate(
  triggers: readonly { readonly type: string; readonly pattern: string }[],
): readonly SampleUrlChip[] {
  const brands = resolveSiteBrandsFromTriggers(triggers, 4);
  const chips: SampleUrlChip[] = [];

  for (const brand of brands) {
    const site = SITE_EXTRACTOR_CATALOG.find((item) => item.brand === brand);
    if (site) {
      chips.push({
        label: site.domains[0] ?? brand,
        url: site.sampleUrl,
        brand,
      });
    }
  }

  if (chips.length === 0) {
    return [
      {
        label: "github.com",
        url: "https://github.com/saywhy-dev/inkade",
        brand: "github",
      },
      {
        label: "zhuanlan.zhihu.com",
        url: "https://zhuanlan.zhihu.com/p/123456",
        brand: "zhihu",
      },
      {
        label: "arxiv.org",
        url: "https://arxiv.org/abs/2401.00001",
        brand: "arxiv",
      },
    ];
  }

  return chips;
}
