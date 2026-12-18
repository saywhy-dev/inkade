# mobile-capture-pdf-and-daily-polish Specification

## Purpose

TBD - created by archiving change mobile-v2-3-full-redesign. Update Purpose after archive.

## Requirements

### Requirement: Single-Screen PDF Study with Highlights and Page Distill
When `apps/mobile/app/doc/[docId].tsx` opens a document with a linked PDF asset (`client.pdf.getByDocument`), the screen SHALL offer a top `PDF 原文 / 笔记大纲` toggle, navigable PDF pages with 4-color highlight actions (`client.pdf.createAnnotation`/`deleteAnnotation`), and `✦ 提炼本页` (`client.pdf.distillPage`).

#### Scenario: User reads and highlights a PDF-backed outline on mobile
- **WHEN** a user opens an outline document with an associated `DocumentAsset` PDF
- **THEN** the top bar shows `PDF 原文 / 笔记大纲`, highlighting persists via `client.pdf.createAnnotation`, and `✦ 提炼本页` invokes `client.pdf.distillPage`

### Requirement: Polymorphic Floating Capture with Templates and Media Adapters
`apps/mobile/app/capture.tsx` and `apps/mobile/src/capture/capture-submit-executors.ts` SHALL replace hardcoded `kind: "clip"` with an explicit morph bar (`速记 | 任务 | 长文 | 大纲`), template starters, and injectable Photo, File, and Voice (`client.ingestAudio.transcribe`) media adapters.

#### Scenario: Creating a standalone Article or Outline from Capture
- **WHEN** a user selects `长文` or `大纲` in Capture and submits
- **THEN** Inkade creates an `"article"` or `"outline"` document and navigates to `/doc/[docId]?mode=edit`

#### Scenario: Graceful media adapter execution
- **WHEN** a user triggers photo, file, or voice capture
- **THEN** the adapter routes to `@inkade/sdk` (`attachments`, `import.commit`, `ingestAudio.transcribe`) and degrades with localized feedback when unavailable

### Requirement: Complete Task Detail, Daily Rollover, and Document Share/Export
Mobile Task detail SHALL support free due/scheduled date selection, project/space switching, subtasks, and comment replies; Daily SHALL provide yesterday-incomplete rollover and article excerpting; Document More menu SHALL support Public Share links and Markdown export.

#### Scenario: Rescheduling a task and replying to comments
- **WHEN** a user opens `TaskDetailSheet` on any task
- **THEN** they can pick any calendar date, switch project/space, manage subtasks, and post comment replies

#### Scenario: Rolling over incomplete tasks from yesterday in Daily
- **WHEN** yesterday has incomplete tasks and the user views Today in Daily
- **THEN** the `tintedTrough` displays a one-tap rollover action moving incomplete tasks to Today
