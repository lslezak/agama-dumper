import fs from "node:fs";
import path from "node:path";

// The framework for patching the Agama web UI sources, see SPECIFICATION.md section 8. A patch
// changes one file. The inserted text is wrapped in marker comments, so a patch is idempotent (an
// already patched file is detected) and it can be removed again.

export class PatchError extends Error {}

export interface Patch {
  // the file to change, relative to the web directory of the Agama checkout
  file: string;
  // used in the markers
  id: string;
  describe: string;
  // returns the new content, throws PatchError if the expected structure is not found
  apply(content: string): string;
}

const beginMarker = (id: string) => `<!-- agama-demo:begin ${id} -->`;
const endMarker = (id: string) => `<!-- agama-demo:end ${id} -->`;

// the text between the markers
export function wrap(id: string, text: string): string {
  return `${beginMarker(id)}\n${text}\n${endMarker(id)}`;
}

export function isPatched(content: string, id: string): boolean {
  return content.includes(beginMarker(id));
}

// the leading newline (inserted by the patch) belongs to the block, so removing it restores the
// original content exactly
export function removeBlock(content: string, id: string): string {
  if (!isPatched(content, id)) return content;

  const begin = content.indexOf(beginMarker(id));
  const end = content.indexOf(endMarker(id), begin);
  if (end < 0) throw new PatchError(`The end marker of the patch "${id}" is missing`);

  const from = content[begin - 1] === "\n" ? begin - 1 : begin;
  return content.slice(0, from) + content.slice(end + endMarker(id).length);
}

export type PatchState =
  // the patch is in the file
  | "patched"
  // the patch can be applied
  | "unpatched"
  // the patch cannot be applied, e.g. the structure of the file changed
  | "fails";

export interface PatchResult {
  patch: Patch;
  state: PatchState;
  // what happened or the reason of the failure
  message: string;
}

function read(webDir: string, patch: Patch): string {
  const file = path.join(webDir, patch.file);
  try {
    return fs.readFileSync(file, "utf-8");
  } catch (error) {
    throw new PatchError(`${patch.file}: cannot read ${file}: ${error}`);
  }
}

// the state of the patches, nothing is changed
export function checkPatches(webDir: string, patches: Patch[]): PatchResult[] {
  return patches.map((patch) => {
    try {
      const content = read(webDir, patch);
      if (isPatched(content, patch.id)) {
        return { patch, state: "patched", message: "already patched" };
      }
      patch.apply(content);
      return { patch, state: "unpatched", message: "would patch" };
    } catch (error) {
      return { patch, state: "fails", message: String((error as Error).message ?? error) };
    }
  });
}

// Applies the patches. All patches are applied in memory first and the files are written only if
// all of them succeed (the patch error is thrown and nothing is changed otherwise). With "force" the
// patches which are already there are removed and applied again.
export function applyPatches(
  webDir: string,
  patches: Patch[],
  { force = false } = {}
): PatchResult[] {
  const changes = new Map<string, string>();
  const results: PatchResult[] = [];

  for (const patch of patches) {
    let content = changes.get(patch.file) ?? read(webDir, patch);

    if (isPatched(content, patch.id)) {
      if (!force) {
        results.push({ patch, state: "patched", message: "already patched, not changed" });
        continue;
      }
      content = removeBlock(content, patch.id);
    }

    try {
      changes.set(patch.file, patch.apply(content));
    } catch (error) {
      throw new PatchError(
        `${patch.file}: the patch "${patch.id}" (${patch.describe}) cannot be applied: ` +
          `${(error as Error).message ?? error}`
      );
    }
    results.push({ patch, state: "patched", message: force ? "patched again" : "patched" });
  }

  for (const [file, content] of changes) fs.writeFileSync(path.join(webDir, file), content);
  return results;
}

// removes the patches
export function revertPatches(webDir: string, patches: Patch[]): PatchResult[] {
  const changes = new Map<string, string>();
  const results: PatchResult[] = [];

  for (const patch of patches) {
    const content = changes.get(patch.file) ?? read(webDir, patch);
    if (isPatched(content, patch.id)) {
      changes.set(patch.file, removeBlock(content, patch.id));
      results.push({ patch, state: "unpatched", message: "removed" });
    } else {
      results.push({ patch, state: "unpatched", message: "not patched, nothing to remove" });
    }
  }

  for (const [file, content] of changes) fs.writeFileSync(path.join(webDir, file), content);
  return results;
}
