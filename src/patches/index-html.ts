import { PatchError, wrap } from "../patching.js";
import type { Patch } from "../patching.js";

// The placeholder of the build id, the assemble command replaces it in the built index.html.
// Plain characters so the HTML minimizer of the Agama build keeps it unchanged.
export const BUILD_PLACEHOLDER = "__AGAMA_DEMO_BUILD__";

// The only change of the Agama sources: a script which starts the demo is the first thing in <head>.
// It is a classic (not deferred) script so it runs before the web UI, which is a module script.
export const indexHtml: Patch = {
  file: "src/index.html",
  id: "index-html",
  describe: "start the demo (boot.js) from the <head> of index.html",

  apply(content: string): string {
    // Anchored on the structure, not on the exact text: the first <head> tag
    const head = /<head(\s[^>]*)?>/i.exec(content);
    if (!head) throw new PatchError("no <head> tag found");

    const block = wrap(this.id, `<script src="demo/boot.js?v=${BUILD_PLACEHOLDER}"></script>`);
    const position = head.index + head[0].length;
    return `${content.slice(0, position)}\n${block}${content.slice(position)}`;
  },
};
