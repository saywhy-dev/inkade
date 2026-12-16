export const GARDEN_STATIC_CSS = `
:root {
  color-scheme: light dark;
  --bg: #fcfbf9;
  --fg: #1c1917;
  --muted: #6b655d;
  --border: #e7e2d9;
  --surface: #f4f1ea;
  --accent: #2563eb;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #141517;
    --fg: #eeeeef;
    --muted: #9b9ea8;
    --border: #262930;
    --surface: #1b1d22;
    --accent: #60a5fa;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: var(--bg);
  color: var(--fg);
  line-height: 1.68;
}
.garden-layout {
  display: grid;
  grid-template-columns: 260px minmax(0, 1fr);
  min-height: 100vh;
}
.garden-sidebar {
  border-right: 1px solid var(--border);
  background: var(--surface);
  padding: 1.5rem 1rem;
}
.garden-brand { font-size: 1.05rem; font-weight: 600; text-decoration: none; color: inherit; display: block; }
.garden-subtitle { margin: 0.25rem 0 1rem; font-size: 0.85rem; color: var(--muted); }
.garden-nav { list-style: none; padding: 0; margin: 1rem 0 0; display: grid; gap: 0.25rem; }
.garden-nav a {
  display: block; padding: 0.35rem 0.6rem; border-radius: 6px;
  color: var(--fg); text-decoration: none; font-size: 0.88rem;
}
.garden-nav a:hover, .garden-nav a.active { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--accent); }
.garden-main { padding: 2.5rem 2rem; }
.garden-article { max-width: 72ch; margin: 0 auto; }
.garden-meta { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.75rem 0 1.5rem; font-size: 0.8rem; color: var(--muted); }
.garden-badge { padding: 0.15rem 0.5rem; border-radius: 999px; border: 1px solid var(--border); background: var(--surface); }
.garden-prose img { max-width: 100%; border-radius: 8px; }
.garden-prose a { color: var(--accent); }
.garden-prose pre { padding: 1rem; border-radius: 8px; overflow-x: auto; border: 1px solid var(--border); }
.garden-prose table { width: 100%; border-collapse: collapse; margin: 1rem 0; font-size: 0.9rem; }
.garden-prose th, .garden-prose td { border: 1px solid var(--border); padding: 0.45rem 0.65rem; text-align: left; }
.garden-prose details.garden-details { margin: 1rem 0; padding: 0.65rem 0.9rem; border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }
.garden-prose details.garden-details > summary { cursor: pointer; font-weight: 600; }
.garden-prose details.garden-details[open] > summary { margin-bottom: 0.6rem; }
.garden-prose .garden-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 1.25rem; margin: 1rem 0; align-items: start; }
.garden-prose .garden-column { min-width: 0; }
.garden-backlinks { margin-top: 2.5rem; padding-top: 1.25rem; border-top: 1px solid var(--border); }
@media (max-width: 820px) {
  .garden-layout { grid-template-columns: 1fr; }
  .garden-sidebar { border-right: none; border-bottom: 1px solid var(--border); }
  .garden-prose .garden-columns { grid-template-columns: 1fr; }
}
`;
