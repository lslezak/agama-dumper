import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { build, context } from "esbuild";
import type { BuildOptions } from "esbuild";

import { BUILD_PLACEHOLDER } from "./patches/index-html.js";
import { warn } from "./log.js";

// Builds the demo site: the bundled demo code, the Agama web UI build and the recorded data in one
// directory, see SPECIFICATION.md section 9.

// the demo sources, the same directory for src/ (tsx) and dist/ (compiled)
const DEMO_DIR = path.join(__dirname, "..", "demo");

// the script of the patch in the built index.html
const BOOT_SCRIPT = new RegExp(`<script src="demo/boot\\.js\\?v=${BUILD_PLACEHOLDER}"></script>`);

// A file in the output directory marks it as created by this tool, so it is safe to replace it.
const SITE_MARKER = ".agama-demo-site";

// the bundles: the entry point and the file in the output directory
const BUNDLES = [
  { entry: "boot.ts", file: "demo/boot.js" },
  // must be in the root: the scope of a worker is the directory it is served from
  { entry: "sw/sw.ts", file: "sw.js" },
];

function bundleOptions(entry: string): BuildOptions {
  return {
    entryPoints: [path.join(DEMO_DIR, entry)],
    bundle: true,
    // a classic script, not a module
    format: "iife",
    target: "es2020",
    minify: true,
    legalComments: "none",
    logLevel: "warning",
  };
}

export interface BuiltFile {
  // the path in the site
  file: string;
  content: Buffer;
}

// bundle the demo code, resolves to the files
export async function buildDemo(): Promise<BuiltFile[]> {
  const files: BuiltFile[] = [];

  for (const { entry, file } of BUNDLES) {
    const result = await build({ ...bundleOptions(entry), write: false, outfile: file });
    for (const output of result.outputFiles) {
      files.push({ file, content: Buffer.from(output.contents) });
    }
  }

  return files;
}

// bundle the demo code into a directory and rebuild it when the sources change
export async function watchDemo(outDir: string) {
  for (const { entry, file } of BUNDLES) {
    const ctx = await context({ ...bundleOptions(entry), outfile: path.join(outDir, file) });
    await ctx.watch();
    warn(`Watching ${entry}, writing ${path.join(outDir, file)}`);
  }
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

export async function assemble({ web, data, out }: AssembleOptions) {
  const dist = path.join(web, "dist");
  const indexFile = path.join(dist, "index.html");

  if (!fs.existsSync(indexFile)) {
    throw new Error(
      `${indexFile} not found, build the Agama web UI first (cd ${web} && npm run build)`
    );
  }
  const index = fs.readFileSync(indexFile, "utf-8");
  // The comment markers do not survive the HTML minimizer of the Agama build, the script tag with
  // the placeholder of the build id does.
  if (!BOOT_SCRIPT.test(index)) {
    throw new Error(
      `${indexFile} does not contain the demo patch. Run "agama-demo patch" and build the Agama ` +
        "web UI again."
    );
  }

  const datasets = data.map(readDataset);
  const ids = datasets.map((d) => d.id);
  if (new Set(ids).size !== ids.length) throw new Error(`Duplicate dataset ids: ${ids.join(", ")}`);

  const built = await buildDemo();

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
  hash.update(index);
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

  // the placeholder is replaced, so the stale pre-compressed variants of the file are removed
  write("index.html", index.replaceAll(BUILD_PLACEHOLDER, buildId));
  for (const ext of PRECOMPRESSED) fs.rmSync(path.join(out, `index.html${ext}`), { force: true });

  return { buildId, out, files: listFiles(out).length };
}
