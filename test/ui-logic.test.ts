import test from "node:test";
import assert from "node:assert/strict";
import {
  FLAGS,
  SessionFlags,
  ToastLimiter,
  describeAgama,
  describeDataset,
} from "../demo/ui/logic.js";
import { selectMessages } from "../demo/ui/messages.js";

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
    "v25+909.g89ac61956 (2026-12-01)"
  );
  assert.equal(describeAgama({ version: "v25" }), "v25");
  assert.equal(describeAgama({ version: "89ac61956" }), "89ac61956");
  assert.equal(describeAgama({ version: "v25-rc1-12-g89ac61956" }), "v25-rc1+12.g89ac61956");
  assert.equal(describeAgama({ date: "2026-12-01" }), "2026-12-01");
  assert.equal(describeAgama({}), "");
});
