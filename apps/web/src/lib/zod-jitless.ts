import { z } from "zod";

// Zod's JIT probe calls `new Function("")`, which `script-src 'self'` blocks and reports as a
// CSP console error. `jitless` is read when each schema is constructed, so this module must be
// the very first import in the entrypoint (ES import evaluation is depth-first, in order).
z.config({ jitless: true });
