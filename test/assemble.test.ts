import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assemble, buildDemo, readAbout, readDataset, typecheckUi } from "../src/assemble.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "agama-assemble-test-"));
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

// the index.html as the Agama build produces it: minified, the comments are gone
const INDEX = `<!doctype html><html lang="en"><head><title>Agama</title></head><body><div id="root"></div><script type="module" src="./index.js"></script></body></html>`;

// The demo UI uses React and PatternFly of the Agama web UI. The tests need the checkout with the
// installed packages, without it the tests which build the UI are skipped.
const AGAMA_WEB = path.join(process.cwd(), "agama", "web");
const HAS_AGAMA = fs.existsSync(path.join(AGAMA_WEB, "node_modules", "react"));
const needsAgama = { skip: HAS_AGAMA ? false : "the Agama web UI dependencies are not installed" };

// a fake web directory with the build output and the packages of the real Agama web UI
function web(index = INDEX) {
  const dir = tmp();
  if (HAS_AGAMA)
    fs.symlinkSync(path.join(AGAMA_WEB, "node_modules"), path.join(dir, "node_modules"));
  write(path.join(dir, "dist", "index.html"), index);
  write(path.join(dir, "dist", "index.html.gz"), "stale compressed index");
  write(path.join(dir, "dist", "index.js"), "console.log(1)");
  write(path.join(dir, "dist", "index.js.gz"), "compressed script");
  write(path.join(dir, "dist", "languages.json"), '{"en-US": "English"}');
  return dir;
}

// a dataset directory, the files are pretty printed as the dumper writes them
function dataset(
  id = "tumbleweed",
  languages = ["de-DE", "en-US"],
  extra: Record<string, unknown> = {}
) {
  const dir = tmp();
  const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
  write(path.join(dir, "meta.json"), json({ id, languages, title: "T", ...extra }));
  write(path.join(dir, "dump.json"), json({ "/api/config": { product: { id: "Tumbleweed" } } }));
  for (const language of languages)
    write(path.join(dir, `dump-${language}.json`), json({ "/api/system": { language } }));
  return dir;
}

const read = (...parts: string[]) => fs.readFileSync(path.join(...parts), "utf-8");

test("the site is assembled from the build, the demo code and the data", needsAgama, async () => {
  const out = path.join(tmp(), "site");
  const result = await assemble({ web: web(), data: [dataset()], out });

  // the layout: the worker in the root (its scope), the rest in demo/
  assert.ok(fs.existsSync(path.join(out, "sw.js")));
  assert.ok(fs.existsSync(path.join(out, "demo", "boot.js")));
  assert.ok(fs.existsSync(path.join(out, "demo", "ui.js")));
  assert.ok(fs.existsSync(path.join(out, "demo", "ui.css")));
  assert.ok(fs.existsSync(path.join(out, "index.js")));
  assert.ok(fs.existsSync(path.join(out, "languages.json")));

  // the data and the index of the datasets
  for (const name of ["meta.json", "dump.json", "dump-de-DE.json", "dump-en-US.json"]) {
    assert.ok(fs.existsSync(path.join(out, "demo", "data", "tumbleweed", name)), name);
  }
  const index = JSON.parse(read(out, "demo", "data", "index.json"));
  assert.deepEqual(
    index.map((d: any) => d.id),
    ["tumbleweed"]
  );
  assert.deepEqual(index[0].languages, ["de-DE", "en-US"]);

  // the details for the welcome dialog: the build date, nothing else is known for temporary directories
  const about = JSON.parse(read(out, "demo", "about.json"));
  assert.match(about.build.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(about.agama, {});
  assert.deepEqual(about.datasets, [{ id: "tumbleweed", title: "T" }]);
  assert.equal(typeof about.demo, "object");

  // the build id replaces the placeholder
  const html = read(out, "index.html");
  assert.ok(!html.includes("__AGAMA_DEMO_BUILD__"));
  assert.ok(html.includes(`demo/boot.js?v=${result.buildId}`));
  assert.match(result.buildId, /^[0-9a-f]{12}$/);
});

test("the data files are compact JSON", needsAgama, async () => {
  const out = path.join(tmp(), "site");
  await assemble({ web: web(), data: [dataset()], out });
  const file = read(out, "demo", "data", "tumbleweed", "dump-de-DE.json");
  assert.equal(file, '{"/api/system":{"language":"de-DE"}}');
});

test(
  "the stale pre-compressed index.html is removed, the other files are kept",
  needsAgama,
  async () => {
    const out = path.join(tmp(), "site");
    await assemble({ web: web(), data: [dataset()], out });
    assert.ok(!fs.existsSync(path.join(out, "index.html.gz")));
    assert.ok(fs.existsSync(path.join(out, "index.js.gz")));
  }
);

test(
  "the bundles are classic scripts, the page and worker scripts are small",
  needsAgama,
  async () => {
    const files = await buildDemo(AGAMA_WEB);
    const names = files.map((f) => f.file).sort();
    assert.deepEqual(names, ["demo/boot.js", "demo/ui.css", "demo/ui.js", "sw.js"]);

    for (const { file, content } of files.filter((f) => f.file.endsWith(".js"))) {
      const text = content.toString();
      assert.ok(!/^\s*(import|export)\s/m.test(text), `${file} is a module`);
      assert.ok(!/require\(/.test(text), `${file} uses require`);
    }
    const text = (file: string) => files.find((f) => f.file === file)!.content.toString();
    // the worker has the fetch handler, the page script replaces the WebSocket
    assert.match(text("sw.js"), /fetch/);
    assert.match(text("demo/boot.js"), /WebSocket/);

    // the scripts which run on every page view have no framework in them
    for (const file of ["demo/boot.js", "sw.js"]) assert.ok(text(file).length < 30_000, `${file}`);
    // the UI uses React, but only the PatternFly components it needs (not the 1.3 MB of all of them)
    assert.match(text("demo/ui.js"), /agama-demo-root/);
    assert.ok(text("demo/ui.css").length < 400_000, `ui.css ${text("demo/ui.css").length} bytes`);
  }
);

test("the demo UI gets React and PatternFly from the Agama checkout", needsAgama, async () => {
  // the UI would not build without the packages of the Agama web UI
  await assert.rejects(buildDemo(tmp()), /React and PatternFly were not found/);
  await assert.rejects(buildDemo(tmp()), /npm ci/);
});

test("the demo UI fits the PatternFly of the checkout", needsAgama, () => {
  assert.deepEqual(typecheckUi(AGAMA_WEB), []);
});

test(
  "the build id depends on the data and is the same for the same input",
  needsAgama,
  async () => {
    const w = web();
    const data = dataset();
    const one = await assemble({ web: w, data: [data], out: path.join(tmp(), "a") });
    const two = await assemble({ web: w, data: [data], out: path.join(tmp(), "b") });
    assert.equal(one.buildId, two.buildId);

    write(
      path.join(data, "dump-de-DE.json"),
      JSON.stringify({ "/api/system": { language: "changed" } })
    );
    const three = await assemble({ web: w, data: [data], out: path.join(tmp(), "c") });
    assert.notEqual(three.buildId, one.buildId);
  }
);

test("several datasets: the first one is the default", needsAgama, async () => {
  const out = path.join(tmp(), "site");
  await assemble({ web: web(), data: [dataset("sles", ["en-US"]), dataset("tumbleweed")], out });
  const index = JSON.parse(read(out, "demo", "data", "index.json"));
  assert.deepEqual(
    index.map((d: any) => d.id),
    ["sles", "tumbleweed"]
  );
  assert.ok(fs.existsSync(path.join(out, "demo", "data", "sles", "dump-en-US.json")));
});

test("a build which cannot be patched is an error and nothing is written", async () => {
  const out = path.join(tmp(), "site");
  await assert.rejects(
    assemble({ web: web("<html><body></body></html>"), data: [dataset()], out }),
    /no <head> tag/
  );
  assert.ok(!fs.existsSync(out));
});

test("a build from patched sources is an error which tells what to do", async () => {
  const out = path.join(tmp(), "site");
  const old = INDEX.replace("<head>", '<head><script src="demo/boot.js?v=x"></script>');
  await assert.rejects(
    assemble({ web: web(old), data: [dataset()], out }),
    /build the Agama web UI again/
  );
  assert.ok(!fs.existsSync(out));
});

test("a missing build of the Agama web UI is an error", async () => {
  await assert.rejects(
    assemble({ web: tmp(), data: [dataset()], out: path.join(tmp(), "site") }),
    /build the Agama web UI first/
  );
});

test("a directory which was not created by agama-demo is not replaced", async () => {
  const out = tmp();
  write(path.join(out, "precious.txt"), "do not delete");
  await assert.rejects(assemble({ web: web(), data: [dataset()], out }), /refusing to replace/);
  assert.equal(read(out, "precious.txt"), "do not delete");
});

test("the output of a previous run and an empty directory are replaced", needsAgama, async () => {
  const w = web();
  const data = dataset();
  const out = path.join(tmp(), "site");

  await assemble({ web: w, data: [data], out });
  write(path.join(out, "leftover.txt"), "from the previous run");
  await assemble({ web: w, data: [data], out });
  assert.ok(!fs.existsSync(path.join(out, "leftover.txt")));

  // an empty directory is fine
  await assemble({ web: w, data: [data], out: tmp() });
});

test("invalid datasets are errors", async () => {
  const w = web();
  const out = () => path.join(tmp(), "site");

  // the same id twice
  await assert.rejects(
    assemble({ web: w, data: [dataset("x"), dataset("x")], out: out() }),
    /Duplicate dataset ids/
  );

  // a language file is missing
  const missing = dataset();
  fs.rmSync(path.join(missing, "dump-de-DE.json"));
  await assert.rejects(assemble({ web: w, data: [missing], out: out() }), /dump-de-DE.json/);

  // the id is used in URLs and paths
  assert.throws(() => readDataset(dataset("../escape")), /invalid dataset id/);
  assert.throws(() => readDataset(dataset("x", [])), /no languages/);
  assert.throws(() => readDataset(tmp()), /Cannot read/);
});

test("the real dataset can be read", { skip: !fs.existsSync("dump/tumbleweed") }, () => {
  const real = readDataset("dump/tumbleweed");
  assert.equal(real.id, "tumbleweed");
  assert.equal(real.files.size, real.meta.languages.length + 2);
});

test("the details come from git: the date and the short hash of the data", () => {
  // the recorded data of this repository is committed
  const dir = path.join(process.cwd(), "dump", "tumbleweed");
  const about = readAbout(AGAMA_WEB, [dir], [readDataset(dir)]);

  assert.match(about.datasets[0].date ?? "", /^\d{4}-\d{2}-\d{2}$/);
  assert.match(about.datasets[0].commit ?? "", /^[0-9a-f]{7,}$/);
  // the demo itself is this repository
  assert.match(about.demo.date ?? "", /^\d{4}-\d{2}-\d{2}$/);
  assert.match(about.demo.commit ?? "", /^[0-9a-f]{7,}$/);
  // git of the surrounding repository must not be used for the Agama checkout (it is not in git here)
  if (!fs.existsSync(path.join(AGAMA_WEB, "..", ".git"))) assert.deepEqual(about.agama, {});
});
