import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Browser } from "playwright-core";
import { available, launch, rendered, serve, visit } from "./helpers.js";
import type { Site } from "./helpers.js";

// Browser tests of the assembled site: build it first (see the README):
//   agama-demo patch; (cd agama/web && npm run build); agama-demo assemble; npm run test:e2e
const options = { skip: available ? false : "the site is not built or there is no Chromium" };

let browser: Browser;
let site: Site;

before(async () => {
  if (!available) return;
  browser = await launch();
  site = await serve();
});

after(async () => {
  await browser?.close();
  await site?.close();
});

test("first visit: the Agama UI is rendered from the recorded data", options, async () => {
  const v = await visit(browser, site.url);
  const text = await v.text();

  assert.match(text, /openSUSE Tumbleweed/);
  assert.match(text, /Installation settings/);
  assert.match(text, /Use device sda/);
  // the machine specific values are normalized
  assert.match(text, /Demo Computer/);
  assert.deepEqual(v.problems, []);
  assert.equal(await v.page.evaluate(() => !!navigator.serviceWorker.controller), true);
  // everything was answered by the Service Worker
  assert.deepEqual(site.apiRequests, []);
  await v.context.close();
});

test("the very first rendering is in the language of the browser", options, async () => {
  const v = await visit(browser, site.url, { locale: "de-DE" });
  assert.match(await v.text(), /Installationseinstellungen/);
  assert.equal(await v.page.evaluate(() => document.documentElement.lang), "de");
  await v.context.close();

  const unknown = await visit(browser, site.url, { locale: "xx-YY" });
  assert.match(await unknown.text(), /Installation settings/);
  await unknown.context.close();
});

test("changing the language in the Agama UI needs no reload and is kept", options, async () => {
  const v = await visit(browser, site.url);
  let navigations = 0;
  v.page.on("framenavigated", (frame) => frame === v.page.mainFrame() && navigations++);

  await v.page
    .getByRole("button", { name: /language/i })
    .first()
    .click();
  const dialog = v.page.locator("[role=dialog]");
  await dialog.getByRole("combobox", { name: "Language" }).click();
  await v.page.getByRole("option", { name: /Deutsch/ }).click();
  await dialog.getByRole("button", { name: /Accept/ }).click();

  // all the translated data is refreshed by the events of the fake WebSocket
  await v.page.waitForFunction(() =>
    document.getElementById("root")!.innerText.includes("Installationseinstellungen")
  );
  const text = await v.text();
  assert.match(text, /Potenzieller Datenverlust/);
  assert.match(text, /Deutsch \(Deutschland\)/);
  assert.equal(navigations, 0);

  await v.page.reload();
  await v.page.waitForFunction(() =>
    document.getElementById("root")!.innerText.includes("Installationseinstellungen")
  );
  assert.deepEqual(v.problems, []);
  assert.deepEqual(site.apiRequests, []);
  await v.context.close();
});

test("changes are ignored", options, async () => {
  const v = await visit(browser, site.url);
  const request = (method: string, url: string, body?: unknown) =>
    v.page.evaluate(
      async ([method, url, body]) => {
        const response = await fetch(url as string, {
          method: method as string,
          body: body ? JSON.stringify(body) : undefined,
          headers: { "content-type": "application/json" },
        });
        return { status: response.status, ignored: response.headers.get("x-agama-demo") };
      },
      [method, url, body]
    );

  const config = () => v.page.evaluate(() => fetch("/api/config").then((r) => r.text()));
  const before = await config();

  assert.deepEqual(await request("POST", "/api/action", { install: null }), {
    status: 200,
    ignored: "ignored",
  });
  assert.deepEqual(await request("PUT", "/api/config", { product: { id: "MicroOS" } }), {
    status: 200,
    ignored: "ignored",
  });
  assert.equal(await config(), before);
  assert.deepEqual(site.apiRequests, []);
  await v.context.close();
});

test("the terminal shows a message", options, async () => {
  const v = await visit(browser, site.url);
  await v.page.getByRole("button", { name: "More options" }).click();
  await v.page.getByText(/Open terminal/).click();

  await v.page.waitForSelector(".xterm");
  // xterm.js draws the text in its own elements
  await v.page.waitForFunction(() =>
    document.querySelector(".xterm-rows")?.textContent?.includes("not available in the online demo")
  );
  await v.context.close();
});

test("all the pages of the Agama UI work", options, async () => {
  const v = await visit(browser, site.url);

  const routes = [
    ["/l10n", /Language and region/],
    ["/network", /connections/i],
    ["/storage", /Installation devices/],
    ["/storage/drives/0/partitions/add", /Configure partition/],
    ["/software", /Desktops/],
    ["/software/patterns/select", /Patterns selection/],
    ["/users", /root/i],
    ["/system", /Hostname/],
  ] as const;

  for (const [route, expected] of routes) {
    await v.page.evaluate((hash) => (location.hash = hash), route);
    await v.page.waitForFunction(
      (pattern) => new RegExp(pattern, "i").test(document.getElementById("root")!.innerText),
      expected.source,
      { timeout: 10000 }
    );
  }

  assert.deepEqual(v.problems, []);
  assert.deepEqual(site.apiRequests, []);
  await v.context.close();
});

test("the site works in a sub-path of the host", options, async () => {
  const sub = await serve("/some/demo");
  try {
    const v = await visit(browser, sub.url, { locale: "fr-FR" });
    assert.match(await v.text(), /Installation/);
    assert.equal(await v.page.evaluate(() => document.documentElement.lang), "fr");
    // the worker is in the directory of the site, the API paths are at the root of the host
    assert.equal(
      await v.page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.scope),
      sub.url
    );
    assert.deepEqual(sub.apiRequests, []);
    await v.context.close();
  } finally {
    await sub.close();
  }
});

test("a hard reload, which bypasses the Service Worker, recovers", options, async () => {
  const v = await visit(browser, site.url);
  const cdp = await v.context.newCDPSession(v.page);
  await cdp.send("Network.enable");
  await cdp.send("Network.setBypassServiceWorker", { bypass: true });

  await v.page.reload({ waitUntil: "commit" });
  await cdp.send("Network.setBypassServiceWorker", { bypass: false });
  await v.page.waitForFunction(
    () =>
      !document.getElementById("agama-demo-cover") &&
      (document.getElementById("root")?.textContent?.length ?? 0) > 50 &&
      !!navigator.serviceWorker.controller
  );

  assert.match(await v.text(), /Installation settings/);
  await v.context.close();
});

test("a deep link works on the first visit", options, async () => {
  const v = await visit(browser, site.url, { hash: "/storage" });
  // the page was reloaded once to get under the control of the worker, the hash is kept
  assert.match(await v.page.evaluate(() => location.hash), /^#\/storage/);
  await v.page.waitForFunction(() =>
    document.getElementById("root")!.innerText.includes("Installation devices")
  );
  assert.deepEqual(v.problems, []);
  await v.context.close();
});

test(
  "a regional language of the browser selects the closest available language",
  options,
  async () => {
    for (const [locale, lang] of [
      ["pt-PT", "pt"],
      ["en-GB", "en"],
      ["zh-HK", "zh"],
    ]) {
      const v = await visit(browser, site.url, { locale });
      assert.equal(await v.page.evaluate(() => document.documentElement.lang), lang, locale);
      await v.context.close();
    }
  }
);

test("clearing the site data of the browser recovers", options, async () => {
  const v = await visit(browser, site.url, { locale: "de-DE" });
  const cdp = await v.context.newCDPSession(v.page);

  // the worker, the saved language and the flags are gone, like after "clear site data"
  await cdp.send("Storage.clearDataForOrigin", {
    origin: new URL(site.url).origin,
    storageTypes: "all",
  });
  await v.page.evaluate(async () => {
    for (const registration of await navigator.serviceWorker.getRegistrations())
      await registration.unregister();
    sessionStorage.clear();
  });
  await v.page.reload();
  await rendered(v.page);

  // the first visit again: the welcome dialog and the language of the browser
  await v.page
    .getByRole("dialog", { name: "Welcome to the Agama demo" })
    .waitFor({ timeout: 15000 });
  assert.match(await v.text(), /Installationseinstellungen/);
  assert.equal(await v.page.evaluate(() => !!navigator.serviceWorker.controller), true);
  await v.context.close();
});
