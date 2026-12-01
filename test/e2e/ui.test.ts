import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import {
  available,
  badge,
  continueButton,
  launch,
  serve,
  visit,
  welcomeDialog,
} from "./helpers.js";
import type { Site } from "./helpers.js";

// Browser tests of the demo UI: the welcome dialog, the badge and the messages about the ignored
// changes (SPECIFICATION.md section 7.4) and the privacy rules (section 11.1).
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

const TOAST = "This is a demo, the change was not saved.";

const dialog = welcomeDialog;
const toast = (page: Page) => page.getByText(TOAST);

// a request which changes something, the Service Worker ignores it
const ignoredChange = (page: Page) =>
  page.evaluate(() =>
    fetch("/api/action", {
      method: "POST",
      body: JSON.stringify({ install: null }),
      headers: { "content-type": "application/json" },
    })
  );

const agamaText = (page: Page) =>
  page.evaluate(() => document.getElementById("root")!.innerText.replace(/\s+/g, " "));

test("the welcome dialog explains the demo and its limits", options, async () => {
  const v = await visit(browser, site.url, { welcome: "keep" });
  const d = dialog(v.page);

  await d.waitFor();
  const text = (await d.innerText()).replace(/\s+/g, " ");
  assert.match(text, /online demo of the Agama web interface/);
  assert.match(text, /read-only/);
  assert.match(text, /not saved/);
  assert.match(text, /No installation is started/);
  // the privacy note, instead of a consent banner
  assert.match(
    text,
    /stores your language and display preferences only in your browser; nothing is sent anywhere/
  );

  const link = d.getByRole("link", { name: "Learn more about Agama" });
  assert.equal(await link.getAttribute("href"), "https://agama-project.github.io");
  assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
  await v.context.close();
});

test("the dialog is shown once in a browser session", options, async () => {
  const v = await visit(browser, site.url, { welcome: "keep" });
  await continueButton(v.page).click();
  await dialog(v.page).waitFor({ state: "hidden" });

  // a reload in the same session
  await v.page.reload();
  await v.page.waitForFunction(
    () => (document.getElementById("root")?.textContent?.length ?? 0) > 50
  );
  await v.page.waitForSelector("#agama-demo-root", { state: "attached" });
  await v.page.waitForTimeout(500);
  assert.equal(await dialog(v.page).count(), 0);

  // a new session (a new browser context) shows it again
  const fresh = await visit(browser, site.url, { welcome: "keep" });
  assert.equal(await dialog(fresh.page).isVisible(), true);

  await v.context.close();
  await fresh.context.close();
});

test("the badge opens the dialog again, Escape closes it", options, async () => {
  const v = await visit(browser, site.url);
  assert.equal(await dialog(v.page).count(), 0);

  await badge(v.page).click();
  await dialog(v.page).waitFor();

  await v.page.keyboard.press("Escape");
  await dialog(v.page).waitFor({ state: "hidden" });
  await v.context.close();
});

test(
  "the dialog and the Agama UI are in the language of the browser, there is no language selector",
  options,
  async () => {
    const v = await visit(browser, site.url, { locale: "de-DE", welcome: "keep" });

    assert.match(await dialog(v.page).innerText(), /Willkommen zur Agama-Online-Demo/);
    assert.equal(await dialog(v.page).getByRole("combobox").count(), 0);
    // the Agama UI behind the dialog is German already
    assert.match(await agamaText(v.page), /Installationseinstellungen/);
    await v.context.close();

    // a language without translated texts: English
    const unknown = await visit(browser, site.url, { locale: "xx-YY", welcome: "keep" });
    assert.match(await dialog(unknown.page).innerText(), /Welcome to the Agama online demo/);
    await unknown.context.close();
  }
);

test("the details of the build are in an expandable section", options, async () => {
  const v = await visit(browser, site.url, { welcome: "keep" });
  const d = dialog(v.page);
  const toggle = d.getByRole("button", { name: "Details" });

  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await d.getByText("Build date").isVisible(), false);

  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  const text = (await d.innerText()).replace(/\s+/g, " ");
  assert.match(text, /Build date \d{4}-\d{2}-\d{2}/);
  assert.match(text, /Agama version v?\S+ \(\d{4}-\d{2}-\d{2}\)/);
  assert.match(text, /Recorded data [0-9a-f]{7,} \(\d{4}-\d{2}-\d{2}/);
  assert.deepEqual(v.problems, []);
  await v.context.close();
});

test("a long title of the dialog wraps, it is not shortened by an ellipsis", options, async () => {
  const v = await visit(browser, site.url, { locale: "es-ES", welcome: "keep" });
  const title = dialog(v.page).locator(".pf-v6-c-modal-box__title-text");

  await title.waitFor();
  assert.match(await title.innerText(), /Bienvenido a la demostración en línea de Agama/);
  const truncated = await title.evaluate((e) => e.scrollWidth > e.clientWidth);
  assert.equal(truncated, false);
  // more than one line (an inline element has a box for every line)
  assert.ok((await title.evaluate((e) => e.getClientRects().length)) > 1);
  await v.context.close();
});

test(
  "the dialog follows the language selected in the Agama UI, also after a reload",
  options,
  async () => {
    const v = await visit(browser, site.url);

    // English at first, the language of the browser
    await badge(v.page).click();
    assert.match(await dialog(v.page).innerText(), /Welcome to the Agama online demo/);
    await v.page.keyboard.press("Escape");
    await dialog(v.page).waitFor({ state: "hidden" });

    await v.page
      .getByRole("button", { name: /language/i })
      .first()
      .click();
    const agamaDialog = v.page.locator("[role=dialog]").filter({ hasText: "Keyboard layout" });
    await agamaDialog.getByRole("combobox", { name: "Language" }).click();
    await v.page.getByRole("option", { name: /Deutsch/ }).click();
    await agamaDialog.getByRole("button", { name: /Accept/ }).click();
    await v.page.waitForFunction(() =>
      document.getElementById("root")!.textContent!.includes("Installationseinstellungen")
    );

    // no reload: the already loaded dialog changes the language
    await badge(v.page).click();
    assert.match(await dialog(v.page).innerText(), /Willkommen zur Agama-Online-Demo/);

    // the language is kept by the worker, the browser language is not used again
    await v.page.reload();
    await v.page.waitForFunction(() =>
      document.getElementById("root")!.textContent!.includes("Installationseinstellungen")
    );
    await badge(v.page).click();
    assert.match(await dialog(v.page).innerText(), /Willkommen zur Agama-Online-Demo/);
    assert.deepEqual(v.problems, []);
    await v.context.close();
  }
);

test("a message is shown for an ignored change, but not too often", options, async () => {
  const v = await visit(browser, site.url);

  await ignoredChange(v.page);
  await toast(v.page).waitFor();
  assert.equal(await v.page.getByRole("button", { name: "Do not show again" }).count(), 1);

  // several requests of a form: one message
  await ignoredChange(v.page);
  await ignoredChange(v.page);
  await v.page.waitForTimeout(500);
  assert.equal(await toast(v.page).count(), 1);

  // it disappears after a few seconds
  await toast(v.page).waitFor({ state: "hidden", timeout: 12000 });
  await v.context.close();
});

test("'Do not show again' switches the messages off for the session", options, async () => {
  const v = await visit(browser, site.url);

  await ignoredChange(v.page);
  await v.page.getByRole("button", { name: "Do not show again" }).click();
  await toast(v.page).waitFor({ state: "hidden" });

  // the page is reloaded (the limit of the frequency starts again), the session remembers it
  await v.page.reload();
  await v.page.waitForSelector("#agama-demo-root", { state: "attached" });
  await ignoredChange(v.page);
  await v.page.waitForTimeout(1500);
  assert.equal(await toast(v.page).count(), 0);

  // a new session shows the messages again
  const fresh = await visit(browser, site.url);
  await ignoredChange(fresh.page);
  await toast(fresh.page).waitFor();

  await v.context.close();
  await fresh.context.close();
});

// the records in the state store of the Service Worker
const savedRecords = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open("agama-demo");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("state")) return resolve([]);
          const all = db.transaction("state").objectStore("state").getAll();
          all.onsuccess = () => resolve(all.result);
        };
      })
  );

test(
  "privacy: nothing is stored before the user selects something, nothing leaves the site",
  options,
  async () => {
    const context = await browser.newContext({ locale: "de-DE" });
    const page = await context.newPage();
    const origins = new Set<string>();
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (/^https?:$/.test(url.protocol)) origins.add(url.origin);
    });

    await page.goto(site.url);
    await dialog(page).waitFor({ timeout: 20000 });
    await page.waitForTimeout(1000);

    // no cookies, no saved language (the default comes from the browser), only known keys in the storage
    assert.deepEqual(await context.cookies(), []);
    assert.deepEqual(await savedRecords(page), []);
    assert.deepEqual(await page.evaluate(() => Object.keys(sessionStorage).sort()), [
      "agama-demo-welcome-shown",
    ]);
    const local = await page.evaluate(() => Object.keys(localStorage));
    assert.ok(
      local.every((key) => /^agm-/.test(key)),
      local.join(",")
    );

    // everything is requested from the site, there are no other origins and no API requests
    assert.deepEqual([...origins], [new URL(site.url).origin]);
    assert.deepEqual(site.apiRequests, []);

    // the choice of the user is saved after the user selected a language in the Agama UI
    await continueButton(page).click();
    await page
      .getByRole("button", { name: /Sprache|language/i })
      .first()
      .click();
    const agamaDialog = page.locator("[role=dialog]").filter({ hasText: /Keyboard|Tastatur/ });
    await agamaDialog.getByRole("combobox").first().click();
    await page.getByRole("option", { name: /Italiano/ }).click();
    await agamaDialog.getByRole("button", { name: /Accept|Annehmen/ }).click();
    await page.waitForFunction(() => document.documentElement.lang === "it");
    assert.deepEqual(await savedRecords(page), [
      { dataset: "tumbleweed", locale: "it_IT.UTF-8", chosen: true },
    ]);
    assert.deepEqual(await context.cookies(), []);

    await context.close();
  }
);
