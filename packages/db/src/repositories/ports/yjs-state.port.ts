export interface YjsStateRepo {
  getDocumentYjsState(workspaceId: string, documentId: string): Promise<string | null>;
  upsertDocumentYjsState(
    workspaceId: string,
    documentId: string,
    stateBase64: string,
  ): Promise<void>;
}
