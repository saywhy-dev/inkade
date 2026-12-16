import "usehooks-ts";
import "./bootstrap-dom-env.ts";
import { createRoot, flushBootstrapDom } from "./bootstrap-dom-env.ts";

flushBootstrapDom();

export { createRoot, flushBootstrapDom };
