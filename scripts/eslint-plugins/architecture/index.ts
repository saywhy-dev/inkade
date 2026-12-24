import { boundaryRules } from "./rules-boundaries.ts";
import { contractRules } from "./rules-contracts.ts";
import { controlFlowRules } from "./rules-control-flow.ts";
import { domainLiteralRules } from "./rules-domain-literals.ts";
import { hygieneRules } from "./rules-hygiene.ts";
import { layoutRules } from "./rules-layout.ts";
import { reactRules } from "./rules-react.ts";
import { testAndTypeRules } from "./rules-test-and-types.ts";
import { uiHygieneRules } from "./rules-ui-hygiene.ts";
import { uiPrimitiveRules } from "./rules-ui-primitives.ts";

export const inkadeArchitecturePlugin = {
  meta: {
    name: "inkade-arch",
    version: "0.2.0",
  },
  rules: {
    ...boundaryRules,
    ...contractRules,
    ...domainLiteralRules,
    ...reactRules,
    ...hygieneRules,
    ...layoutRules,
    ...controlFlowRules,
    ...uiPrimitiveRules,
    ...uiHygieneRules,
    ...testAndTypeRules,
  },
};
