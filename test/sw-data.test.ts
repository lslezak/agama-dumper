import test from "node:test";
import assert from "node:assert/strict";
import { DumpLoader } from "../demo/sw/data.js";

const BASE = new URL("https://example.com/demo/data/");

// a fake fetch with the files by their path, it records the requested URLs
function fakeFetch(files: Record<string, unknown>) {
  const urls: string[] = [];
  const fetchFn = async (input: string | URL | Request) => {
    const url = new URL(String(input));
    urls.push(url.pathname + url.search);
    const file = files[url.pathname];
    return new Response(file === undefined ? "not found" : JSON.stringify(file), {
      status: file === undefined ? 404 : 200,
    });
  };
  return { fetchFn: fetchFn as typeof fetch, urls };
}

const FILES = {
  "/demo/data/index.json": [{ id: "tumbleweed", languages: ["de-DE", "en-US"] }],
  "/demo/data/tumbleweed/dump.json": { "/api/config": { product: "x" } },
  "/demo/data/tumbleweed/dump-de-DE.json": { "/api/system": { de: true } },
  "/demo/data/tumbleweed/dump-en-US.json": { "/api/system": { en: true } },
};

test("the files of a dataset and a language are loaded with the build id", async () => {
  const { fetchFn, urls } = fakeFetch(FILES);
  const loader = new DumpLoader(BASE, "abc123", fetchFn);

  const data = await loader.load("tumbleweed", "de-DE");
  assert.deepEqual(data.common, FILES["/demo/data/tumbleweed/dump.json"]);
  assert.deepEqual(data.localized, FILES["/demo/data/tumbleweed/dump-de-DE.json"]);
  assert.deepEqual(urls.sort(), [
    "/demo/data/tumbleweed/dump-de-DE.json?v=abc123",
    "/demo/data/tumbleweed/dump.json?v=abc123",
  ]);
});

test("each file is fetched only once, only the needed languages are fetched", async () => {
  const { fetchFn, urls } = fakeFetch(FILES);
  const loader = new DumpLoader(BASE, "1", fetchFn);

  await loader.load("tumbleweed", "de-DE");
  await loader.load("tumbleweed", "de-DE");
  await loader.load("tumbleweed", "en-US");
  // dump.json once, one file for each language
  assert.equal(urls.length, 3);
  assert.ok(!urls.some((u) => u.includes("fr-FR")));
});

test("the index is loaded", async () => {
  const loader = new DumpLoader(BASE, "1", fakeFetch(FILES).fetchFn);
  assert.deepEqual(await loader.index(), FILES["/demo/data/index.json"]);
});

test("an empty or invalid index is an error", async () => {
  for (const index of [[], {}, "text"]) {
    const loader = new DumpLoader(BASE, "1", fakeFetch({ "/demo/data/index.json": index }).fetchFn);
    await assert.rejects(loader.index(), /no datasets/);
  }
});

test("a failure is reported and not remembered, the next request tries again", async () => {
  const files: Record<string, unknown> = { ...FILES };
  delete files["/demo/data/tumbleweed/dump-de-DE.json"];
  const { fetchFn, urls } = fakeFetch(files);
  const loader = new DumpLoader(BASE, "1", fetchFn);

  await assert.rejects(loader.load("tumbleweed", "de-DE"), /dump-de-DE.json: HTTP 404/);

  // the file appears (e.g. the network recovered)
  files["/demo/data/tumbleweed/dump-de-DE.json"] = { "/api/system": {} };
  const data = await loader.load("tumbleweed", "de-DE");
  assert.deepEqual(data.localized, { "/api/system": {} });
  // dump.json was cached, the failed file was fetched twice
  assert.equal(urls.filter((u) => u.includes("dump-de-DE")).length, 2);
  assert.equal(urls.filter((u) => u.includes("dump.json")).length, 1);
});

test("names which are not safe in URLs are rejected without a request", async () => {
  const { fetchFn, urls } = fakeFetch(FILES);
  const loader = new DumpLoader(BASE, "1", fetchFn);

  for (const [dataset, language] of [
    ["../x", "en-US"],
    ["tumbleweed", "../../index"],
    ["tumbleweed", "en US"],
    ["", "en-US"],
  ]) {
    await assert.rejects(loader.load(dataset, language), /Invalid name/);
  }
  assert.equal(urls.length, 0);
});
