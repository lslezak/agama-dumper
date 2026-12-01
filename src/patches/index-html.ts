import { PatchError } from "../patching.js";
import type { Patch } from "../patching.js";

// The placeholder of the build id, the assemble command replaces it in the patched files.
export const BUILD_PLACEHOLDER = "__AGAMA_DEMO_BUILD__";

// The only change of the Agama web UI: a script which starts the demo is the first thing in <head>
// of the built index.html. It is a classic (not deferred) script so it runs before the web UI,
// which is a module script.
export const indexHtml: Patch = {
  file: "index.html",
  id: "index-html",
  describe: "start the demo (boot.js) from the <head> of index.html",

  apply(content: string): string {
    if (content.includes("demo/boot.js")) {
      throw new PatchError(
        "the build already contains the demo script, build the Agama web UI again from the " +
          "unmodified sources"
      );
    }

    // Anchored on the structure, not on the exact text: the first <head> tag
    const head = /<head(\s[^>]*)?>/i.exec(content);
    if (!head) throw new PatchError("no <head> tag found");

    const script = `<script src="demo/boot.js?v=${BUILD_PLACEHOLDER}"></script>`;
    const position = head.index + head[0].length;
    return `${content.slice(0, position)}${script}${content.slice(position)}`;
  },
};
