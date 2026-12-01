import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  FLAGS,
  SessionFlags,
  ToastLimiter,
  requestState,
  describeAgama,
  describeDataset,
} from "../demo/ui/logic.js";
import type { StateReply } from "../demo/shared/messages.js";
import type { WorkerLike } from "../demo/ui/logic.js";
import { catalogs, selectMessages } from "../demo/ui/messages.js";

// a storage like sessionStorage
function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    keys: () => [...data.keys()],
  };
}

test("flags are remembered in the storage", () => {
  const storage = memoryStorage();
  const flags = new SessionFlags(storage);
  assert.equal(flags.has(FLAGS.welcome), false);

  flags.set(FLAGS.welcome);
  assert.equal(flags.has(FLAGS.welcome), true);
  assert.equal(flags.has(FLAGS.toastOff), false);
  // another instance with the same storage (a reload of the page in the same session)
  assert.equal(new SessionFlags(storage).has(FLAGS.welcome), true);
  assert.deepEqual(storage.keys(), ["agama-demo-welcome-shown"]);
});

test("flags work without a storage and with a storage which fails", () => {
  const none = new SessionFlags(undefined);
  none.set(FLAGS.welcome);
  assert.equal(none.has(FLAGS.welcome), false);

  const broken = new SessionFlags({
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  });
  assert.doesNotThrow(() => broken.set(FLAGS.welcome));
  assert.equal(broken.has(FLAGS.welcome), false);
});

test("the message about ignored changes is shown at most once in 10 seconds", () => {
  let now = 1_000_000;
  const limiter = new ToastLimiter(new SessionFlags(memoryStorage()), 10_000, () => now);

  assert.equal(limiter.allow(), true);
  // a form sends several requests
  now += 100;
  assert.equal(limiter.allow(), false);
  now += 9_000;
  assert.equal(limiter.allow(), false);
  // 10 seconds after the shown one
  now += 900;
  assert.equal(limiter.allow(), true);
  now += 10_000;
  assert.equal(limiter.allow(), true);
});

test("after 'Do not show again' the message is not shown for the session", () => {
  const storage = memoryStorage();
  let now = 0;
  const limiter = new ToastLimiter(new SessionFlags(storage), 10_000, () => now);
  assert.equal(limiter.allow(), true);

  limiter.disable();
  now += 3_600_000;
  assert.equal(limiter.allow(), false);

  // also after a reload in the same session, but not in a new session (a new storage)
  assert.equal(new ToastLimiter(new SessionFlags(storage), 10_000, () => now).allow(), false);
  assert.equal(
    new ToastLimiter(new SessionFlags(memoryStorage()), 10_000, () => now).allow(),
    true
  );
});

test("the texts are selected by the preferred languages of the browser", () => {
  const english = selectMessages(["en-US"]);
  assert.match(english.welcomeTitle, /Welcome/);
  assert.equal(selectMessages([]), english);
  // no catalog for the language: English
  assert.equal(selectMessages(["xx-YY"]), english);

  // the first preferred language which has a catalog, the region does not matter
  assert.equal(selectMessages(["de-DE", "fr"]), catalogs.de);
  assert.equal(selectMessages(["de-AT"]), catalogs.de);
  assert.equal(selectMessages(["xx", "fr-CA", "de"]), catalogs.fr);
  assert.equal(selectMessages(["EN-gb"]), english);

  // Portuguese and Chinese have one catalog for the regions of Brazil and of China (simplified)
  // or Taiwan (traditional)
  assert.equal(selectMessages(["pt-PT"]), catalogs["pt-br"]);
  assert.equal(selectMessages(["pt"]), catalogs["pt-br"]);
  assert.equal(selectMessages(["zh"]), catalogs["zh-cn"]);
  assert.equal(selectMessages(["zh-SG"]), catalogs["zh-cn"]);
  assert.equal(selectMessages(["zh-Hans-CN"]), catalogs["zh-cn"]);
  assert.equal(selectMessages(["zh-TW"]), catalogs["zh-tw"]);
  assert.equal(selectMessages(["zh-HK"]), catalogs["zh-tw"]);
  assert.equal(selectMessages(["zh-Hant"]), catalogs["zh-tw"]);

  // the texts which the specification requires
  assert.match(english.privacy, /only in your browser; nothing is sent anywhere/);
  assert.match(english.toastTitle, /demo/i);
  assert.equal(english.toastDisable, "Do not show again");
  assert.ok(english.limitations.length >= 3);
});

test("all the languages of Agama have the texts", () => {
  // the languages of the recorded data
  const meta = JSON.parse(fs.readFileSync("dump/tumbleweed/meta.json", "utf-8"));
  const keys = Object.keys(catalogs.en).sort();

  for (const language of meta.languages as string[]) {
    // "de-DE" => "de", but "pt-BR" and "zh-CN" are the full tag
    const tag = ["pt-BR", "zh-CN", "zh-TW"].includes(language) ? language : language.split("-")[0];
    const catalog = catalogs[tag.toLowerCase()];
    assert.ok(catalog, `no texts for ${language}`);

    // the same keys, nothing empty, a translated text is not the English one (except names)
    assert.deepEqual(Object.keys(catalog).sort(), keys, language);
    assert.equal(catalog.limitations.length, catalogs.en.limitations.length, language);
    const strings = [...Object.values(catalog).flat()];
    assert.ok(
      strings.every((text) => text.trim() !== ""),
      language
    );
    if (language !== "en-US") assert.notEqual(catalog.welcomeTitle, catalogs.en.welcomeTitle);
  }
});

test("the dataset is described by the date and the commit, what is unknown is left out", () => {
  const dataset = { id: "tumbleweed", date: "2026-12-01", commit: "ea6e969" };
  assert.equal(describeDataset(dataset, "modified"), "ea6e969 (2026-12-01)");
  assert.equal(
    describeDataset({ ...dataset, modified: true }, "modified"),
    "ea6e969 (2026-12-01, modified)"
  );
  assert.equal(describeDataset({ id: "x" }, "modified"), "");
  assert.equal(describeDataset({ id: "x", modified: true }, "modified"), "(modified)");
  assert.equal(describeDataset({ id: "x", commit: "ea6e969" }, "modified"), "ea6e969");
  assert.equal(describeDataset({ id: "x", date: "2026-12-01" }, "modified"), "(2026-12-01)");
});

test("Agama is described by the version and the date", () => {
  assert.equal(
    describeAgama({ version: "v25-909-g89ac61956", date: "2026-12-01" }),
    "v25+909.89ac61956 (2026-12-01)"
  );
  assert.equal(describeAgama({ version: "v25" }), "v25");
  assert.equal(describeAgama({ version: "89ac61956" }), "89ac61956");
  assert.equal(describeAgama({ version: "v25-rc1-12-g89ac61956" }), "v25-rc1+12.89ac61956");
  assert.equal(describeAgama({ date: "2026-12-01" }), "2026-12-01");
  assert.equal(describeAgama({}), "");
});

// a stand-in for the Service Worker: it answers "get-state" through the port
function fakeWorker(reply: StateReply | "silent") {
  const messages: unknown[] = [];
  const worker: WorkerLike = {
    postMessage(message, transfer) {
      messages.push(message);
      if ((message as any).type === "get-state" && reply !== "silent") {
        (transfer?.[0] as MessagePort).postMessage(reply);
      }
    },
  };
  return { worker, messages };
}

test("the state is requested from the worker through a message channel", async () => {
  const reply: StateReply = {
    dataset: "tumbleweed",
    language: "de-DE",
    locale: "de_DE.UTF-8",
    chosen: true,
    languages: ["de-DE", "en-US"],
  };
  const { worker, messages } = fakeWorker(reply);

  assert.deepEqual(await requestState(worker), reply);
  assert.deepEqual(messages, [{ type: "get-state" }]);
});

test("a worker which does not answer is an error", async () => {
  await assert.rejects(requestState(fakeWorker("silent").worker, 30), /did not answer/);
});
