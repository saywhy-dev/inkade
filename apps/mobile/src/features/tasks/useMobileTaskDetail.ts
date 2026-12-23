/**
 * Explicit terminal states for mobile full-screen task detail rendering.
 */
export type MobileTaskDetailStatus =
  | "idle"
  | "loading"
  | "ready"
  | "offline_not_cached"
  | "forbidden"
  | "not_found"
  | "trashed"
  | "error";
