import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import type { Browser, BrowserContext, Page } from "playwright-core";

// Helpers for the browser tests of the assembled demo site (./site, see "agama-demo assemble").
// The browser is the system Chromium (the CHROMIUM environment variable or /usr/bin/chromium), no
// browser is downloaded.

export const SITE = path.join(process.cwd(), "site");
export const CHROMIUM = process.env.CHROMIUM || "/usr/bin/chromium";

// true if the tests can run: the site is built and there is a browser
export const available = fs.existsSync(path.join(SITE, "index.html")) && fs.existsSync(CHROMIUM);

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".png": "image/png",
};

export interface Site {
  // the URL of the site, e.g. http://localhost:34567/some/path/
  url: string;
  // the requests for /api which reached the server: there must be none, the Service Worker answers
  apiRequests: string[];
  close(): Promise<void>;
}

// Serves the site like a static web host would. The site is in a sub-path of the host if a prefix
// is given. The host has no API: every request for /api is recorded and answered with 404.
export function serve(prefix = ""): Promise<Site> {
  const apiRequests: string[] = [];

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    let pathname = decodeURIComponent(url.pathname);

    if (pathname.startsWith("/api/")) {
      apiRequests.push(`${req.method} ${req.url}`);
      res.writeHead(404).end("no backend");
      return;
    }

    if (prefix) {
      if (pathname !== prefix && !pathname.startsWith(prefix + "/"))
        return void res.writeHead(404).end();
      pathname = pathname.slice(prefix.length) || "/";
    }
    if (pathname.endsWith("/")) pathname += "index.html";

    const file = path.join(SITE, pathname);
    if (!file.startsWith(SITE) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      return void res.writeHead(404).end("not found");
    }
    res.writeHead(200, {
      "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
      "cache-control": "no-cache",
    });
    fs.createReadStream(file).pipe(res);
  });

  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      resolve({
        url: `http://localhost:${port}${prefix}/`,
        apiRequests,
        close: () => new Promise((done) => server.close(() => done())),
      });
    })
  );
}

// The Chromium in a container has no display, no GPU and often no fonts at all. Without any font it
// crashes on the "text-wrap: balance" of the Agama headings, so a font is provided (the fonts of the
// site itself) with a fontconfig file.
function fontConfig(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agama-demo-fonts-"));
  for (const file of fs.readdirSync(path.join(SITE, "fonts"))) {
    if (/^(NotoSans|RobotoMono)-/.test(file))
      fs.copyFileSync(path.join(SITE, "fonts", file), path.join(dir, file));
  }
  const config = path.join(dir, "fonts.conf");
  fs.writeFileSync(
    config,
    `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${dir}</dir>` +
      `<cachedir>${dir}/cache</cachedir><alias><family>sans-serif</family><prefer><family>Noto Sans</family></prefer></alias>` +
      `<alias><family>monospace</family><prefer><family>Roboto Mono</family></prefer></alias></fontconfig>`
  );
  return config;
}

export function launch(): Promise<Browser> {
  return chromium.launch({
    executablePath: CHROMIUM,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu", "--ozone-platform=headless"],
    env: { ...process.env, DISPLAY: "", FONTCONFIG_FILE: fontConfig() } as Record<string, string>,
  });
}

export interface Visit {
  context: BrowserContext;
  page: Page;
  // the visible text of the Agama UI
  text(): Promise<string>;
  // errors of the page (exceptions, console errors except the missing optional files)
  problems: string[];
}

// The welcome dialog and its elements. The texts are in the language of the browser, so they are
// found by the structure, not by the text.
export const welcomeDialog = (page: Page) =>
  page.locator('[role="dialog"][aria-labelledby="agama-demo-title"]');
export const continueButton = (page: Page) => welcomeDialog(page).locator("button.pf-m-primary");
export const badge = (page: Page) => page.locator("#agama-demo-root .pf-v6-c-label button");

// Opens the site in a new browser context, so it is a first visit (no worker, no saved language).
// It resolves when the Agama UI is rendered.
export async function visit(
  browser: Browser,
  url: string,
  {
    locale = "en-US",
    hash = "",
    welcome = "dismiss",
  }: { locale?: string; hash?: string; welcome?: "dismiss" | "keep" } = {}
): Promise<Visit> {
  const context = await browser.newContext({ locale, viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("console", (m) => {
    // the optional brand and product stylesheets of Agama do not exist
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push(m.text());
  });

  await page.goto(url + (hash ? `#${hash}` : ""));
  await rendered(page);

  // The welcome dialog is shown on the first visit. An open dialog hides the Agama UI from the
  // tests (and from the keyboard), so it is closed unless the test is about the dialog.
  const dialog = welcomeDialog(page);
  await dialog.waitFor({ timeout: 15000 });
  if (welcome === "dismiss") {
    await dialog.locator("button.pf-m-primary").click();
    await dialog.waitFor({ state: "hidden" });
  }

  const text = async () =>
    (await page.evaluate(() => document.getElementById("root")!.innerText)).replace(/\s+/g, " ");
  return { context, page, text, problems };
}

// waits until the cover of the demo is gone and the Agama UI shows something, a timeout reports the
// state of the page and of the Service Worker (the failures in CI are not reproducible locally)
export async function rendered(page: Page) {
  try {
    await page.waitForFunction(
      () =>
        !document.getElementById("agama-demo-cover") &&
        !document.getElementById("agama-demo-error") &&
        (document.getElementById("root")?.textContent?.length ?? 0) > 50,
      null,
      { timeout: 30000 }
    );
  } catch (error) {
    const state = await page
      .evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        const worker = (w?: ServiceWorker | null) => w && `${w.scriptURL} (${w.state})`;
        return {
          url: location.href,
          cover: !!document.getElementById("agama-demo-cover"),
          error: document.getElementById("agama-demo-error")?.innerText,
          root: document.getElementById("root")?.textContent?.slice(0, 100),
          controller: navigator.serviceWorker.controller?.scriptURL,
          active: worker(registration?.active),
          waiting: worker(registration?.waiting),
          installing: worker(registration?.installing),
          reloaded: sessionStorage.getItem("agama-demo-reloaded"),
        };
      })
      .catch((e) => `the state is not available: ${e}`);
    throw new Error(`The page was not rendered: ${JSON.stringify(state, null, 2)}`, {
      cause: error,
    });
  }
}
