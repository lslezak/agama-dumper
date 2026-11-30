import test from "node:test";
import assert from "node:assert/strict";
import {
  FLAGS,
  SessionFlags,
  ToastLimiter,
  languageOptions,
  requestState,
  selectLanguage,
} from "../demo/ui/logic.js";
import type { WorkerLike } from "../demo/ui/logic.js";
import { selectMessages } from "../demo/ui/messages.js";
import type { StateReply } from "../demo/shared/messages.js";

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

test("the language options keep the order and use the native names", () => {
  const names = { "de-DE": "Deutsch", "en-US": "English" };
  assert.deepEqual(languageOptions(["en-US", "de-DE", "xx-YY"], names), [
    { id: "en-US", name: "English" },
    { id: "de-DE", name: "Deutsch" },
    // no name: the code is shown
    { id: "xx-YY", name: "xx-YY" },
  ]);
  assert.deepEqual(languageOptions([], names), []);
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
    chosen: false,
    languages: ["de-DE", "en-US"],
  };
  const { worker, messages } = fakeWorker(reply);

  assert.deepEqual(await requestState(worker), reply);
  assert.deepEqual(messages, [{ type: "get-state" }]);
});

test("a worker which does not answer is an error", async () => {
  await assert.rejects(requestState(fakeWorker("silent").worker, 30), /did not answer/);
});

test("the selected language is sent to the worker", () => {
  const { worker, messages } = fakeWorker("silent");
  selectLanguage(worker, "de-DE");
  assert.deepEqual(messages, [{ type: "set-language", language: "de-DE" }]);
});

test("the texts: English for every browser language for now", () => {
  const english = selectMessages(["en-US"]);
  assert.match(english.welcomeTitle, /Welcome/);
  assert.equal(selectMessages(["de-DE", "fr"]), english);
  assert.equal(selectMessages([]), english);
  // the texts which the specification requires
  assert.match(english.privacy, /only in your browser; nothing is sent anywhere/);
  assert.match(english.toastTitle, /demo/i);
  assert.equal(english.toastDisable, "Do not show again");
  assert.ok(english.limitations.length >= 3);
});
