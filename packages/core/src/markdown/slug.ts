import GithubSlugger from "github-slugger";

/**
 * Zod-free, remark/unified-free slug helper for lightweight hosts (e.g. `@inkade/core/pure`).
 */
export function slugifyTitle(input: string): string {
  const slugger = new GithubSlugger();
  const slug = slugger.slug(input.trim());
  return slug.length > 0 ? slug : "untitled";
}
