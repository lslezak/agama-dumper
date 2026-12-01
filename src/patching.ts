import fs from "node:fs";
import path from "node:path";

// The framework for patching the built Agama web UI, see SPECIFICATION.md section 8. A patch
// changes one file of the build output (dist/). The Agama sources are never touched, the patches
// are applied by "assemble" to the copy of the build in the site directory.

export class PatchError extends Error {}

export interface Patch {
  // the file to change, relative to the build directory (web/dist) of the Agama checkout
  file: string;
  // used in the messages
  id: string;
  describe: string;
  // returns the new content, throws PatchError if the expected structure is not found
  apply(content: string): string;
}

export type PatchState =
  // the patch can be applied
  | "applies"
  // the patch cannot be applied, e.g. the structure of the file changed
  | "fails";

export interface PatchResult {
  patch: Patch;
  state: PatchState;
  // what happened or the reason of the failure
  message: string;
}

function read(buildDir: string, patch: Patch): string {
  const file = path.join(buildDir, patch.file);
  try {
    return fs.readFileSync(file, "utf-8");
  } catch (error) {
    throw new PatchError(`${patch.file}: cannot read ${file}: ${error}`);
  }
}

// Applies the patches to the files of the build directory in memory, nothing is written. Returns
// the new content of every changed file (relative path => content). All the patches are applied or
// the PatchError is thrown.
export function patchBuild(buildDir: string, patches: Patch[]): Map<string, string> {
  const changes = new Map<string, string>();

  for (const patch of patches) {
    const content = changes.get(patch.file) ?? read(buildDir, patch);
    try {
      changes.set(patch.file, patch.apply(content));
    } catch (error) {
      throw new PatchError(
        `${patch.file}: the patch "${patch.id}" (${patch.describe}) cannot be applied: ` +
          `${(error as Error).message ?? error}`
      );
    }
  }

  return changes;
}

// Dry run: whether the patches can be applied to the build directory, nothing is changed.
export function checkPatches(buildDir: string, patches: Patch[]): PatchResult[] {
  return patches.map((patch) => {
    try {
      patchBuild(buildDir, [patch]);
      return { patch, state: "applies", message: "can be applied" };
    } catch (error) {
      return { patch, state: "fails", message: String((error as Error).message ?? error) };
    }
  });
}
