/** Shared attachment/PDF/audio size limits (single source of truth for upload and bounded reads). */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_PDF_BYTES = 50 * 1024 * 1024;
/** Audio ingestion ceiling (25 MiB), kept here so upload and ingest cannot drift. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
/** Audio derivative processor ceiling (50 MiB); distinct from the 25 MiB ingest upload cap. */
export const MAX_AUDIO_PROCESSOR_BYTES = 50 * 1024 * 1024;
