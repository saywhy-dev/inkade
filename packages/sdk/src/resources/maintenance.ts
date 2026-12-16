import type {
  WorkspaceHealthApplyInput,
  WorkspaceHealthApplyResult,
  WorkspaceHealthScanInput,
  WorkspaceHealthScanResult,
} from "@inkade/core";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface MaintenanceResource {
  scanHealth(input?: WorkspaceHealthScanInput): Promise<WorkspaceHealthScanResult>;
  applyHealthAction(input: WorkspaceHealthApplyInput): Promise<WorkspaceHealthApplyResult>;
}

export function createMaintenanceResource(transport: InkadeHttpTransport): MaintenanceResource {
  return {
    scanHealth(input = {}) {
      return transport.requestJson<WorkspaceHealthScanResult>("/api/v1/maintenance/health-scan", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },

    applyHealthAction(input) {
      return transport.requestJson<WorkspaceHealthApplyResult>("/api/v1/maintenance/health-apply", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },
  };
}
