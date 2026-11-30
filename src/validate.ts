import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { build } from "esbuild";

import { canonicalHash } from "./canonical.js";
import { contract as dumperContract } from "./idle.js";
import { hasParameterValues } from "./path-parameters.js";
import { PRIVATE_ENDPOINTS } from "./private-endpoints.js";
import type { Assumption } from "./openapi-schema.js";

// Validation of the recorded data against the OpenAPI document of an Agama version: it tells
// whether the data has to be recorded again, see SPECIFICATION.md section 9.1.

// the demo sources, the same directory for src/ (tsx) and dist/ (compiled)
const DEMO_DIR = path.join(__dirname, "..", "demo");

// the problem is in the way the command is used or in reading the files (exit code 2), the data
// is not necessarily wrong
export class UsageError extends Error {}

export type Severity = "error" | "warning" | "info";

export interface Finding {
  // V1 ... V8, see the specification, "stale" for an old document, "fix" for the document corrections
  check: string;
  severity: Severity;
  message: string;
  // the API path and the language ("common" for the language independent data) of the problem
  path?: string;
  language?: string;
}

// ---- the recorded data

export interface RecordedDataset {
  dir: string;
  meta?: any;
  // dump.json, the language independent responses by API path (undefined if the file is missing)
  common?: Record<string, unknown>;
  // dump-<language>.json by language
  languages: Map<string, Record<string, unknown>>;
}

function readJson(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, "utf-8"));
  } catch (error) {
    throw new UsageError(`Cannot read ${file}: ${(error as Error).message}`);
  }
}

// Reads a dataset directory: meta.json, dump.json and all the dump-<language>.json files. Missing
// files are not an error here, they are findings of the validation.
export function loadRecordedDataset(dir: string): RecordedDataset {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new UsageError(`${dir} is not a directory with recorded data`);
  }

  const file = (name: string) => path.join(dir, name);
  const dataset: RecordedDataset = { dir, languages: new Map() };

  if (fs.existsSync(file("meta.json"))) dataset.meta = readJson(file("meta.json"));
  if (fs.existsSync(file("dump.json"))) dataset.common = readJson(file("dump.json"));

  for (const name of fs.readdirSync(dir).sort()) {
    const match = /^dump-([A-Za-z0-9_-]+)\.json$/.exec(name);
    if (match) dataset.languages.set(match[1], readJson(file(name)));
  }

  return dataset;
}

// the datasets below a directory, e.g. "dump": the directories which have a meta.json
export function findDatasets(root: string): string[] {
  if (!fs.existsSync(root)) return [];

  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, "meta.json")))
    .map((e) => path.join(root, e.name))
    .sort();
}

// ---- the OpenAPI document

// true if the value contains a reference to another file ("other.json#/..."), not only to the
// document itself ("#/...")
function externalReference(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = externalReference(item);
      if (found) return found;
    }
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "$ref" && typeof item === "string" && !item.startsWith("#")) return item;
      const found = externalReference(item);
      if (found) return found;
    }
  }
  return undefined;
}

export function loadOpenApi(source: string): any {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    throw new UsageError(
      `${source}: URLs are not supported. The OpenAPI document must be generated from the Agama ` +
        "checkout the web UI comes from: (cd agama/rust && cargo xtask openapi)"
    );
  }

  if (!fs.existsSync(source)) {
    throw new UsageError(
      `${source} not found. Generate the OpenAPI document of the Agama checkout: ` +
        "(cd agama/rust && cargo xtask openapi)"
    );
  }
  if (fs.statSync(source).isDirectory()) {
    throw new UsageError(
      `${source} is a directory, give the file: use openapi-full.json from "cargo xtask openapi"`
    );
  }

  const doc = readJson(source);
  if (!doc?.paths || typeof doc.paths !== "object") {
    throw new UsageError(`${source} is not an OpenAPI document (it has no paths)`);
  }

  const external = externalReference(doc);
  if (external) {
    throw new UsageError(
      `${source} refers to another file (${external}) which cannot be resolved. Use the ` +
        "monolithic openapi-full.json, not openapi.json"
    );
  }

  return doc;
}

// A correction of a mistake which is known to be in the OpenAPI document. The mistakes are in the
// generator of the document, not in the data, so the document is corrected before the data is
// validated against it (and the correction is reported). A correction is not applied if the
// document does not have the mistake (any more).
export interface DocumentFix {
  id: string;
  description: string;
  // corrects the document, returns true if it was changed
  apply(doc: any): boolean;
}

export const DOCUMENT_FIXES: DocumentFix[] = [
  {
    id: "system-storage",
    description:
      "SystemInfo.storage is documented as StorageProposal but the server returns " +
      "StorageSystemInfo (the proposal branch of link_subsystem_schemas.rs in Agama also matches " +
      "the system information); validating against StorageSystemInfo",
    apply(doc) {
      const properties = doc.components?.schemas?.SystemInfo?.properties;
      const target = "#/components/schemas/StorageSystemInfo";
      if (!doc.components?.schemas?.StorageSystemInfo) return false;
      if (!properties?.storage?.$ref?.endsWith("/StorageProposal")) return false;

      properties.storage = { $ref: target };
      return true;
    },
  },
];

// ---- the checks

const GET_SCHEMA = (path: string) =>
  `/paths/${path.replace(/~/g, "~0").replace(/\//g, "~1")}/get/responses/200/content/application~1json/schema`;

const BASE = "https://agama.invalid/openapi.json";

const isObject = (value: unknown): value is Record<string, any> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// finds the path of the OpenAPI document for the concrete API path: "/api/licenses/gpl-2.0" is
// "/api/licenses/{id}"
class PathIndex {
  private exact = new Set<string>();
  private templates: Array<{ path: string; regex: RegExp }> = [];

  constructor(doc: any) {
    for (const name of Object.keys(doc.paths)) {
      if (!name.includes("{")) {
        this.exact.add(name);
        continue;
      }

      const pattern = name
        .split("/")
        .map((s) => (/^\{.+\}$/.test(s) ? "[^/]+" : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
        .join("/");
      this.templates.push({ path: name, regex: new RegExp(`^${pattern}$`) });
    }
  }

  find(path: string): string | undefined {
    if (this.exact.has(path)) return path;
    return this.templates.find((t) => t.regex.test(path))?.path;
  }
}

interface Context {
  doc: any;
  index: PathIndex;
  dataset: RecordedDataset;
  maxErrors: number;
  validators: Map<string, any>;
  ajv: Ajv2020;
}

const isPrivate = (path: string) =>
  path.startsWith("/api/private/") || PRIVATE_ENDPOINTS.some((e) => e.path === path);

// the translated paths are marked by the vendor flag, in the path or in the operation
const isTranslated = (pathItem: any): boolean =>
  pathItem?.["x-agama-translated"] === true || pathItem?.get?.["x-agama-translated"] === true;

// the files of the dataset: [name of the language or "common", the responses]
function files(dataset: RecordedDataset): Array<[string, Record<string, unknown>]> {
  const list: Array<[string, Record<string, unknown>]> = [];
  if (dataset.common) list.push(["common", dataset.common]);
  for (const [language, data] of dataset.languages) list.push([language, data]);
  return list;
}

// all the recorded API paths, sorted
function recordedPaths(dataset: RecordedDataset): string[] {
  return [...new Set(files(dataset).flatMap(([, data]) => Object.keys(data)))].sort();
}

// V1: the recorded path still has a GET operation
function checkPaths(ctx: Context): Finding[] {
  const findings: Finding[] = [];

  for (const path of recordedPaths(ctx.dataset)) {
    if (isPrivate(path)) continue;

    const template = ctx.index.find(path);
    if (!template || !ctx.doc.paths[template].get) {
      findings.push({
        check: "V1",
        severity: "error",
        path,
        message: "no GET operation in the OpenAPI document",
      });
    }
  }
  return findings;
}

function schemaValidator(ctx: Context, template: string) {
  let validate = ctx.validators.get(template);
  if (validate === undefined) {
    validate = ctx.ajv.compile({ $ref: `${BASE}#${GET_SCHEMA(template)}` });
    ctx.validators.set(template, validate);
  }
  return validate;
}

function errorText(error: any): string {
  let text = `${error.instancePath || "/"}: ${error.message}`;
  if (error.keyword === "additionalProperties") text += ` '${error.params.additionalProperty}'`;
  if (error.keyword === "enum") text += ` (${error.params.allowedValues?.join(", ")})`;
  return text;
}

// V2: the recorded response is valid for the schema of the response
function checkSchemas(ctx: Context): Finding[] {
  const findings: Finding[] = [];
  const noSchema = new Set<string>();

  for (const [language, data] of files(ctx.dataset)) {
    for (const path of Object.keys(data).sort()) {
      const value = data[path];
      if (isPrivate(path) || value === null) continue;

      const template = ctx.index.find(path);
      if (!template || !ctx.doc.paths[template].get) continue;

      const schema =
        ctx.doc.paths[template].get.responses?.["200"]?.content?.["application/json"]?.schema;
      if (!schema) {
        if (!noSchema.has(template)) {
          noSchema.add(template);
          findings.push({
            check: "V2",
            severity: "warning",
            path,
            message: "the OpenAPI document has no JSON schema of the response, not validated",
          });
        }
        continue;
      }

      const validate = schemaValidator(ctx, template);
      if (validate(value)) continue;

      const errors: string[] = [...new Set<string>((validate.errors ?? []).map(errorText))];
      const shown = errors.slice(0, ctx.maxErrors);
      if (errors.length > shown.length) shown.push(`... and ${errors.length - shown.length} more`);

      for (const message of shown) {
        findings.push({ check: "V2", severity: "error", path, language, message });
      }
    }
  }
  return findings;
}

// V3: the translated data is in the language files, the other data is in dump.json
function checkTranslation(ctx: Context): Finding[] {
  const findings: Finding[] = [];
  const reported = new Set<string>();

  for (const [language, data] of files(ctx.dataset)) {
    for (const path of Object.keys(data).sort()) {
      if (isPrivate(path)) continue;
      const template = ctx.index.find(path);
      if (!template) continue;

      const translated = isTranslated(ctx.doc.paths[template]);
      const problem =
        language === "common" && translated
          ? "is translated in the OpenAPI document but it is recorded as language independent"
          : language !== "common" && !translated
            ? "is not translated in the OpenAPI document but it is recorded for each language"
            : undefined;

      const key = `${path} ${problem}`;
      if (problem && !reported.has(key)) {
        reported.add(key);
        findings.push({ check: "V3", severity: "error", path, message: problem });
      }
    }
  }
  return findings;
}

// V4: all the languages have the same paths and meta.json lists the language files
function checkFiles(ctx: Context): Finding[] {
  const { dataset } = ctx;
  const findings: Finding[] = [];
  const error = (message: string, extra: Partial<Finding> = {}) =>
    findings.push({ check: "V4", severity: "error", message, ...extra });

  if (!dataset.common) error("dump.json is missing");

  const all = new Set<string>();
  for (const data of dataset.languages.values()) Object.keys(data).forEach((p) => all.add(p));
  for (const [language, data] of dataset.languages) {
    for (const path of [...all].sort()) {
      if (!(path in data))
        error("recorded in other languages but missing here", { path, language });
    }
  }

  if (!dataset.meta) {
    error("meta.json is missing");
  } else {
    const listed: string[] = Array.isArray(dataset.meta.languages) ? dataset.meta.languages : [];
    const present = [...dataset.languages.keys()];
    for (const language of listed.filter((l) => !present.includes(l))) {
      error("listed in meta.json but there is no dump file", { language });
    }
    for (const language of present.filter((l) => !listed.includes(l))) {
      error("there is a dump file but it is not listed in meta.json", { language });
    }
  }
  return findings;
}

// V6: the GET paths of the document which are not recorded: the API has something new
function checkNewPaths(ctx: Context): Finding[] {
  const findings: Finding[] = [];
  const recorded = recordedPaths(ctx.dataset);

  for (const [name, item] of Object.entries<any>(ctx.doc.paths)) {
    if (!item?.get) continue;
    // only checks the login session, the dumper never records it
    if (name === "/api/auth") continue;

    if (!name.includes("{")) {
      if (!recorded.includes(name)) {
        findings.push({
          check: "V6",
          severity: "error",
          path: name,
          message: "new GET endpoint, not recorded",
        });
      }
      continue;
    }

    // a path with a parameter: there is a recorded value or the dumper records it (and there is
    // nothing to record, e.g. no license is referenced by a product)
    if (recorded.some((path) => ctx.index.find(path) === name)) continue;
    if (isTranslated(item) && hasParameterValues(name)) continue;

    findings.push({
      check: "V6",
      severity: "info",
      path: name,
      message: "GET endpoint with a parameter, the dumper cannot record it",
    });
  }
  return findings;
}

// V7: the recording is based on another document
function checkHash(ctx: Context, originalHash: string): Finding[] {
  const recorded = ctx.dataset.meta?.openapi?.sha256;
  if (typeof recorded !== "string" || recorded === originalHash) return [];

  return [
    {
      check: "V7",
      severity: "warning",
      message:
        "the OpenAPI document is not the one used for recording (sha256 differs). Differences " +
        "which do not break the data (new optional properties, descriptions) are not errors, but " +
        "recording the data again is advisable",
    },
  ];
}

// V8: the recorded data which is not in the OpenAPI document by design
function checkPrivate(ctx: Context): Finding[] {
  return recordedPaths(ctx.dataset)
    .filter(isPrivate)
    .map((path) => ({
      check: "V8",
      severity: "info" as const,
      path,
      message: "not covered by the OpenAPI document, not verified",
    }));
}

// ---- the validation

export interface DatasetReport {
  dir: string;
  title?: string;
  findings: Finding[];
}

export interface Report {
  // the findings which do not depend on a dataset
  findings: Finding[];
  datasets: DatasetReport[];
}

export interface ValidateInput {
  doc: any;
  datasets: RecordedDataset[];
  assumptions: Assumption[];
  maxErrors: number;
}

// The structure of the checks: a function for each check, returning its findings
export function validate({
  doc: original,
  datasets,
  assumptions,
  maxErrors,
}: ValidateInput): Report {
  const originalHash = canonicalHash(original);

  // the document is corrected (a copy), the corrections are reported
  const doc = structuredClone(original);
  const global: Finding[] = [];
  for (const fix of DOCUMENT_FIXES) {
    if (fix.apply(doc)) {
      global.push({
        check: "fix",
        severity: "info",
        message: `document corrected: ${fix.description}`,
      });
    }
  }

  // V5: the assumptions of the demo and of the dumper
  for (const assumption of assumptions) {
    const problem = assumption.check(doc);
    if (problem) {
      global.push({
        check: "V5",
        severity: "error",
        message: `${assumption.description}: ${problem}`,
      });
    }
  }

  const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
  // the whole document is the schema, so the references inside of it are resolved
  ajv.addSchema({ ...doc, $id: BASE }, undefined, false);
  const index = new PathIndex(doc);
  const validators = new Map();

  const reports = datasets.map((dataset) => {
    const ctx: Context = { doc, index, dataset, maxErrors, validators, ajv };
    const findings = [
      ...checkFiles(ctx),
      ...checkPaths(ctx),
      ...checkTranslation(ctx),
      ...checkSchemas(ctx),
      ...checkNewPaths(ctx),
      ...checkHash(ctx, originalHash),
      ...checkPrivate(ctx),
    ];
    return { dir: dataset.dir, title: dataset.meta?.title, findings };
  });

  return { findings: global, datasets: reports };
}

// ---- the demo and dumper assumptions

// The assumptions of the demo are declared in demo/sw/contract.ts next to the code which depends on
// them. The demo is not part of the compiled tool, so the file is bundled here.
export async function loadAssumptions(): Promise<Assumption[]> {
  const result = await build({
    entryPoints: [path.join(DEMO_DIR, "sw", "contract.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    write: false,
    outfile: "contract.js",
    logLevel: "silent",
  });

  const module = { exports: {} as { contract?: Assumption[] } };
  new Function("module", "exports", result.outputFiles[0].text)(module, module.exports);
  if (!module.exports.contract) throw new Error("demo/sw/contract.ts does not export the contract");

  return [...module.exports.contract, ...dumperContract];
}

// ---- the command

export interface ValidateOptions {
  // the OpenAPI file, undefined for the default one of the Agama checkout
  openapi?: string;
  // the web directory of the Agama checkout
  web: string;
  // the dataset directories, all datasets in "dump" if empty
  data: string[];
  strict: boolean;
  json: boolean;
  maxErrors: number;
}

export interface ValidateResult {
  // 0: compatible, 1: the data has to be recorded again, 2: the validation could not be done
  exitCode: 0 | 1 | 2;
  // the text for the standard output
  output: string;
}

interface GitInfo {
  describe?: string;
  // the time of the last commit, seconds
  commitTime?: number;
}

function gitInfo(dir: string): GitInfo {
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf-8" });
    return result.status === 0 ? result.stdout.trim() : undefined;
  };

  const time = Number(git("log", "-1", "--format=%ct"));
  return {
    describe: git("describe", "--tags", "--always"),
    commitTime: time > 0 ? time : undefined,
  };
}

// the ISO time without the seconds
const iso = (seconds: number) =>
  new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ");

const SYMBOL: Record<Severity, string> = { error: "✗", warning: "!", info: "i" };

function lineOf(finding: Finding): string {
  const where = [finding.path, finding.language && `[${finding.language}]`]
    .filter(Boolean)
    .join(" ");
  return `${SYMBOL[finding.severity]} ${finding.check} ${where ? where + ": " : ""}${finding.message}`;
}

const count = (findings: Finding[], severity: Severity) =>
  findings.filter((f) => f.severity === severity).length;

export async function runValidate(options: ValidateOptions): Promise<ValidateResult> {
  try {
    return await validateCommand(options);
  } catch (error) {
    return { exitCode: 2, output: `ERROR: ${(error as Error).message}\n` };
  }
}

async function validateCommand(options: ValidateOptions): Promise<ValidateResult> {
  const file = options.openapi ?? path.join(options.web, "..", "rust", "out", "openapi-full.json");
  const doc = loadOpenApi(file);

  const dirs = options.data.length > 0 ? options.data : findDatasets("dump");
  if (dirs.length === 0)
    throw new UsageError("No recorded data found, give the directories with --data");
  const datasets = dirs.map(loadRecordedDataset);

  const report = validate({
    doc,
    datasets,
    assumptions: await loadAssumptions(),
    maxErrors: options.maxErrors,
  });

  // an OpenAPI file older than the Agama checkout is not generated from it
  const git = gitInfo(path.join(options.web, ".."));
  const modified = fs.statSync(file).mtimeMs / 1000;
  if (git.commitTime && modified < git.commitTime) {
    report.findings.unshift({
      check: "stale",
      severity: "warning",
      message:
        `${file} (modified ${iso(modified)}) is older than the last commit of the Agama checkout ` +
        `(${iso(git.commitTime)}), generate it again: (cd agama/rust && cargo xtask openapi)`,
    });
  }

  const all = [...report.findings, ...report.datasets.flatMap((d) => d.findings)];
  const errors = count(all, "error");
  const warnings = count(all, "warning");
  const failed = errors > 0 || (options.strict && warnings > 0);
  const exitCode = failed ? 1 : 0;

  if (options.json) {
    const output = {
      openapi: {
        file,
        modified: iso(modified),
        sha256: canonicalHash(doc),
        version: doc.info?.version,
      },
      agama: git.describe,
      findings: report.findings,
      datasets: report.datasets,
      summary: { errors, warnings, info: count(all, "info") },
      compatible: errors === 0,
    };
    return { exitCode, output: JSON.stringify(output, null, 2) + "\n" };
  }

  const lines = [`OpenAPI document: ${file} (modified ${iso(modified)})`];
  if (git.describe) lines.push(`Agama checkout: ${git.describe}`);
  for (const finding of report.findings) lines.push(lineOf(finding));

  const incompatible: string[] = [];
  for (const dataset of report.datasets) {
    lines.push("", dataset.title ? `${dataset.dir}  (${dataset.title})` : dataset.dir);
    for (const finding of dataset.findings) lines.push(`  ${lineOf(finding)}`);
    if (dataset.findings.length === 0) lines.push("  no problems");

    const first = dataset.findings.find((f) => f.severity === "error");
    if (first)
      incompatible.push(
        `${dataset.dir} (first problem: ${first.check} ${first.path ?? first.message})`
      );
  }

  lines.push(
    "",
    `${errors} error${errors === 1 ? "" : "s"}, ${warnings} warning${warnings === 1 ? "" : "s"}`
  );
  if (incompatible.length > 0) {
    lines.push(
      `NOT compatible with ${file}, record again with agama-dumper: ${incompatible.join("; ")}`
    );
  }
  if (report.findings.some((f) => f.check === "V5")) {
    lines.push("The assumptions of the demo or the dumper do not hold, the code has to be adapted");
  }
  if (failed && errors === 0) lines.push("Failing because of the warnings (--strict)");

  return { exitCode, output: lines.join("\n") + "\n" };
}
