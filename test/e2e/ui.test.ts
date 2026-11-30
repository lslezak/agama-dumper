import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import type { Browser, Page } from "playwright-core";
import { available, launch, serve, visit } from "./helpers.js";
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

const TITLE = "Welcome to the Agama demo";
const TOAST = "This is a demo, the change was not saved.";

const dialog = (page: Page) => page.getByRole("dialog", { name: TITLE });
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
  assert.match(text, /terminal is not available/);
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
  await dialog(v.page).getByRole("button", { name: "Continue" }).click();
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

  await v.page.getByRole("button", { name: /Demo – read-only/ }).click();
  await dialog(v.page).waitFor();

  await v.page.keyboard.press("Escape");
  await dialog(v.page).waitFor({ state: "hidden" });
  await v.context.close();
});

test(
  "the language selector shows the language of the browser, the dialog itself is in English",
  options,
  async () => {
    const v = await visit(browser, site.url, { locale: "de-DE", welcome: "keep" });
    const select = dialog(v.page).getByRole("combobox", { name: "Language of the installer" });

    await select.waitFor();
    // the Agama UI behind the dialog is German already, the selector shows it
    assert.equal(await select.inputValue(), "de-DE");
    assert.match(await dialog(v.page).innerText(), /Welcome to the Agama demo/);
    assert.match(await agamaText(v.page), /Installationseinstellungen/);

    // the languages of the dataset with their own names
    const labels = await select.locator("option").allInnerTexts();
    assert.ok(
      labels.includes("Deutsch") && labels.includes("English") && labels.includes("日本語"),
      labels.join(",")
    );
    await v.context.close();
  }
);

test(
  "selecting a language in the dialog changes the Agama UI without a reload",
  options,
  async () => {
    const v = await visit(browser, site.url, { welcome: "keep" });
    let navigations = 0;
    v.page.on("framenavigated", (frame) => frame === v.page.mainFrame() && navigations++);

    const select = dialog(v.page).getByRole("combobox", { name: "Language of the installer" });
    await select.waitFor();
    await select.selectOption("fr-FR");

    await v.page.waitForFunction(() =>
      document.getElementById("root")!.textContent!.includes("Passer au contenu")
    );
    assert.equal(navigations, 0);
    // no message about an ignored change for a language change
    assert.equal(await toast(v.page).count(), 0);

    // the choice is kept: reload, and the selector of the Agama UI and of the dialog agree
    await v.page.reload();
    await v.page.waitForFunction(() =>
      document.getElementById("root")!.textContent!.includes("Passer au contenu")
    );
    await v.page.getByRole("button", { name: /Demo – read-only/ }).click();
    assert.equal(await dialog(v.page).getByRole("combobox").inputValue(), "fr-FR");
    assert.deepEqual(v.problems, []);
    await v.context.close();
  }
);

test("a language selected in the Agama UI is shown in the dialog", options, async () => {
  const v = await visit(browser, site.url);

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

  await v.page.getByRole("button", { name: /Demo – read-only/ }).click();
  assert.equal(await dialog(v.page).getByRole("combobox").inputValue(), "de-DE");
  await v.context.close();
});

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

    // the choice of the user is saved after the user selected a language
    await dialog(page).getByRole("combobox").selectOption("it-IT");
    await page.waitForFunction(() => document.documentElement.lang === "it");
    assert.deepEqual(await savedRecords(page), [
      { dataset: "tumbleweed", locale: "it_IT.UTF-8", chosen: true },
    ]);
    assert.deepEqual(await context.cookies(), []);

    await context.close();
  }
);
