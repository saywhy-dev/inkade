import { and, eq } from "drizzle-orm";
import { documentYjsStates } from "../../schema/sqlite.ts";
import type { YjsStateRepo } from "../ports/yjs-state.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";

export class SqliteYjsStateRepo implements YjsStateRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  getDocumentYjsState(workspaceId: string, documentId: string): Promise<string | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select({ stateBase64: documentYjsStates.stateBase64 })
        .from(documentYjsStates)
        .where(
          and(
            eq(documentYjsStates.workspaceId, workspaceId),
            eq(documentYjsStates.documentId, documentId),
          ),
        )
        .get();
      return row?.stateBase64 ?? null;
    });
  }

  upsertDocumentYjsState(
    workspaceId: string,
    documentId: string,
    stateBase64: string,
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      this.ctx.db
        .insert(documentYjsStates)
        .values({ documentId, workspaceId, stateBase64, updatedAt: ts })
        .onConflictDoUpdate({
          target: documentYjsStates.documentId,
          set: { workspaceId, stateBase64, updatedAt: ts },
        })
        .run();
    });
  }
}
