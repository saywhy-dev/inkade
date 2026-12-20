import {
  DOCUMENT_KINDS,
  escapeHtml,
  formatPropertyScalar,
  parseMarkdownWithFrontmatter,
  type OutlineNode,
  type PublicSiteDocDetail,
  type PublicSiteDocSummary,
  type PublicSiteMeta,
  type PublicSiteSpaceInfo,
} from "@inkade/core";
import { buildOutlineDocumentMarkdown } from "../outline-markdown.ts";

const RESERVED_GARDEN_FILENAMES = new Set(["index.html", "styles.css", "feed.xml"]);

function buildGardenFilenameStem(doc: Pick<PublicSiteDocSummary, "slug" | "id">): string {
  const safe = doc.slug.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (safe) return safe;
  const fallbackId = doc.id.replace(/[^a-zA-Z0-9_-]+/g, "");
  return fallbackId || "doc";
}

function buildGardenShortId(id: string): string {
  const clean = id.replace(/[^a-zA-Z0-9_-]+/g, "");
  return (clean.length > 8 ? clean.slice(-8) : clean) || "alt";
}

export function resolveGardenDocFilename(doc: Pick<PublicSiteDocSummary, "slug" | "id">): string {
  return `${buildGardenFilenameStem(doc)}.html`;
}

/**
 * Assigns a deterministic, collision-free `.html` filename to every exported document
 * so CJK slugs or duplicate slugs never overwrite one another in the ZIP/HTML tree.
 */
export function buildGardenFilenameMap(
  docs: readonly Pick<PublicSiteDocSummary, "id" | "slug">[],
): Map<string, string> {
  const used = new Set<string>(RESERVED_GARDEN_FILENAMES);
  const map = new Map<string, string>();

  const claimFilename = (doc: Pick<PublicSiteDocSummary, "id" | "slug">): void => {
    const stem = buildGardenFilenameStem(doc);
    let candidate = `${stem}.html`;
    if (used.has(candidate)) {
      const shortId = buildGardenShortId(doc.id);
      candidate = `${stem}-${shortId}.html`;
      let counter = 2;
      while (used.has(candidate)) {
        candidate = `${stem}-${shortId}-${counter}.html`;
        counter += 1;
      }
    }
    used.add(candidate);
    map.set(doc.id, candidate);
  };

  // Pass 1: preserve exact ASCII slugs first; Pass 2: disambiguate remaining/CJK docs.
  const deferred: Pick<PublicSiteDocSummary, "id" | "slug">[] = [];
  for (const doc of docs) {
    if (doc.slug === buildGardenFilenameStem(doc)) {
      claimFilename(doc);
    } else {
      deferred.push(doc);
    }
  }
  for (const doc of deferred) {
    claimFilename(doc);
  }

  return map;
}

export function renderDocumentMarkdownSource(
  doc: PublicSiteDocDetail,
  outlineNodes?: readonly OutlineNode[],
): string {
  const { bodyMarkdown } = parseMarkdownWithFrontmatter(doc.contentMarkdown);
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline && outlineNodes && outlineNodes.length > 0) {
    return buildOutlineDocumentMarkdown(bodyMarkdown, outlineNodes);
  }
  return bodyMarkdown;
}

export function renderGardenSidebarHtml(input: {
  readonly site: PublicSiteMeta;
  readonly spaces: readonly PublicSiteSpaceInfo[];
  readonly summaries: readonly PublicSiteDocSummary[];
  readonly getDocFilename: (doc: Pick<PublicSiteDocSummary, "id" | "slug">) => string;
  readonly hasFeedXml: boolean;
  readonly activeDocId?: string | undefined;
}): string {
  const spaceNameById = new Map(input.spaces.map((s) => [s.id, s.name]));
  const navItems = input.summaries
    .map((doc) => {
      const href = `./${input.getDocFilename(doc)}`;
      const activeClass = doc.id === input.activeDocId ? ' class="active"' : "";
      const spaceHint = spaceNameById.get(doc.spaceId);
      return `<li><a${activeClass} href="${escapeHtml(href)}">${escapeHtml(doc.title)}${spaceHint ? ` <small style="opacity:.6">(${escapeHtml(spaceHint)})</small>` : ""}</a></li>`;
    })
    .join("\n");
  const rssLink = input.hasFeedXml
    ? `<p style="margin-top:1.25rem;font-size:0.8rem"><a href="./feed.xml">RSS Feed</a></p>`
    : "";

  return `<aside class="garden-sidebar">
  <a class="garden-brand" href="./index.html">${escapeHtml(input.site.title)}</a>
  ${input.site.subtitle ? `<p class="garden-subtitle">${escapeHtml(input.site.subtitle)}</p>` : ""}
  <ul class="garden-nav">${navItems}</ul>
  ${rssLink}
</aside>`;
}

export function renderGardenIndexHtml(input: {
  readonly site: PublicSiteMeta;
  readonly summaries: readonly PublicSiteDocSummary[];
  readonly sidebarHtml: string;
  readonly getDocFilename: (doc: Pick<PublicSiteDocSummary, "id" | "slug">) => string;
  readonly hasFeedXml: boolean;
}): string {
  const indexCards = input.summaries
    .map(
      (doc) => `<article style="padding:1rem 0;border-bottom:1px solid var(--border)">
  <h2 style="margin:0 0 0.35rem;font-size:1.15rem"><a href="./${escapeHtml(input.getDocFilename(doc))}">${escapeHtml(doc.title)}</a></h2>
  <p style="margin:0 0 0.5rem;color:var(--muted);font-size:0.9rem">${escapeHtml(doc.excerpt || "")}</p>
  <div class="garden-meta">
    <span>${escapeHtml(doc.updatedAt.slice(0, 10))}</span>
    ${doc.tags.map((tag) => `<span class="garden-badge">#${escapeHtml(tag)}</span>`).join("")}
  </div>
</article>`,
    )
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(input.site.title)}</title>
  <link rel="stylesheet" href="./styles.css" />
  ${input.hasFeedXml ? `<link rel="alternate" type="application/rss+xml" title="${escapeHtml(input.site.title)}" href="./feed.xml" />` : ""}
</head>
<body>
  <div class="garden-layout">
    ${input.sidebarHtml}
    <main class="garden-main">
      <section class="garden-article">
        <header>
          <h1>${escapeHtml(input.site.title)}</h1>
          ${input.site.subtitle ? `<p style="color:var(--muted)">${escapeHtml(input.site.subtitle)}</p>` : ""}
        </header>
        ${indexCards || "<p>No published notes yet.</p>"}
      </section>
    </main>
  </div>
</body>
</html>
`;
}

export function renderGardenPageHtml(input: {
  readonly site: PublicSiteMeta;
  readonly doc: PublicSiteDocDetail;
  readonly bodyHtml: string;
  readonly sidebarHtml: string;
  readonly fieldLabelMap: ReadonlyMap<string, string>;
  readonly getDocFilename: (doc: Pick<PublicSiteDocSummary, "id" | "slug">) => string;
}): string {
  const { doc } = input;
  const propertyEntries = Object.entries(doc.properties)
    .filter(([key]) => input.site.exposedFields.includes(key))
    .map(([key, val]) => {
      const label = input.fieldLabelMap.get(key) ?? key;
      const formatted = formatPropertyScalar(val);
      return formatted ? `<span class="garden-badge">${escapeHtml(label)}: ${escapeHtml(formatted)}</span>` : "";
    })
    .filter(Boolean)
    .join("");
  const backlinksHtml =
    doc.backlinks.length > 0
      ? `<section class="garden-backlinks">
  <h2>Backlinks</h2>
  <ul>
    ${doc.backlinks.map((b) => `<li><a href="./${escapeHtml(input.getDocFilename(b))}">${escapeHtml(b.title)}</a></li>`).join("\n")}
  </ul>
</section>`
      : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(doc.title)} — ${escapeHtml(input.site.title)}</title>
  <link rel="stylesheet" href="./styles.css" />
</head>
<body>
  <div class="garden-layout">
    ${input.sidebarHtml}
    <main class="garden-main">
      <article class="garden-article">
        <header>
          <h1>${escapeHtml(doc.title)}</h1>
          <div class="garden-meta">
            <span>${escapeHtml(doc.updatedAt.slice(0, 10))}</span>
            ${doc.tags.map((tag) => `<span class="garden-badge">#${escapeHtml(tag)}</span>`).join("")}
            ${propertyEntries}
          </div>
        </header>
        <div class="garden-prose">${input.bodyHtml}</div>
        ${backlinksHtml}
      </article>
    </main>
  </div>
</body>
</html>
`;
}
