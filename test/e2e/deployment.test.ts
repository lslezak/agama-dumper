import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Browser } from "playwright-core";
import { SITE, available, launch, rendered, serve, visit } from "./helpers.js";
import type { Site } from "./helpers.js";

// A new deployment of the demo replaces the old one in the browsers which have visited it: the
// Service Worker and the recorded data are refreshed (SPECIFICATION.md section 6.1).
const options = { skip: available ? false : "the site is not built or there is no Chromium" };

let browser: Browser;
before(async () => {
  if (available) browser = await launch();
});
after(async () => {
  await browser?.close();
});

// the build id of the site, written by "agama-demo assemble"
const buildId = (dir: string) =>
  /demo\/boot\.js\?v=([0-9a-f]+)/.exec(fs.readFileSync(path.join(dir, "index.html"), "utf-8"))![1];

test(
  "a new version of the site replaces the Service Worker and the data without a reload loop",
  options,
  async () => {
    // a copy of the site which is "deployed" again with changes
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agama-deploy-test-"));
    fs.cpSync(SITE, dir, { recursive: true });
    const original = buildId(dir);

    // serve the copy: the helper serves ./site, so the copy is served by a small server of its own
    const { createServer } = await import("node:http");
    const apiRequests: string[] = [];
    const server = createServer((req, res) => {
      const url = new URL(req.url!, "http://localhost");
      if (url.pathname.startsWith("/api/")) {
        apiRequests.push(req.url!);
        return void res.writeHead(404).end();
      }
      const file = path.join(
        dir,
        url.pathname.endsWith("/") ? url.pathname + "index.html" : url.pathname
      );
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory())
        return void res.writeHead(404).end();
      const type =
        {
          ".html": "text/html",
          ".js": "text/javascript",
          ".css": "text/css",
          ".json": "application/json",
        }[path.extname(file)] ?? "application/octet-stream";
      res
        .writeHead(200, { "content-type": type, "cache-control": "max-age=3600" })
        .end(fs.readFileSync(file));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://localhost:${(server.address() as { port: number }).port}/`;

    try {
      const v = await visit(browser, url);
      assert.match(await v.text(), /Installation settings/);
      const first = await v.page.evaluate(
        async () => (await navigator.serviceWorker.getRegistration())!.active!.scriptURL
      );
      assert.match(first, new RegExp(`sw\\.js\\?v=${original}$`));

      // the new deployment: other build id, a changed worker and changed data (the product name)
      const next = "feedfacecafe";
      const index = path.join(dir, "index.html");
      fs.writeFileSync(index, fs.readFileSync(index, "utf-8").replaceAll(original, next));
      fs.appendFileSync(path.join(dir, "sw.js"), "\n// new version\n");
      const data = path.join(dir, "demo", "data", "tumbleweed", "dump-en-US.json");
      fs.writeFileSync(
        data,
        fs
          .readFileSync(data, "utf-8")
          .replaceAll("openSUSE Tumbleweed", "openSUSE Tumbleweed (new data)")
      );

      let navigations = 0;
      v.page.on("framenavigated", (frame) => frame === v.page.mainFrame() && navigations++);
      await v.page.reload();
      await rendered(v.page);
      // The page starts under the old worker, which would answer with the old data. It is reloaded
      // once the new worker takes over, so the new data is used although the files are cacheable
      // for an hour.
      await v.page.waitForFunction(
        async () =>
          (await navigator.serviceWorker.getRegistration())!.active!.scriptURL.endsWith(
            "sw.js?v=feedfacecafe"
          ),
        null,
        { timeout: 15000 }
      );
      await v.page.waitForFunction(
        () => document.getElementById("root")!.innerText.includes("(new data)"),
        null,
        { timeout: 15000 }
      );

      // the page was loaded twice (the reload of the test and the one reload for the new worker),
      // there is no reload loop
      await v.page.waitForTimeout(1000);
      assert.equal(navigations, 2);

      // the next load is controlled by the new worker from the start, it is not reloaded again
      await v.page.reload();
      await rendered(v.page);
      await v.page.waitForTimeout(1000);
      assert.equal(navigations, 3);
      assert.match(await v.text(), /\(new data\)/);
      assert.deepEqual(apiRequests, []);
      assert.deepEqual(v.problems, []);
      await v.context.close();
    } finally {
      server.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);
