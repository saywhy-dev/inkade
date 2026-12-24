import {
  asWorkspaceId,
  ID_PREFIXES,
  isPrefixedId,
  type WorkspaceId,
} from "@inkade/core";
import { readStorageString } from "./storage.ts";

export const ACTIVE_WORKSPACE_ID_KEY = "inkade:active-workspace-id";

export function getActiveWorkspaceId(): WorkspaceId | null {
  if (typeof window === "undefined") return null;
  const raw = readStorageString(window.localStorage, ACTIVE_WORKSPACE_ID_KEY);
  if (!raw || !isPrefixedId(ID_PREFIXES.workspace, raw)) return null;
  return asWorkspaceId(raw);
}
