import { zhCNAgent } from "./agent.ts";
import { zhCNClipper } from "./clipper.ts";
import { zhCNCommon } from "./common.ts";
import { zhCNControlUi } from "./control-ui.ts";
import { zhCNDesktop } from "./desktop.ts";
import { zhCNEditor } from "./editor.ts";
import { zhCNEntities } from "./entities.ts";
import { mobileZhCN } from "./mobile.ts";
import { zhCNSettings } from "./settings.ts";
import { zhCNSync } from "./sync.ts";
import { zhCNTemplate } from "./template.ts";
import { zhCNWorkspace } from "./workspace.ts";

export const zhCN = {
  ...zhCNCommon,
  ...zhCNWorkspace,
  ...zhCNEditor,
  ...zhCNTemplate,
  ...zhCNSettings,
  ...zhCNSync,
  ...zhCNAgent,
  ...zhCNClipper,
  ...zhCNControlUi,
  ...zhCNEntities,
  desktop: {
    ...zhCNCommon.desktop,
    ...zhCNDesktop.desktop,
  },
  mobile: mobileZhCN,
} as const;

type DeepStringRecord<T> = {
  readonly [K in keyof T]: T[K] extends string ? string : DeepStringRecord<T[K]>;
};

export type InkadeTranslationSchema = DeepStringRecord<typeof zhCN>;
