import type { InkadeDbKernel } from "@inkade/db";
import type { ViewQueryService } from "../view-query-service.ts";

export interface ContextPackServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly viewQuery: ViewQueryService;
}
