#! /usr/bin/env node

import { program } from "commander";

import { warn } from "./log.js";
import { assemble, buildDemo, typecheckUi, watchDemo } from "./assemble.js";
import { PATCHES } from "./patches/index.js";
import { applyPatches, checkPatches, revertPatches } from "./patching.js";
import type { PatchResult } from "./patching.js";
import fs from "node:fs";
import path from "node:path";

// the default Agama checkout
const DEFAULT_WEB = "agama/web";

program.description("Build the Agama web UI demo: patch the web UI and assemble the demo site");

function print(results: PatchResult[]) {
  for (const { patch, message } of results) warn(`${patch.file}: ${patch.id}: ${message}`);
}

// run a command, print the error and exit with a failure
function run(action: () => void | Promise<void>) {
  return async () => {
    try {
      await action();
    } catch (error) {
      warn(`ERROR: ${(error as Error).message ?? error}`);
      process.exit(1);
    }
  };
}

const webOption = ["-w, --web <dir>", "Web directory of the Agama checkout", DEFAULT_WEB] as const;

program
  .command("patch")
  .description("Patch the Agama web UI sources (idempotent)")
  .option(...webOption)
  .option("-f, --force", "Apply the patches again if they are already there")
  .action((options) =>
    run(() => print(applyPatches(options.web, PATCHES, { force: options.force })))()
  );

program
  .command("unpatch")
  .description("Remove the patches from the Agama web UI sources")
  .option(...webOption)
  .action((options) => run(() => print(revertPatches(options.web, PATCHES)))());

program
  .command("check")
  .description(
    "Check that the patches can be applied to the Agama web UI sources and that the demo UI " +
      "fits the React and PatternFly of that Agama version"
  )
  .option(...webOption)
  .action((options) =>
    run(() => {
      const results = checkPatches(options.web, PATCHES);
      print(results);
      let failed = results.some((r) => r.state === "fails");

      const problems = typecheckUi(options.web);
      if (problems.length > 0) {
        warn("The demo UI does not fit the Agama web UI dependencies:");
        problems.forEach((line) => warn(`  ${line}`));
        failed = true;
      } else {
        warn("The demo UI fits the Agama web UI dependencies");
      }

      if (failed) process.exit(1);
    })()
  );

program
  .command("build-demo")
  .description("Bundle only the demo code, for development")
  .option(...webOption)
  .option("-o, --out <dir>", "Output directory", "build/demo")
  .option("--watch", "Rebuild when the sources change")
  .action((options) =>
    run(async () => {
      if (options.watch) return watchDemo(options.web, options.out);

      for (const { file, content } of await buildDemo(options.web)) {
        const target = path.join(options.out, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content);
        warn(`Writing ${target} (${content.length} bytes)`);
      }
    })()
  );

program
  .command("assemble")
  .description("Build the demo site from the built Agama web UI, the demo code and the data")
  .option(...webOption)
  .option("-d, --data <dir...>", "Dataset directories, the first one is the default", [
    "dump/tumbleweed",
  ])
  .option("-o, --out <dir>", "Output directory", "site")
  .action((options) =>
    run(async () => {
      const result = await assemble(options);
      warn(`Created ${result.out}: ${result.files} files, build ${result.buildId}`);
    })()
  );

program.parse();
