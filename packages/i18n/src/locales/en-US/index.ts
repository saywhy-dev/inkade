import type { InkadeTranslationSchema } from "../zh-CN/index.ts";
import { enUSAgent } from "./agent.ts";
import { enUSClipper } from "./clipper.ts";
import { enUSCommon } from "./common.ts";
import { enUSControlUi } from "./control-ui.ts";
import { enUSDesktop } from "./desktop.ts";
import { enUSEditor } from "./editor.ts";
import { enUSEntities } from "./entities.ts";
import { mobileEnUS } from "./mobile.ts";
import { enUSSettings } from "./settings.ts";
import { enUSSync } from "./sync.ts";
import { enUSTemplate } from "./template.ts";
import { enUSWorkspace } from "./workspace.ts";

export const enUS: InkadeTranslationSchema = {
  ...enUSCommon,
  ...enUSWorkspace,
  ...enUSEditor,
  ...enUSTemplate,
  ...enUSSettings,
  ...enUSSync,
  ...enUSAgent,
  ...enUSClipper,
  ...enUSControlUi,
  ...enUSEntities,
  desktop: {
    ...enUSCommon.desktop,
    ...enUSDesktop.desktop,
  },
  mobile: mobileEnUS,
};
