import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { handleRequest, isApiPath } from "../demo/sw/routing.js";
import type { DemoRequest, DumpData, RouteDeps } from "../demo/sw/routing.js";
import { languageToLocale, localeToLanguage } from "../demo/sw/language.js";
import { withLanguage } from "../demo/sw/state.js";
import type { DemoState } from "../demo/sw/state.js";

const ORIGIN = "https://demo.example.com";

// the recorded data of the fake dataset
const common = {
  "/api/config": { product: { id: "Tumbleweed" } },
  "/api/extended_config": { l10n: { locale: "en_US.UTF-8", keymap: "us" }, product: { id: "T" } },
  "/api/private/storage_model": { boot: {} },
  "/api/no_storage": null,
};
const dumps: Record<string, DumpData["localized"]> = {
  "en-US": { "/api/system": { name: "english" }, "/api/licenses/gpl-2.0": { text: "GPL" } },
  "de-DE": { "/api/system": { name: "deutsch" }, "/api/proposal": null },
};

// the dependencies with the effects recorded in "calls"
function setup(initial: Partial<DemoState> = {}) {
  const calls = {
    ignored: [] as Array<[string, string]>,
    warn: [] as string[],
    error: [] as string[],
    loaded: [] as string[],
  };
  let state: DemoState = {
    dataset: "tumbleweed",
    locale: "en_US.UTF-8",
    chosen: false,
    ...initial,
  };

  const deps: RouteDeps = {
    getState: async () => state,
    availableLanguages: async () => Object.keys(dumps),
    setLanguage: async (language) => void (state = withLanguage(state, language)),
    loadDump: async (dataset, language) => {
      calls.loaded.push(`${dataset}/${language}`);
      const localized = dumps[language];
      if (!localized) throw new Error(`no data for ${language}`);
      return { common, localized };
    },
    ignored: (method, path) => calls.ignored.push([method, path]),
    warn: (message) => calls.warn.push(message),
    error: (message) => calls.error.push(message),
  };

  const request = (method: string, pathAndQuery: string, body?: unknown) =>
    handleRequest({ method, url: ORIGIN + pathAndQuery, body } as DemoRequest, deps);

  return { calls, deps, request, state: () => state };
}

test("only the paths below /api/ are handled", async () => {
  const { request } = setup();
  assert.equal(isApiPath("/api/system"), true);
  assert.equal(isApiPath("/index.js"), false);
  assert.equal(isApiPath("/apix"), false);
  assert.equal(await request("GET", "/index.js"), undefined);
  assert.equal(await request("GET", "/languages.json"), undefined);
  assert.equal(await request("GET", "/"), undefined);
});

test("the visitor is logged in, the login accepts any password", async () => {
  const { request, calls } = setup();
  assert.deepEqual(await request("GET", "/api/auth"), {
    status: 200,
    headers: {},
    json: undefined,
  });
  assert.equal(
    ((await request("POST", "/api/auth", { password: "whatever" }))?.json as any)?.token,
    "demo"
  );
  assert.equal((await request("DELETE", "/api/auth"))?.status, 200);
  assert.deepEqual(calls.ignored, []);
});

test("recorded responses: the translated data of the current language first", async () => {
  const { request } = setup();
  const system = await request("GET", "/api/system");
  assert.equal(system?.status, 200);
  assert.equal(system?.headers["content-type"], "application/json");
  assert.deepEqual(system?.json, { name: "english" });
  // language independent data
  assert.deepEqual((await request("GET", "/api/config"))?.json, common["/api/config"]);
});

test("the recorded data of the current language is used", async () => {
  const { request, calls } = setup({ locale: "de_DE.UTF-8" });
  assert.deepEqual((await request("GET", "/api/system"))?.json, { name: "deutsch" });
  assert.deepEqual(calls.loaded, ["tumbleweed/de-DE"]);
});

test("the query and a trailing slash are ignored when looking for the data", async () => {
  const { request } = setup();
  assert.deepEqual((await request("GET", "/api/system?x=1"))?.json, { name: "english" });
  assert.deepEqual((await request("GET", "/api/system/"))?.json, { name: "english" });
  assert.equal((await request("GET", "/api/licenses/gpl-2.0"))?.status, 200);
  assert.equal((await request("HEAD", "/api/system"))?.status, 200);
});

test("a response recorded as null is 404, a path which was not recorded is 404 with a warning", async () => {
  const { request, calls } = setup({ locale: "de_DE.UTF-8" });

  const none = await request("GET", "/api/no_storage");
  assert.equal(none?.status, 404);
  assert.equal(none?.headers["content-type"], "application/problem+json");
  // a null in the language file is respected, it is not replaced by the language independent data
  assert.equal((await request("GET", "/api/proposal"))?.status, 404);
  assert.deepEqual(calls.warn, []);

  const missing = await request("GET", "/api/unknown");
  assert.equal(missing?.status, 404);
  assert.match(calls.warn[0], /\/api\/unknown/);
});

test("the recorded data is not modified by the transformers", async () => {
  const { request } = setup({ locale: "de_DE.UTF-8" });
  const before = JSON.stringify(common);
  await request("GET", "/api/extended_config");
  assert.equal(JSON.stringify(common), before);
});

test("the locale in the language independent data is the current one", async () => {
  const english = await setup().request("GET", "/api/extended_config");
  assert.deepEqual(english?.json, common["/api/extended_config"]);

  const german = await setup({ locale: "de_DE.UTF-8" }).request("GET", "/api/extended_config");
  assert.deepEqual(german?.json, {
    l10n: { locale: "de_DE.UTF-8", keymap: "us" },
    product: { id: "T" },
  });
  // the other responses are not touched
  const config = await setup({ locale: "de_DE.UTF-8" }).request("GET", "/api/config");
  assert.deepEqual(config?.json, common["/api/config"]);
});

test("a failure to load the data is a 503 and is logged", async () => {
  const { request, calls } = setup({ locale: "fr_FR.UTF-8" });
  const response = await request("GET", "/api/system");
  assert.equal(response?.status, 503);
  assert.match(calls.error[0], /no data for fr-FR/);
});

test("changing the language: the new language is used and nothing is ignored", async () => {
  const { request, calls, state } = setup();
  const response = await request("POST", "/api/action", {
    configureL10n: { locale: "de_DE.UTF-8" },
  });

  assert.equal(response?.status, 200);
  assert.equal(response?.json, undefined);
  assert.deepEqual(calls.ignored, []);
  assert.deepEqual(state(), { dataset: "tumbleweed", locale: "de_DE.UTF-8", chosen: true });
  assert.deepEqual((await request("GET", "/api/system"))?.json, { name: "deutsch" });
});

test("the keymap is ignored when the language is changed", async () => {
  const { request, calls, state } = setup();
  await request("POST", "/api/action", { configureL10n: { locale: "de_DE.UTF-8", keymap: "de" } });
  assert.equal(localeToLanguage(state().locale), "de-DE");
  assert.deepEqual(calls.ignored, []);
});

test("changing only the keymap or to a language which is not in the dataset is ignored", async () => {
  const { request, calls, state } = setup();

  for (const body of [
    { configureL10n: { keymap: "de" } },
    { configureL10n: { locale: "xx_YY.UTF-8" } },
    // only a different country of an available language, the languages of the dataset are exact
    { configureL10n: { locale: "de_AT.UTF-8" } },
    { configureL10n: {} },
  ]) {
    const response = await request("POST", "/api/action", body);
    assert.equal(response?.status, 200);
    assert.equal(response?.headers["x-agama-demo"], "ignored");
  }

  assert.equal(calls.ignored.length, 4);
  assert.equal(state().chosen, false);
  assert.equal(state().locale, "en_US.UTF-8");
});

test("the other actions are ignored", async () => {
  const { request, calls, state } = setup();
  const before = state();

  for (const body of [
    { install: null },
    { probe: { only: ["storage"] } },
    { finish: "reboot" },
    undefined,
  ]) {
    const response = await request("POST", "/api/action", body);
    assert.equal(response?.status, 200);
    assert.equal(response?.headers["x-agama-demo"], "ignored");
  }

  assert.deepEqual(calls.ignored, Array(4).fill(["POST", "/api/action"]));
  assert.deepEqual(state(), before);
});

test("all the other requests which change something are ignored", async () => {
  const { request, calls, state } = setup();
  const before = state();

  const requests: Array<[string, string]> = [
    ["PUT", "/api/config"],
    ["PATCH", "/api/config"],
    ["PATCH", "/api/questions"],
    ["POST", "/api/questions"],
    ["PUT", "/api/private/storage_model"],
    ["DELETE", "/api/anything"],
  ];
  for (const [method, path] of requests) {
    const response = await request(method, path, { x: 1 });
    assert.equal(response?.status, 200, `${method} ${path}`);
    assert.equal(response?.headers["x-agama-demo"], "ignored");
    assert.equal(response?.json, undefined);
  }

  assert.deepEqual(calls.ignored, requests);
  assert.deepEqual(state(), before);
});

test("a method which is not supported is 405", async () => {
  const response = await setup().request("OPTIONS", "/api/system");
  assert.equal(response?.status, 405);
});

test("the password check does not complain and is not reported as ignored", async () => {
  const { request, calls } = setup();
  const response = await request("POST", "/api/private/password_check", { password: "x" });
  assert.deepEqual(response?.json, {});
  assert.deepEqual(calls.ignored, []);
});

test("the solved storage model is the model from the request", async () => {
  const { request } = setup();
  const model = { drives: [{ name: "/dev/sda", partitions: [{ size: { min: 1024 } }] }] };
  const response = await request(
    "GET",
    `/api/private/solve_storage_model?model=${encodeURIComponent(JSON.stringify(model))}`
  );
  assert.equal(response?.status, 200);
  assert.deepEqual(response?.json, model);

  assert.equal((await request("GET", "/api/private/solve_storage_model"))?.status, 400);
  assert.equal((await request("GET", "/api/private/solve_storage_model?model={bad"))?.status, 400);
});

test("the logs are not available", async () => {
  const { request } = setup();
  for (const name of ["download_logs", "list_logs"]) {
    const response = await request("GET", `/api/private/${name}`);
    assert.equal(response?.status, 404);
    assert.equal(response?.headers["content-type"], "application/problem+json");
  }
});

// ---- replaying the real recorded data

const DATASET = path.join(process.cwd(), "dump", "tumbleweed");

test(
  "every recorded response of every language is replayed",
  { skip: !fs.existsSync(DATASET) },
  async () => {
    const read = (file: string) => JSON.parse(fs.readFileSync(path.join(DATASET, file), "utf-8"));
    const meta = read("meta.json");
    const realCommon = read("dump.json");
    assert.ok(meta.languages.length > 1);

    for (const language of meta.languages as string[]) {
      const localized = read(`dump-${language}.json`);
      const locale = languageToLocale(language);
      const deps: RouteDeps = {
        ...setup().deps,
        getState: async () => ({ dataset: meta.id, locale, chosen: true }),
        loadDump: async () => ({ common: realCommon, localized }),
      };
      const get = (p: string) => handleRequest({ method: "GET", url: ORIGIN + p }, deps);

      const recorded = { ...realCommon, ...localized };
      for (const [apiPath, value] of Object.entries(recorded)) {
        const response = await get(apiPath);
        if (value === null) {
          assert.equal(response?.status, 404, `${language} ${apiPath}`);
        } else {
          assert.equal(response?.status, 200, `${language} ${apiPath}`);
          // only the locale of the language independent data differs
          if (!(apiPath in localized) && /extended_config|\/api\/config/.test(apiPath)) continue;
          assert.deepEqual(response?.json, value, `${language} ${apiPath}`);
        }
      }

      // the web UI takes the language from the system information
      const system = (await get("/api/system"))?.json as any;
      assert.equal(system.l10n.locale, locale, `locale of ${language}`);
      // the pages need the storage model
      assert.ok((await get("/api/private/storage_model"))?.json, `storage model in ${language}`);
      // the locale in the language independent data follows the language
      const extended = (await get("/api/extended_config"))?.json as any;
      assert.equal(extended.l10n.locale, locale);
    }
  }
);
