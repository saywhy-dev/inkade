export * from "./document.port.ts";
export * from "./outline.port.ts";
export * from "./space.port.ts";
export * from "./revision-link.port.ts";
export * from "./share.port.ts";
export * from "./public-site.port.ts";
export * from "./saved-view.port.ts";

import type { DocumentRepo } from "./document.port.ts";
import type { OutlineRepo } from "./outline.port.ts";
import type { PublicSiteRepo } from "./public-site.port.ts";
import type { RevisionRepo } from "./revision-link.port.ts";
import type { SavedViewRepo } from "./saved-view.port.ts";
import type { ShareRepo } from "./share.port.ts";
import type { SpaceRepo } from "./space.port.ts";

/** Document, outline, space, revision, sharing, and view repositories. */
export interface InkadeDocumentRepositories {
  readonly document: DocumentRepo;
  readonly outline: OutlineRepo;
  readonly space: SpaceRepo;
  readonly revision: RevisionRepo;
  readonly share: ShareRepo;
  readonly publicSite: PublicSiteRepo;
  readonly savedView: SavedViewRepo;
}
