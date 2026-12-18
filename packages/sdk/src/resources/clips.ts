import type {
  ApplyDocumentTemplateInput,
  ClipLookupResult,
  CreateDocumentTemplateInput,
  CreateSavedViewInput,
  CreateShareLinkInput,
  DocumentId,
  DocumentKind,
  DocumentRecord,
  DocumentTemplate,
  IngestClipUrlInput,
  OutlineNode,
  PublicSharedDocument,
  SavedView,
  SavedViewId,
  ShareLink,
  ShareLinkId,
  TemplateId,
  UpdateDocumentTemplateInput,
  UpdateSavedViewInput,
  ViewQueryRequestInput,
  ViewQueryResponse,
} from "@inkade/core";
import {
  CREATE_SHARE_LINK_ENDPOINT,
  DELETE_SAVED_VIEW_ENDPOINT,
  DELETE_TEMPLATE_ENDPOINT,
  DELETE_SHARE_LINK_ENDPOINT,
  GET_PUBLIC_SHARE_ENDPOINT,
  GET_SAVED_VIEWS_ENDPOINT,
  GET_TEMPLATES_ENDPOINT,
  INGEST_CLIP_URL_ENDPOINT,
  LIST_SHARE_LINKS_ENDPOINT,
  LOOKUP_CLIP_ENDPOINT,
  PATCH_SAVED_VIEW_ENDPOINT,
  PATCH_TEMPLATE_ENDPOINT,
  POST_SAVED_VIEWS_ENDPOINT,
  POST_TEMPLATE_APPLY_ENDPOINT,
  POST_TEMPLATES_ENDPOINT,
  POST_VIEWS_QUERY_ENDPOINT,
  type IngestClipUrlResponse as CoreIngestClipUrlResponse,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type IngestClipUrlResponse = CoreIngestClipUrlResponse;

export interface ApplyTemplateResponse {
  readonly document: DocumentRecord;
  readonly nodes?: readonly OutlineNode[] | undefined;
}

export interface ClipsResource {
  lookup(url: string): Promise<ClipLookupResult>;
  ingestUrl(input: IngestClipUrlInput): Promise<IngestClipUrlResponse>;
}

export interface TemplatesResource {
  list(kind?: DocumentKind): Promise<readonly DocumentTemplate[]>;
  create(input: CreateDocumentTemplateInput): Promise<DocumentTemplate>;
  update(templateId: TemplateId, input: UpdateDocumentTemplateInput): Promise<DocumentTemplate>;
  delete(templateId: TemplateId): Promise<void>;
  apply(templateId: TemplateId, input?: ApplyDocumentTemplateInput): Promise<ApplyTemplateResponse>;
}

export interface ShareLinksResource {
  list(documentId?: DocumentId): Promise<readonly ShareLink[]>;
  create(input: CreateShareLinkInput): Promise<ShareLink>;
  revoke(shareLinkId: ShareLinkId): Promise<ShareLink>;
  getPublic(token: string): Promise<PublicSharedDocument>;
}

export interface SavedViewsResource {
  list(): Promise<readonly SavedView[]>;
  create(input: CreateSavedViewInput): Promise<SavedView>;
  update(viewId: SavedViewId, input: UpdateSavedViewInput): Promise<SavedView>;
  delete(viewId: SavedViewId): Promise<void>;
}

export interface ViewsResource {
  query(input: ViewQueryRequestInput): Promise<ViewQueryResponse>;
}

export function createClipsResource(transport: InkadeHttpTransport): ClipsResource {
  return {
    lookup(url) {
      return transport.requestContract(LOOKUP_CLIP_ENDPOINT, { query: { url } });
    },

    ingestUrl(input) {
      return transport.requestContract(INGEST_CLIP_URL_ENDPOINT, {
        body: {
          tags: [],
          mirrorImages: true,
          saveHtmlSnapshot: true,
          ...input,
        },
      });
    },
  };
}

export function createTemplatesResource(transport: InkadeHttpTransport): TemplatesResource {
  return {
    async list(kind) {
      const res = await transport.requestContract(GET_TEMPLATES_ENDPOINT, { query: { kind } });
      return res.templates;
    },

    async create(input) {
      const res = await transport.requestContract(POST_TEMPLATES_ENDPOINT, {
        body: {
          description: "",
          contentMarkdown: "",
          isDefaultDaily: false,
          ...input,
        },
      });
      return res.template;
    },

    async update(templateId, input) {
      const res = await transport.requestContract(PATCH_TEMPLATE_ENDPOINT, {
        params: { id: templateId },
        body: input,
      });
      return res.template;
    },

    async delete(templateId) {
      await transport.requestContract(DELETE_TEMPLATE_ENDPOINT, { params: { id: templateId } });
    },

    async apply(templateId, input = {}) {
      return transport.requestContract(POST_TEMPLATE_APPLY_ENDPOINT, {
        params: { id: templateId },
        body: input,
      });
    },
  };
}

export function createShareLinksResource(transport: InkadeHttpTransport): ShareLinksResource {
  return {
    async list(documentId) {
      const res = await transport.requestContract(LIST_SHARE_LINKS_ENDPOINT, {
        query: { documentId },
      });
      return res.shareLinks;
    },

    async create(input) {
      const res = await transport.requestContract(CREATE_SHARE_LINK_ENDPOINT, { body: input });
      return res.shareLink;
    },

    async revoke(shareLinkId) {
      const res = await transport.requestContract(DELETE_SHARE_LINK_ENDPOINT, {
        params: { id: shareLinkId },
      });
      return res.shareLink;
    },

    getPublic(token) {
      return transport.requestContract(GET_PUBLIC_SHARE_ENDPOINT, {
        params: { token },
      });
    },
  };
}

export function createViewsResource(transport: InkadeHttpTransport): ViewsResource {
  return {
    query(input) {
      return transport.requestContract(POST_VIEWS_QUERY_ENDPOINT, { body: input });
    },
  };
}

export function createSavedViewsResource(transport: InkadeHttpTransport): SavedViewsResource {
  return {
    async list() {
      const res = await transport.requestContract(GET_SAVED_VIEWS_ENDPOINT, {});
      return res.savedViews;
    },

    async create(input) {
      const res = await transport.requestContract(POST_SAVED_VIEWS_ENDPOINT, {
        body: {
          filter: {},
          sortOrder: 0,
          ...input,
        },
      });
      return res.savedView;
    },

    async update(viewId, input) {
      const res = await transport.requestContract(PATCH_SAVED_VIEW_ENDPOINT, {
        params: { id: viewId },
        body: input,
      });
      return res.savedView;
    },

    async delete(viewId) {
      await transport.requestContract(DELETE_SAVED_VIEW_ENDPOINT, { params: { id: viewId } });
    },
  };
}
