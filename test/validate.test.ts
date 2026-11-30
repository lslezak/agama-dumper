import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { canonicalHash } from "../src/canonical.js";
import {
  DOCUMENT_FIXES,
  UsageError,
  findDatasets,
  loadAssumptions,
  loadOpenApi,
  loadRecordedDataset,
  runValidate,
  validate,
} from "../src/validate.js";
import type { Finding, RecordedDataset, Report } from "../src/validate.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "agama-validate-test-"));
const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content, null, 2));
};

// ---- a small OpenAPI document with the parts the demo depends on

const json = (schema: unknown) => ({
  responses: { "200": { content: { "application/json": { schema } } } },
});
const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });

function openapi(): any {
  return {
    openapi: "3.1.0",
    info: { title: "test", version: "0.1.0" },
    paths: {
      "/api/auth": { get: {}, post: {}, delete: {} },
      "/api/config": { get: json(ref("Config")), put: {} },
      "/api/extended_config": { get: json(ref("Config")) },
      "/api/system": { get: { ...json(ref("SystemInfo")), "x-agama-translated": true } },
      "/api/status": { get: { ...json(ref("Status")), "x-agama-translated": true } },
      "/api/licenses/{id}": { get: { ...json(ref("License")), "x-agama-translated": true } },
      "/api/action": {
        post: { requestBody: { content: { "application/json": { schema: ref("Action") } } } },
      },
    },
    components: {
      schemas: {
        Config: {
          type: "object",
          additionalProperties: false,
          properties: {
            product: {
              type: "object",
              properties: { id: { type: "string" } },
              additionalProperties: false,
            },
            l10n: ref("L10n"),
          },
        },
        L10n: {
          type: "object",
          additionalProperties: false,
          properties: { locale: { type: ["string", "null"] }, keymap: { type: "string" } },
        },
        SystemInfo: {
          type: "object",
          additionalProperties: false,
          required: ["products", "l10n"],
          properties: {
            products: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  licenses: { type: "array", items: { type: "string" } },
                },
              },
            },
            l10n: ref("L10n"),
            storage: ref("StorageSystemInfo"),
          },
        },
        StorageSystemInfo: {
          type: "object",
          additionalProperties: false,
          properties: { devices: { type: "array" } },
        },
        StorageProposal: {
          type: "object",
          additionalProperties: false,
          properties: { actions: { type: "array" } },
        },
        Status: {
          type: "object",
          required: ["stage", "tasks", "progresses"],
          properties: {
            stage: { enum: ["configuring", "installing"] },
            tasks: { type: "array" },
            progresses: { type: "array" },
          },
        },
        License: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string" }, body: { type: "string" } },
        },
        Action: {
          oneOf: [
            { enum: ["install"], type: "string" },
            {
              type: "object",
              additionalProperties: false,
              required: ["configureL10n"],
              properties: {
                configureL10n: {
                  type: "object",
                  properties: { locale: { type: "string" }, keymap: { type: "string" } },
                },
              },
            },
          ],
        },
      },
    },
  };
}

// ---- recorded data made from the document

const system = (language: string) => ({
  products: [{ id: "Tumbleweed", licenses: [] }],
  l10n: { locale: language.replace("-", "_") + ".UTF-8", keymap: "us" },
  storage: { devices: [] },
});

function recorded(doc: any = openapi(), languages = ["de-DE", "en-US"], dir = tmp()): string {
  write(path.join(dir, "meta.json"), {
    id: "demo",
    title: "Demo",
    languages,
    openapi: { sha256: canonicalHash(doc) },
  });
  write(path.join(dir, "dump.json"), {
    "/api/config": { product: { id: "Tumbleweed" } },
    "/api/extended_config": { l10n: { locale: "en_US.UTF-8" }, product: { id: "Tumbleweed" } },
    "/api/private/storage_model": { boot: {} },
  });
  for (const language of languages) {
    write(path.join(dir, `dump-${language}.json`), {
      "/api/system": system(language),
      "/api/status": { stage: "configuring", tasks: [], progresses: [] },
    });
  }
  return dir;
}

// validates with no assumptions, unless they are given
function run(doc: any, dir: string, assumptions: any[] = []): Report {
  return validate({ doc, datasets: [loadRecordedDataset(dir)], assumptions, maxErrors: 5 });
}

const findings = (report: Report): Finding[] => report.datasets[0].findings;
const of = (report: Report, check: string) => findings(report).filter((f) => f.check === check);
const errors = (report: Report) =>
  [...report.findings, ...findings(report)].filter((f) => f.severity === "error");

test("data which fits the document has no problems", () => {
  const doc = openapi();
  const report = run(doc, recorded(doc));
  assert.deepEqual(errors(report), []);
  // only the information about the private endpoint
  assert.deepEqual(
    findings(report).map((f) => f.check),
    ["V8"]
  );
});

test("V1: an endpoint which is not in the document any more", () => {
  const doc = openapi();
  const dir = recorded(doc);
  delete doc.paths["/api/extended_config"];
  doc.paths["/api/config"] = { put: {} };

  const report = run(doc, dir);
  assert.deepEqual(
    of(report, "V1")
      .map((f) => f.path)
      .sort(),
    ["/api/config", "/api/extended_config"]
  );
  assert.ok(of(report, "V1").every((f) => f.severity === "error"));
});

test("V2: a value of a wrong type, an unknown property and a missing required property", () => {
  const doc = openapi();
  const dir = recorded(doc);
  const file = path.join(dir, "dump-en-US.json");
  const data = JSON.parse(fs.readFileSync(file, "utf-8"));
  data["/api/system"].products = "not an array";
  data["/api/system"].l10n.extra = true;
  delete data["/api/status"].tasks;
  write(file, data);

  const report = run(doc, dir);
  const messages = of(report, "V2").map((f) => `${f.path} [${f.language}] ${f.message}`);
  assert.ok(
    messages.some((m) => /\/api\/system \[en-US\] \/products: must be array/.test(m)),
    messages.join("\n")
  );
  assert.ok(messages.some((m) => /\/l10n: must NOT have additional properties 'extra'/.test(m)));
  assert.ok(
    messages.some((m) => /\/api\/status \[en-US\] \/: must have required property 'tasks'/.test(m))
  );
  // the other language is fine
  assert.ok(of(report, "V2").every((f) => f.language === "en-US"));
});

test("V2: the path with a parameter is validated against the schema of its template", () => {
  const doc = openapi();
  const dir = recorded(doc);
  const file = path.join(dir, "dump-en-US.json");
  const data = JSON.parse(fs.readFileSync(file, "utf-8"));
  data["/api/licenses/gpl-2.0"] = { body: "text" };
  write(file, data);

  const report = run(doc, dir);
  assert.deepEqual(of(report, "V1"), []);
  assert.deepEqual(
    of(report, "V2").map((f) => f.message),
    ["/: must have required property 'id'"]
  );

  data["/api/licenses/gpl-2.0"] = { id: "gpl-2.0", body: "text" };
  write(file, data);
  assert.deepEqual(of(run(doc, dir), "V2"), []);
});

test("V2: the number of errors for a path is limited", () => {
  const doc = openapi();
  const dir = recorded(doc);
  const file = path.join(dir, "dump-en-US.json");
  const data = JSON.parse(fs.readFileSync(file, "utf-8"));
  data["/api/system"].l10n = Object.fromEntries(
    Array.from({ length: 9 }, (_, i) => [`extra${i}`, 1])
  );
  write(file, data);

  const messages = of(run(doc, dir), "V2").map((f) => f.message);
  // 5 errors and the number of the others
  assert.equal(messages.length, 6);
  assert.match(messages.at(-1)!, /\.\.\. and 4 more/);
});

test("V2: a recording of 'not found' (null) is not validated, a response without a schema is a warning", () => {
  const doc = openapi();
  const dir = recorded(doc);
  const file = path.join(dir, "dump-en-US.json");
  const data = JSON.parse(fs.readFileSync(file, "utf-8"));
  data["/api/system"] = null;
  write(file, data);
  assert.deepEqual(of(run(doc, dir), "V2"), []);

  doc.paths["/api/status"].get = {
    "x-agama-translated": true,
    responses: { "200": { description: "no content" } },
  };
  const [warning] = of(run(doc, dir), "V2");
  assert.equal(warning.severity, "warning");
  assert.equal(warning.path, "/api/status");
});

test("V3: the translation flag must agree with the file the data is in", () => {
  const doc = openapi();
  const dir = recorded(doc);
  // dump.json has a path which became translated, the language files have a path which did not
  doc.paths["/api/config"].get["x-agama-translated"] = true;
  delete doc.paths["/api/status"].get["x-agama-translated"];

  const report = run(doc, dir);
  const v3 = of(report, "V3");
  assert.deepEqual(v3.map((f) => f.path).sort(), ["/api/config", "/api/status"]);
  assert.match(
    v3.find((f) => f.path === "/api/config")!.message,
    /recorded as language independent/
  );
  assert.match(v3.find((f) => f.path === "/api/status")!.message, /recorded for each language/);
  // reported once for the path, not for each language
  assert.equal(v3.length, 2);
});

test("V3: the flag in the path item is as good as the flag in the operation", () => {
  const doc = openapi();
  const dir = recorded(doc);
  delete doc.paths["/api/system"].get["x-agama-translated"];
  doc.paths["/api/system"]["x-agama-translated"] = true;
  assert.deepEqual(of(run(doc, dir), "V3"), []);
});

test("V4: the languages must have the same paths and the files must be listed in meta.json", () => {
  const doc = openapi();
  const dir = recorded(doc);
  fs.rmSync(path.join(dir, "dump-de-DE.json"));
  write(path.join(dir, "dump-fr-FR.json"), { "/api/system": system("fr-FR") });

  const report = run(doc, dir);
  const v4 = of(report, "V4").map(
    (f) => `${f.language}: ${f.message}${f.path ? " " + f.path : ""}`
  );
  assert.ok(v4.includes("de-DE: listed in meta.json but there is no dump file"), v4.join("\n"));
  assert.ok(v4.includes("fr-FR: there is a dump file but it is not listed in meta.json"));
  // /api/status is recorded for en-US only... and fr-FR lacks it
  assert.ok(v4.includes("fr-FR: recorded in other languages but missing here /api/status"));
});

test("V4: missing meta.json and dump.json", () => {
  const doc = openapi();
  const dir = recorded(doc);
  fs.rmSync(path.join(dir, "meta.json"));
  fs.rmSync(path.join(dir, "dump.json"));

  const messages = of(run(doc, dir), "V4").map((f) => f.message);
  assert.deepEqual(messages, ["dump.json is missing", "meta.json is missing"]);
});

test("V5: the assumptions of the demo and of the dumper", async () => {
  const assumptions = await loadAssumptions();
  // the demo (4) and the dumper (1) declare their assumptions
  assert.ok(assumptions.length >= 5);

  const doc = openapi();
  assert.deepEqual(errors(run(doc, recorded(doc), assumptions)), []);

  // the language cannot be changed any more
  const broken = openapi();
  broken.components.schemas.Action.oneOf.pop();
  let report = run(broken, recorded(broken), assumptions);
  assert.match(
    report.findings.find((f) => f.check === "V5")!.message,
    /configureL10n is not an action any more/
  );

  // /api/system lost the language
  const noLocale = openapi();
  delete noLocale.components.schemas.L10n.properties.locale;
  report = run(noLocale, recorded(noLocale), assumptions);
  assert.ok(report.findings.some((f) => f.check === "V5" && /l10n has no locale/.test(f.message)));

  // the status has no progresses (the dumper waits for Agama with them)
  const noProgress = openapi();
  delete noProgress.components.schemas.Status.properties.progresses;
  report = run(noProgress, recorded(noProgress), assumptions);
  assert.ok(report.findings.some((f) => f.check === "V5" && /no progresses/.test(f.message)));

  // no login
  const noAuth = openapi();
  delete noAuth.paths["/api/auth"].delete;
  report = run(noAuth, recorded(noAuth), assumptions);
  assert.ok(report.findings.some((f) => f.check === "V5" && /no DELETE/.test(f.message)));
});

test("V5: an assumption which fails is an error without a dataset", () => {
  const doc = openapi();
  const report = run(doc, recorded(doc), [
    { description: "fine", check: () => undefined },
    { description: "something", check: () => "is gone" },
  ]);
  assert.deepEqual(
    report.findings.map((f) => [f.check, f.severity, f.message]),
    [["V5", "error", "something: is gone"]]
  );
});

test("V6: a new GET endpoint which is not recorded", () => {
  const doc = openapi();
  const dir = recorded(doc);
  doc.paths["/api/new_thing"] = { get: json({ type: "object" }) };

  const report = run(doc, dir);
  const v6 = of(report, "V6");
  assert.deepEqual(
    v6.map((f) => [f.path, f.severity]),
    [["/api/new_thing", "error"]]
  );
});

test("V6: /api/auth and the paths with parameters which the dumper knows are not new", () => {
  const doc = openapi();
  // the licenses are recorded only if a product refers to them, none is recorded here
  assert.deepEqual(of(run(doc, recorded(doc)), "V6"), []);

  // a path with a parameter which the dumper cannot record is only information
  doc.paths["/api/things/{id}"] = { get: json({ type: "object" }) };
  const [info] = of(run(doc, recorded(doc)), "V6");
  assert.deepEqual([info.path, info.severity], ["/api/things/{id}", "info"]);
});

test("V7: another document than the one used for recording is a warning", () => {
  const doc = openapi();
  const dir = recorded(doc);
  assert.deepEqual(of(run(doc, dir), "V7"), []);

  // an addition which does not break the data
  doc.components.schemas.Config.properties.extra = { type: "string" };
  const [warning] = of(run(doc, dir), "V7");
  assert.equal(warning.severity, "warning");
  assert.deepEqual(errors(run(doc, dir)), []);

  // no hash in meta.json (the data was not recorded by the dumper): nothing to compare
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf-8"));
  delete meta.openapi;
  write(path.join(dir, "meta.json"), meta);
  assert.deepEqual(of(run(doc, dir), "V7"), []);
});

test("V8: the private endpoints are listed as not verified and are not errors", () => {
  const doc = openapi();
  const report = run(doc, recorded(doc));
  assert.deepEqual(
    of(report, "V8").map((f) => [f.path, f.severity]),
    [["/api/private/storage_model", "info"]]
  );
  assert.deepEqual(of(report, "V1"), []);
});

test("the known mistake of the document is corrected and reported, only if it is there", () => {
  const doc = openapi();
  doc.components.schemas.SystemInfo.properties.storage = ref("StorageProposal");
  const dir = recorded(doc);

  const report = run(doc, dir);
  assert.deepEqual(errors(report), []);
  assert.ok(report.findings.some((f) => f.check === "fix" && /StorageSystemInfo/.test(f.message)));
  // the original document is not changed
  assert.equal(
    doc.components.schemas.SystemInfo.properties.storage.$ref,
    "#/components/schemas/StorageProposal"
  );

  // a document without the mistake: no correction
  const fine = openapi();
  assert.deepEqual(run(fine, recorded(fine)).findings, []);
  assert.equal(DOCUMENT_FIXES[0].apply(fine), false);
});

test("a data which is really wrong is reported even with the correction", () => {
  const doc = openapi();
  doc.components.schemas.SystemInfo.properties.storage = ref("StorageProposal");
  const dir = recorded(doc);
  const file = path.join(dir, "dump-en-US.json");
  const data = JSON.parse(fs.readFileSync(file, "utf-8"));
  data["/api/system"].storage.actions = [];
  write(file, data);

  assert.ok(of(run(doc, dir), "V2").some((f) => /additional properties 'actions'/.test(f.message)));
});

// ---- loading the files

test("the OpenAPI document must be a file with all the references inside", () => {
  const dir = tmp();
  const file = path.join(dir, "openapi-full.json");
  write(file, openapi());
  assert.equal(loadOpenApi(file).info.title, "test");

  assert.throws(
    () => loadOpenApi("https://agama-project.github.io/openapi/nightly/openapi-full.json"),
    /URLs are not supported/
  );
  assert.throws(() => loadOpenApi(dir), /is a directory/);
  assert.throws(() => loadOpenApi(path.join(dir, "missing.json")), /cargo xtask openapi/);

  write(path.join(dir, "bad.json"), "{ not json");
  assert.throws(() => loadOpenApi(path.join(dir, "bad.json")), UsageError);

  write(path.join(dir, "nopaths.json"), { openapi: "3.1.0" });
  assert.throws(() => loadOpenApi(path.join(dir, "nopaths.json")), /not an OpenAPI document/);

  // openapi.json of "cargo xtask openapi" has the schemas in other files
  const external = openapi();
  external.components.schemas.Config = { $ref: "schemas/config.schema.json" };
  write(path.join(dir, "openapi.json"), external);
  assert.throws(() => loadOpenApi(path.join(dir, "openapi.json")), /openapi-full\.json/);
});

test("the datasets are found by their meta.json", () => {
  const root = tmp();
  recorded(openapi(), ["en-US"], path.join(root, "b"));
  recorded(openapi(), ["en-US"], path.join(root, "a"));
  write(path.join(root, "not-a-dataset", "x.json"), {});

  assert.deepEqual(
    findDatasets(root).map((d) => path.basename(d)),
    ["a", "b"]
  );
  assert.deepEqual(findDatasets(path.join(root, "missing")), []);
});

test("a recorded dataset which cannot be read is a usage error", () => {
  assert.throws(() => loadRecordedDataset("/nonexistent"), UsageError);

  const dir = recorded();
  write(path.join(dir, "dump-en-US.json"), "{ broken");
  assert.throws(() => loadRecordedDataset(dir), /Cannot read .*dump-en-US\.json/);
});

// ---- the command

function options(
  openapiFile: string | undefined,
  data: string[],
  extra: Record<string, unknown> = {}
) {
  return {
    openapi: openapiFile,
    web: "/nonexistent/web",
    data,
    strict: false,
    json: false,
    maxErrors: 5,
    ...extra,
  };
}

function files(doc: any = openapi()) {
  const dir = tmp();
  const file = path.join(dir, "openapi-full.json");
  write(file, doc);
  return { file, data: recorded(doc, ["de-DE", "en-US"], path.join(dir, "data")) };
}

test("exit code 0 for data which fits, with a summary", async () => {
  const { file, data } = files();
  const result = await runValidate(options(file, [data]));
  assert.equal(result.exitCode, 0);
  assert.match(result.output, /0 errors, 0 warnings/);
  assert.match(result.output, /i V8 \/api\/private\/storage_model/);
  assert.doesNotMatch(result.output, /NOT compatible/);
});

test("exit code 1 for data which has to be recorded again, the output names the problem", async () => {
  const { file, data } = files();
  const doc = openapi();
  doc.paths["/api/new_thing"] = { get: json({ type: "object" }) };
  write(file, doc);

  const result = await runValidate(options(file, [data]));
  assert.equal(result.exitCode, 1);
  assert.match(result.output, /✗ V6 \/api\/new_thing: new GET endpoint, not recorded/);
  assert.match(
    result.output,
    /NOT compatible with .*openapi-full\.json, record again with agama-dumper: .*\(first problem: V6 \/api\/new_thing\)/
  );
  // the hash changed as well
  assert.match(result.output, /! V7/);
});

test("warnings only fail with --strict", async () => {
  const { file, data } = files();
  const doc = openapi();
  doc.components.schemas.Config.properties.extra = { type: "string" };
  write(file, doc);

  const normal = await runValidate(options(file, [data]));
  assert.equal(normal.exitCode, 0);
  assert.match(normal.output, /1 warning/);

  const strict = await runValidate(options(file, [data], { strict: true }));
  assert.equal(strict.exitCode, 1);
  assert.match(strict.output, /--strict/);
});

test("exit code 2 when the validation cannot be done", async () => {
  const { file, data } = files();
  const bad = path.join(tmp(), "broken.json");
  write(bad, "{ broken");

  for (const args of [
    options("https://example.com/openapi.json", [data]),
    options(path.dirname(file), [data]),
    options(path.join(path.dirname(file), "missing.json"), [data]),
    options(bad, [data]),
    options(file, ["/nonexistent"]),
    // no data: there is no dump/ directory in the web directory of the test
    options(file, [], { web: "/nonexistent/web" }),
  ]) {
    const result = await runValidate(args);
    // "dump" of the repository is found when the tests run in it, so only check the others
    if (args.data.length === 0 && fs.existsSync("dump")) continue;
    assert.equal(result.exitCode, 2, result.output);
    assert.match(result.output, /^ERROR: /);
  }
});

test("the machine readable report", async () => {
  const { file, data } = files();
  const result = await runValidate(options(file, [data], { json: true }));
  const report = JSON.parse(result.output);

  assert.equal(result.exitCode, 0);
  assert.equal(report.compatible, true);
  assert.deepEqual(report.summary, { errors: 0, warnings: 0, info: 1 });
  assert.equal(report.datasets[0].title, "Demo");
  assert.equal(report.datasets[0].findings[0].check, "V8");
  assert.equal(report.openapi.version, "0.1.0");
});

test("an OpenAPI file older than the Agama checkout is a warning", async () => {
  // a git repository with a commit now, the web directory is in it
  const root = tmp();
  const web = path.join(root, "web");
  fs.mkdirSync(web);
  write(path.join(web, "x.txt"), "x");
  const git = (...args: string[]) =>
    spawnSync(
      "git",
      [
        "-c",
        "commit.gpgsign=false",
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-C",
        root,
        ...args,
      ],
      {
        encoding: "utf-8",
      }
    );
  git("init");
  git("add", ".");
  git("commit", "-m", "x");

  const { file, data } = files();
  const old = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  fs.utimesSync(file, old, old);

  const result = await runValidate(options(file, [data], { web }));
  assert.equal(result.exitCode, 0);
  assert.match(result.output, /! stale .* is older than the last commit of the Agama checkout/);
  assert.match(result.output, /cargo xtask openapi/);

  // a file which is newer than the commit
  const now = new Date();
  fs.utimesSync(file, now, now);
  assert.doesNotMatch((await runValidate(options(file, [data], { web }))).output, /stale/);
});

// ---- the real data

const REAL_OPENAPI = path.join(process.cwd(), "agama", "rust", "out", "openapi-full.json");
const real = {
  skip:
    fs.existsSync(REAL_OPENAPI) && fs.existsSync("dump/tumbleweed")
      ? false
      : "no checkout or no recorded data",
};

test(
  "the recorded data of the repository fits the OpenAPI document of the checkout",
  real,
  async () => {
    const result = await runValidate(
      options(REAL_OPENAPI, ["dump/tumbleweed"], { web: "agama/web", json: true })
    );
    const report = JSON.parse(result.output);

    assert.deepEqual(
      [...report.findings, ...report.datasets.flatMap((d: any) => d.findings)].filter(
        (f: Finding) => f.severity === "error"
      ),
      []
    );
    assert.equal(result.exitCode, 0);
    // Agama documents the storage of the system information wrongly, see DOCUMENT_FIXES
    assert.ok(report.findings.some((f: Finding) => f.check === "fix"));
  }
);

test("the data is recognized as invalid for a document with an older schema", real, async () => {
  const doc = JSON.parse(fs.readFileSync(REAL_OPENAPI, "utf-8"));
  // a property of the recorded storage is not in the schema any more
  delete doc.components.schemas.StorageSystemInfo.properties.candidateDrives;
  const file = path.join(tmp(), "openapi-full.json");
  write(file, doc);

  const result = await runValidate(options(file, ["dump/tumbleweed"], { web: "agama/web" }));
  assert.equal(result.exitCode, 1);
  assert.match(
    result.output,
    /V2 \/api\/system \[[a-zA-Z-]+\]: \/storage: must NOT have additional properties 'candidateDrives'/
  );
});
