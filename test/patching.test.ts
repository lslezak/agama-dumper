import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PatchError, checkPatches, patchBuild } from "../src/patching.js";
import type { Patch } from "../src/patching.js";
import { BUILD_PLACEHOLDER, indexHtml } from "../src/patches/index-html.js";
import { PATCHES } from "../src/patches/index.js";

// the index.html as the Agama build produces it: minified
const HTML = `<!doctype html><html lang="en"><head><meta charset="UTF-8"/><title>Agama</title><script>!function(){}()</script></head><body><div id="root"></div></body></html>`;

// a temporary build directory with index.html
function buildDir(html = HTML) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agama-demo-test-"));
  fs.writeFileSync(path.join(dir, "index.html"), html);
  return dir;
}

const patched = (dir: string, patches: Patch[] = [indexHtml]) =>
  patchBuild(dir, patches).get("index.html")!;

test("the patch is the first element in <head>, the rest is not changed", () => {
  const html = patched(buildDir());

  assert.equal(
    html,
    HTML.replace("<head>", `<head><script src="demo/boot.js?v=${BUILD_PLACEHOLDER}"></script>`)
  );
  // it is before all the other scripts
  assert.ok(html.indexOf("boot.js") < html.indexOf("!function"));
});

test("patching does not change the files of the build directory", () => {
  const dir = buildDir();
  patchBuild(dir, [indexHtml]);
  assert.equal(fs.readFileSync(path.join(dir, "index.html"), "utf-8"), HTML);
});

test("the <head> tag with attributes and in upper case is found", () => {
  for (const head of ['<head lang="en" data-x="1">', "<HEAD>"]) {
    const html = patched(buildDir(HTML.replace("<head>", head)));
    assert.ok(html.startsWith(`<!doctype html><html lang="en">${head}<script src="demo/boot.js`));
  }
});

test("a different tag which starts with 'head' is not the <head>", () => {
  assert.throws(() => patched(buildDir("<html><header>x</header></html>")), /no <head> tag/);
});

test("a build which contains the patch already is an error", () => {
  const once = patched(buildDir());
  assert.throws(() => patched(buildDir(once)), /build the Agama web UI again/);
});

test("a missing anchor is an error which names the file and the patch", () => {
  assert.throws(
    () => patched(buildDir("<html><body>no head</body></html>")),
    (error: Error) =>
      error instanceof PatchError &&
      error.message.includes("index.html") &&
      error.message.includes("index-html") &&
      error.message.includes("no <head> tag")
  );
});

test("a file which does not exist is an error", () => {
  assert.throws(
    () => patchBuild(path.join(os.tmpdir(), "missing-build"), [indexHtml]),
    /cannot read/
  );
});

test("all the patches are applied or none of them", () => {
  const dir = buildDir();
  fs.writeFileSync(path.join(dir, "other.html"), "x");
  const failing: Patch = {
    file: "other.html",
    id: "other",
    describe: "fails",
    apply() {
      throw new PatchError("the structure changed");
    },
  };

  assert.throws(() => patchBuild(dir, [indexHtml, failing]), /structure changed/);
});

test("several patches of the same file are applied one after another", () => {
  const dir = buildDir();
  const append: Patch = {
    file: "index.html",
    id: "append",
    describe: "appends a comment",
    apply: (content) => content + "<!-- x -->",
  };

  const html = patched(dir, [indexHtml, append]);
  assert.ok(html.includes("demo/boot.js"));
  assert.ok(html.endsWith("<!-- x -->"));
});

test("check reports whether the patches apply, without changing anything", () => {
  const dir = buildDir();
  assert.deepEqual(
    checkPatches(dir, [indexHtml]).map((r) => r.state),
    ["applies"]
  );
  assert.equal(fs.readFileSync(path.join(dir, "index.html"), "utf-8"), HTML);

  const [result] = checkPatches(buildDir("<html></html>"), [indexHtml]);
  assert.equal(result.state, "fails");
  assert.match(result.message, /no <head> tag/);

  assert.equal(checkPatches(path.join(dir, "missing"), [indexHtml])[0].state, "fails");
});

const AGAMA_INDEX = path.join(process.cwd(), "agama", "web", "dist", "index.html");

// the build may have been made from patched sources (an old version of the demo)
const real = fs.existsSync(AGAMA_INDEX) ? fs.readFileSync(AGAMA_INDEX, "utf-8") : "";

test(
  "the patches apply to the real built Agama index.html",
  { skip: real && !real.includes("demo/boot.js") ? false : "no unpatched Agama build" },
  () => {
    const dir = buildDir(real);
    assert.deepEqual(
      checkPatches(dir, PATCHES).map((r) => r.state),
      ["applies"]
    );
    // the demo script runs before the inline scripts of Agama
    const html = patched(dir, PATCHES);
    assert.ok(html.indexOf("demo/boot.js") < html.indexOf("<script>"));
  }
);
