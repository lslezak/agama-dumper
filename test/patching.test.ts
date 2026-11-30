import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PatchError,
  applyPatches,
  checkPatches,
  isPatched,
  removeBlock,
  revertPatches,
  wrap,
} from "../src/patching.js";
import type { Patch } from "../src/patching.js";
import { BUILD_PLACEHOLDER, indexHtml } from "../src/patches/index-html.js";
import { PATCHES } from "../src/patches/index.js";

const HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Agama</title>
    <script>
      (function () {})();
    </script>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>
`;

// a temporary "web" directory with src/index.html
function webDir(html = HTML) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agama-demo-test-"));
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(path.join(dir, "src", "index.html"), html);
  return dir;
}

const read = (dir: string) => fs.readFileSync(path.join(dir, "src", "index.html"), "utf-8");

test("the patch is the first element in <head> and is wrapped in markers", () => {
  const dir = webDir();
  applyPatches(dir, [indexHtml]);
  const patched = read(dir);

  assert.ok(isPatched(patched, "index-html"));
  assert.match(
    patched,
    /<head>\n<!-- agama-demo:begin index-html -->\n<script src="demo\/boot.js\?v=__AGAMA_DEMO_BUILD__"><\/script>\n<!-- agama-demo:end index-html -->\n    <meta/
  );
  // it is before all the other scripts and the rest is not changed
  assert.ok(patched.indexOf("boot.js") < patched.indexOf("(function"));
  assert.ok(patched.includes(BUILD_PLACEHOLDER));
});

test("patching again changes nothing", () => {
  const dir = webDir();
  applyPatches(dir, [indexHtml]);
  const once = read(dir);

  const results = applyPatches(dir, [indexHtml]);
  assert.equal(read(dir), once);
  assert.equal(results[0].state, "patched");
  assert.match(results[0].message, /already patched/);
});

test("force removes the old patch and applies it again once", () => {
  const dir = webDir();
  applyPatches(dir, [indexHtml]);
  const once = read(dir);

  applyPatches(dir, [indexHtml], { force: true });
  assert.equal(read(dir), once);
  assert.equal(read(dir).split("agama-demo:begin").length - 1, 1);
});

test("unpatch restores the original file exactly", () => {
  const dir = webDir();
  applyPatches(dir, [indexHtml]);
  assert.notEqual(read(dir), HTML);

  revertPatches(dir, [indexHtml]);
  assert.equal(read(dir), HTML);

  // nothing to remove: not an error and not changed
  const results = revertPatches(dir, [indexHtml]);
  assert.equal(read(dir), HTML);
  assert.match(results[0].message, /nothing to remove/);
});

test("the <head> tag with attributes and in upper case is found", () => {
  for (const head of ['<head lang="en" data-x="1">', "<HEAD>"]) {
    const html = HTML.replace("<head>", head);
    const dir = webDir(html);
    applyPatches(dir, [indexHtml]);
    assert.ok(read(dir).includes(`${head}\n<!-- agama-demo:begin`), head);
    revertPatches(dir, [indexHtml]);
    assert.equal(read(dir), html);
  }
});

test("a different tag which starts with 'head' is not the <head>", () => {
  const dir = webDir("<html><header>x</header></html>");
  assert.throws(() => applyPatches(dir, [indexHtml]), /no <head> tag/);
});

test("a missing anchor is an error which names the file and the patch, nothing is written", () => {
  const html = "<html><body>no head</body></html>";
  const dir = webDir(html);
  assert.throws(
    () => applyPatches(dir, [indexHtml]),
    (error: Error) =>
      error instanceof PatchError &&
      error.message.includes("src/index.html") &&
      error.message.includes("index-html") &&
      error.message.includes("no <head> tag")
  );
  assert.equal(read(dir), html);
});

test("all the patches are applied or none of them", () => {
  const dir = webDir();
  const failing: Patch = {
    file: "src/other.html",
    id: "other",
    describe: "fails",
    apply() {
      throw new PatchError("the structure changed");
    },
  };
  fs.writeFileSync(path.join(dir, "src", "other.html"), "x");

  assert.throws(() => applyPatches(dir, [indexHtml, failing]), /structure changed/);
  // the first patch was valid but it was not written
  assert.equal(read(dir), HTML);
});

test("check reports the state without changing anything", () => {
  const dir = webDir();
  assert.deepEqual(
    checkPatches(dir, [indexHtml]).map((r) => r.state),
    ["unpatched"]
  );

  applyPatches(dir, [indexHtml]);
  const patched = read(dir);
  assert.deepEqual(
    checkPatches(dir, [indexHtml]).map((r) => r.state),
    ["patched"]
  );
  assert.equal(read(dir), patched);

  const broken = webDir("<html></html>");
  const [result] = checkPatches(broken, [indexHtml]);
  assert.equal(result.state, "fails");
  assert.match(result.message, /no <head> tag/);

  // a file which does not exist is reported as well
  assert.equal(checkPatches(path.join(dir, "missing"), [indexHtml])[0].state, "fails");
});

test("a missing end marker is detected", () => {
  const dir = webDir(HTML.replace("<head>", `<head>\n<!-- agama-demo:begin index-html -->`));
  assert.throws(() => revertPatches(dir, [indexHtml]), /end marker/);
});

test("the markers can be wrapped around any text", () => {
  assert.equal(wrap("x", "text"), "<!-- agama-demo:begin x -->\ntext\n<!-- agama-demo:end x -->");
});

const AGAMA_INDEX = path.join(process.cwd(), "agama", "web", "src", "index.html");

test(
  "the patches apply to the real Agama index.html",
  { skip: !fs.existsSync(AGAMA_INDEX) },
  () => {
    // the checkout may be patched already, the test starts from the unpatched file
    const dir = webDir(removeBlock(fs.readFileSync(AGAMA_INDEX, "utf-8"), "index-html"));
    const original = read(dir);

    assert.deepEqual(
      checkPatches(dir, PATCHES).map((r) => r.state),
      ["unpatched"]
    );
    applyPatches(dir, PATCHES);
    assert.deepEqual(
      checkPatches(dir, PATCHES).map((r) => r.state),
      ["patched"]
    );

    // the demo script runs before the inline scripts of Agama
    const patched = read(dir);
    assert.ok(patched.indexOf("demo/boot.js") < patched.indexOf("<script>"));
    revertPatches(dir, PATCHES);
    assert.equal(read(dir), original);
  }
);
