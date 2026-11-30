import type { Patch } from "../patching.js";
import { indexHtml } from "./index-html.js";

// The registry of the patches. To adapt the demo to a new Agama version add a patch module and
// list it here, this is the only place.
export const PATCHES: Patch[] = [indexHtml];
