# Fixture Datasets

Reusable, deterministic seed datasets for demos, screenshots, manual QA, and E2E tests.

## Commands

```bash
# Validate en-US / zh-CN structural parity without touching a server
bun run seed:dataset --validate

# Seed the rich dataset (localized, deterministic; no external network calls)
bun run seed:dataset --profile rich --locale zh-CN --url http://localhost:3456
bun run seed:dataset --profile rich --locale en-US --url http://localhost:3456

# Minimal isolated fixture for E2E scenarios
bun run seed:dataset --profile e2e --locale zh-CN --url http://localhost:3456

# Existing README showcase dataset used by `capture:showcase`
bun run seed:dataset --profile showcase --locale en-US --url http://localhost:3456
```

`seed:dataset --profile rich` expects a fresh workspace (run `bun run db:reset` first for a clean local DB). It seeds via the public REST API / CommandPipeline, never by writing SQLite directly.

## Layout

- `scripts/fixtures/datasets/types.ts` — dataset spec and manifest contracts
- `scripts/fixtures/datasets/rich/content-*.ts` — localized content split by domain (docs/work/extras)
- `scripts/fixtures/datasets/rich/spec.ts` — assembles the `RichDatasetSpec` for a locale
- `scripts/fixtures/datasets/rich/validate.ts` — uniqueness, reference, wikilink, and locale parity checks
- `scripts/fixtures/datasets/rich/seed.ts` — API seed harness returning a `key -> id` manifest
- `scripts/fixtures/datasets/e2e-dataset.ts` — small isolated E2E dataset
- `scripts/seed-dataset.ts` — unified CLI
- `scripts/__tests__/dataset-fixtures.test.ts` — parity + in-process seed smoke tests

## Rich dataset coverage

Both `en-US` and `zh-CN` produce the same topology and counts:

- 12 spaces (including nested spaces) plus the imported Notes space
- 27 fixture documents (articles, clips, outlines, daily notes, trashed doc) with revisions, properties, tags, and wikilinks
- 4 projects, 9 milestones, project-scoped workflow states, 35 tasks (subtasks, spans, recurrence, reminders, focus sessions, delegation-free ownership)
- 3 outlines + 27 outline nodes, 6 daily entries with nodes
- 2 interactive artifacts, 3 attachments, 15 custom objects across 3 custom types, 14 explicit links, 8 comment threads
- 6 agent thread bindings (running / waiting_input / failed / queued / completed) with approvals, steering queue, activities, and 3 bridge sessions
- 3 templates (one applied), 6 saved views, 3 context packs, 3 public sites, 3 share links
- 5 scoped/expired tokens, 3 project scope rules, 2 ingest webhooks with sample ingests, Obsidian vault import (2 notes), PDF upload

Locales only translate user-facing content (titles, bodies, comments, tags display names, template/object text). Keys, slugs, tag keys, link topology, and fixture counts stay identical so tests and screenshot tooling can target stable keys via the returned manifest.

## Design rules

- **No live network in base seeds**: RSS/calendar live sync stays in dedicated mock-transport harnesses (see `e2e/server.ts`), not in the reusable fixture dataset.
- **Stable keys over localized titles**: use `manifest.docs["hero"]` etc. instead of matching English/Chinese text.
- **Relative dates**: pass `referenceDate` to `seedRichDataset` for deterministic clock control; the CLI uses the current date so demos look fresh.
- **Profiles**: `e2e` is tiny and per-test; `showcase` is the existing README capture dataset; `rich` is the full localized demo/QA dataset.


## Showcase screenshots (en-US / zh-CN)

```bash
# English assets -> docs/assets/showcase/
bun run capture:showcase

# Chinese assets -> docs/assets/showcase/zh-CN/
bun run capture:showcase -- --locale zh-CN

# Capture a subset
bun run capture:showcase -- --locale zh-CN --only hero-light,daily
```

The Chinese showcase fixture lives in `scripts/fixtures/showcase/zh-CN/` (manifest, hero article, sandbox simulator). Capture selectors resolve titles/labels from the selected locale manifest; locale-specific outputs never overwrite the English assets. The capture harness always boots its isolated server on an ephemeral port so it can run beside a developer server without touching the live database.
