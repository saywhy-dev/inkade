import type {
  WorkspaceHealthApplyInput,
  WorkspaceHealthApplyResult,
  WorkspaceHealthScanInput,
  WorkspaceHealthScanResult,
} from "@inkade/core";
import {
  POST_MAINTENANCE_HEALTH_APPLY_ENDPOINT,
  POST_MAINTENANCE_HEALTH_SCAN_ENDPOINT,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export interface MaintenanceResource {
  scanHealth(input?: WorkspaceHealthScanInput): Promise<WorkspaceHealthScanResult>;
  applyHealthAction(input: WorkspaceHealthApplyInput): Promise<WorkspaceHealthApplyResult>;
}

export function createMaintenanceResource(transport: InkadeHttpTransport): MaintenanceResource {
  return {
    scanHealth(input = {}) {
      return transport.requestContract(POST_MAINTENANCE_HEALTH_SCAN_ENDPOINT, {
        body: input,
      });
    },

    applyHealthAction(input) {
      return transport.requestContract(POST_MAINTENANCE_HEALTH_APPLY_ENDPOINT, {
        body: input,
      });
    },
  };
}
