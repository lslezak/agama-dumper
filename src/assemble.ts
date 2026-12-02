import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build, context } from "esbuild";
import type { BuildOptions } from "esbuild";

import { BUILD_PLACEHOLDER } from "./patches/index-html.js";
import { PATCHES } from "./patches/index.js";
import { patchBuild } from "./patching.js";
import { warn } from "./log.js";

// Builds the demo site: the bundled demo code, the Agama web UI build and the recorded data in one
// directory, see SPECIFICATION.md section 9.

// the demo sources, the same directory for src/ (tsx) and dist/ (compiled)
const DEMO_DIR = path.join(__dirname, "..", "demo");

// A file in the output directory marks it as created by this tool, so it is safe to replace it.
const SITE_MARKER = ".agama-demo-site";

// The bundles: the entry point and the file in the output directory.
interface Bundle {
  entry: string;
  file: string;
  // the demo UI uses React and PatternFly from the Agama checkout, the other bundles have no
  // dependencies
  ui?: boolean;
}

const BUNDLES: Bundle[] = [
  { entry: "boot.ts", file: "demo/boot.js" },
  // must be in the root: the scope of a worker is the directory it is served from
  { entry: "sw/sw.ts", file: "sw.js" },
  // it also creates demo/ui.css (the styles of the PatternFly components)
  { entry: "ui/index.tsx", file: "demo/ui.js", ui: true },
];

// the directory with the packages of the Agama web UI
function agamaModules(web: string): string {
  const modules = path.join(web, "node_modules");
  if (
    !fs.existsSync(path.join(modules, "react")) ||
    !fs.existsSync(path.join(modules, "@patternfly"))
  ) {
    throw new Error(
      `React and PatternFly were not found in ${modules}. The demo UI uses the packages of the ` +
        `Agama web UI, install them first (cd ${web} && npm ci)`
    );
  }
  return modules;
}

// where the (not written) output is, only to find out the file names
const VIRTUAL_OUT = path.join(path.sep, "agama-demo-out");

function bundleOptions({ entry, file, ui }: Bundle, web: string): BuildOptions {
  return {
    entryPoints: [path.join(DEMO_DIR, entry)],
    bundle: true,
    // a classic script, not a module
    format: "iife",
    target: "es2020",
    minify: true,
    legalComments: "none",
    logLevel: "warning",
    outfile: path.join(VIRTUAL_OUT, file),
    ...(ui && {
      jsx: "automatic",
      // the packages of the Agama web UI, so the demo UI has the same React and PatternFly
      nodePaths: [agamaModules(web)],
      define: { "process.env.NODE_ENV": '"production"' },
    }),
  };
}

export interface BuiltFile {
  // the path in the site
  file: string;
  content: Buffer;
}

// bundle the demo code, resolves to the files (the UI bundle has two: the code and the styles)
export async function buildDemo(web: string): Promise<BuiltFile[]> {
  const files: BuiltFile[] = [];

  for (const bundle of BUNDLES) {
    const result = await build({ ...bundleOptions(bundle, web), write: false });
    for (const output of result.outputFiles) {
      files.push({
        file: path.relative(VIRTUAL_OUT, output.path).split(path.sep).join("/"),
        content: Buffer.from(output.contents),
      });
    }
  }

  return files;
}

// bundle the demo code into a directory and rebuild it when the sources change
export async function watchDemo(web: string, outDir: string) {
  for (const bundle of BUNDLES) {
    const options = bundleOptions(bundle, web);
    const ctx = await context({ ...options, outfile: path.join(outDir, bundle.file) });
    await ctx.watch();
    warn(`Watching ${bundle.entry}, writing ${path.join(outDir, bundle.file)}`);
  }
}

// the TypeScript compiler of this project (the "exports" of the package do not allow to resolve the
// file directly)
function tscPath(): string {
  const root = path.dirname(require.resolve("typescript/package.json"));
  return path.join(root, "bin", "tsc");
}

// Type checks the demo UI against the React and PatternFly of the Agama checkout. A new Agama
// release can change their API, this finds it. Resolves to the problems found (empty if none).
export function typecheckUi(web: string): string[] {
  const modules = path.resolve(agamaModules(web));
  const config = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "agama-demo-")), "tsconfig.json");

  fs.writeFileSync(
    config,
    JSON.stringify({
      extends: path.join(DEMO_DIR, "tsconfig.ui.json"),
      compilerOptions: { paths: { "*": [`${modules}/@types/*`, `${modules}/*`] } },
      include: [path.join(DEMO_DIR, "ui/**/*"), path.join(DEMO_DIR, "shared/**/*")],
    })
  );

  const result = spawnSync(process.execPath, [tscPath(), "-p", config], {
    encoding: "utf-8",
  });
  fs.rmSync(path.dirname(config), { recursive: true, force: true });

  if (result.status === 0) return [];
  return `${result.stdout}${result.stderr}`.split("\n").filter((line) => line.trim() !== "");
}

// one dataset: a directory with meta.json, dump.json and dump-<language>.json
interface Dataset {
  id: string;
  meta: any;
  // the files by their name, as compact JSON
  files: Map<string, Buffer>;
}

export function readDataset(dir: string): Dataset {
  const read = (name: string) => {
    const file = path.join(dir, name);
    try {
      return JSON.parse(fs.readFileSync(file, "utf-8"));
    } catch (error) {
      throw new Error(`Cannot read ${file}: ${error}`);
    }
  };

  const meta = read("meta.json");
  if (typeof meta.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(meta.id)) {
    throw new Error(`${dir}/meta.json: invalid dataset id`);
  }
  if (!Array.isArray(meta.languages) || meta.languages.length === 0) {
    throw new Error(`${dir}/meta.json: no languages`);
  }

  // compact JSON, the files are only read by the demo
  const files = new Map<string, Buffer>();
  for (const name of [
    "meta.json",
    "dump.json",
    ...meta.languages.map((l: string) => `dump-${l}.json`),
  ]) {
    files.set(name, Buffer.from(JSON.stringify(read(name))));
  }

  return { id: meta.id, meta, files };
}

export interface AssembleOptions {
  // the web directory of the Agama checkout
  web: string;
  // the dataset directories, the first one is the default
  data: string[];
  out: string;
}

// the pre-compressed variants of a file (created by the production build of Agama)
const PRECOMPRESSED = [".gz", ".br"];

// the files in the directory, relative to it
function listFiles(dir: string, base = dir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full, base) : [path.relative(base, full)];
  });
}

// the output of a git command, undefined if it failed (not a git checkout, no git, ...)
function git(cwd: string, ...args: string[]): string | undefined {
  const result = spawnSync("git", args, { cwd, encoding: "utf-8" });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

// "2026-12-01 abcdef123" => the date and the short hash
function dateAndCommit(output: string | undefined): { date?: string; commit?: string } {
  const [date, commit] = output?.split(" ") ?? [];
  return date && commit ? { date, commit } : {};
}

// The details shown in the welcome dialog (demo/about.json). It is read by demo/ui/logic.ts, keep
// both in sync. Everything which cannot be found out (e.g. no git) is just left out.
export interface About {
  // the date of the build (UTC)
  build: { date: string };
  // this demo project (its git repository), the date and the short hash of HEAD
  demo: { date?: string; commit?: string; modified?: boolean };
  // the Agama checkout the web UI was built from
  agama: { version?: string; date?: string };
  datasets: {
    id: string;
    title?: string;
    // the date and the short hash of the last git commit which changed the data
    date?: string;
    commit?: string;
    // the data has changes which are not committed
    modified?: boolean;
  }[];
}

export function readAbout(web: string, dirs: string[], datasets: Dataset[]): About {
  // The checkout is the parent of the "web" directory. Do not use git of some surrounding
  // repository, it would report a wrong version.
  const root = path.resolve(web, "..");
  const isCheckout = (() => {
    const top = git(root, "rev-parse", "--show-toplevel");
    return top !== undefined && fs.realpathSync(top) === fs.realpathSync(root);
  })();
  const head = isCheckout ? dateAndCommit(git(root, "log", "-1", "--format=%cs %h")) : {};
  const agama = isCheckout
    ? { version: git(root, "describe", "--tags", "--always"), date: head.date }
    : {};
  // use the same length of the commit hash for the data as git chose for the Agama checkout
  const abbrev = head.commit ? [`--abbrev=${head.commit.length}`] : [];

  // The demo itself: its own git repository. The Agama checkout is usually inside of it (untracked),
  // it must not make the demo "modified".
  const demoRoot = path.resolve(DEMO_DIR, "..");
  const isDemoRepo = (() => {
    const top = git(demoRoot, "rev-parse", "--show-toplevel");
    return top !== undefined && fs.realpathSync(top) === fs.realpathSync(demoRoot);
  })();
  const demoStatus = isDemoRepo
    ? git(demoRoot, "status", "--porcelain", "--", ".", `:(exclude)${path.relative(demoRoot, root)}`)
    : undefined;
  const demo = isDemoRepo
    ? {
        ...dateAndCommit(git(demoRoot, "log", "-1", ...abbrev, "--format=%cs %h")),
        ...(demoStatus ? { modified: true } : {}),
      }
    : {};

  return {
    build: { date: new Date().toISOString().slice(0, 10) },
    demo,
    agama,
    datasets: datasets.map((dataset, i) => {
      const dir = path.resolve(dirs[i]);
      const status = git(dir, "status", "--porcelain", "--", ".");
      return {
        id: dataset.id,
        title: dataset.meta.title,
        ...dateAndCommit(git(dir, "log", "-1", ...abbrev, "--format=%cs %h", "--", ".")),
        ...(status ? { modified: true } : {}),
      };
    }),
  };
}

export async function assemble({ web, data, out }: AssembleOptions) {
  const dist = path.join(web, "dist");
  const indexFile = path.join(dist, "index.html");

  if (!fs.existsSync(indexFile)) {
    throw new Error(
      `${indexFile} not found, build the Agama web UI first (cd ${web} && npm run build)`
    );
  }
  // The patches are applied in memory, before anything is written. They change only the copy of
  // the build in the output directory, the Agama sources and its build are not modified.
  const patched = patchBuild(dist, PATCHES);

  const datasets = data.map(readDataset);
  const ids = datasets.map((d) => d.id);
  if (new Set(ids).size !== ids.length) throw new Error(`Duplicate dataset ids: ${ids.join(", ")}`);

  const built = await buildDemo(web);

  // The build id changes with every change of the demo code or the data, it is used to refresh the
  // files cached by the browser and by the Service Worker.
  const hash = crypto.createHash("sha256");
  for (const { file, content } of [...built].sort((a, b) => a.file.localeCompare(b.file))) {
    hash.update(file).update(content);
  }
  for (const dataset of datasets) {
    for (const [name, content] of dataset.files)
      hash.update(`${dataset.id}/${name}`).update(content);
  }
  for (const [file, content] of [...patched].sort(([a], [b]) => a.localeCompare(b))) {
    hash.update(file).update(content);
  }
  const buildId = hash.digest("hex").slice(0, 12);

  // the output directory is replaced, but only if it is empty or was created by this tool
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) {
    if (!fs.existsSync(path.join(out, SITE_MARKER))) {
      throw new Error(`${out} exists and was not created by agama-demo, refusing to replace it`);
    }
  }
  fs.rmSync(out, { recursive: true, force: true });
  fs.cpSync(dist, out, { recursive: true });
  fs.writeFileSync(path.join(out, SITE_MARKER), "");

  const write = (file: string, content: string | Buffer) => {
    const target = path.join(out, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };

  for (const { file, content } of built) write(file, content);

  for (const dataset of datasets) {
    for (const [name, content] of dataset.files) write(`demo/data/${dataset.id}/${name}`, content);
  }
  write("demo/data/index.json", JSON.stringify(datasets.map((d) => d.meta)));
  // not a part of the build id: the date changes with every build, the cache of the browser and of
  // the worker is not affected by it (the UI reads the file without the cache)
  write("demo/about.json", JSON.stringify(readAbout(web, data, datasets)));

  // The patched files replace the copies of the build. The stale pre-compressed variants of them
  // are removed.
  for (const [file, content] of patched) {
    write(file, content.replaceAll(BUILD_PLACEHOLDER, buildId));
    for (const ext of PRECOMPRESSED) fs.rmSync(path.join(out, `${file}${ext}`), { force: true });
  }

  return { buildId, out, files: listFiles(out).length };
}
