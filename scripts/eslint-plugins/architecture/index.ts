import { boundaryRules } from "./rules-boundaries.ts";
import { controlFlowRules } from "./rules-control-flow.ts";
import { hygieneRules } from "./rules-hygiene.ts";
import { reactRules } from "./rules-react.ts";

export const inkadeArchitecturePlugin = {
  meta: {
    name: "inkade-arch",
    version: "0.2.0",
  },
  rules: {
    ...boundaryRules,
    ...reactRules,
    ...hygieneRules,
    ...controlFlowRules,
  },
};
