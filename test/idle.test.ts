import test from "node:test";
import assert from "node:assert/strict";
import { isIdle, waitForIdle } from "../src/idle.js";

const IDLE = { stage: "configuring", tasks: [], progresses: [] };
const PROGRESS = { stage: "configuring", tasks: [], progresses: [{ scope: "software", index: 1 }] };
const TASK = { stage: "configuring", tasks: [{ id: 1 }], progresses: [] };

const fast = { settleMs: 30, pollMs: 5, timeoutMs: 1000 };

// returns the statuses one by one, the last one is repeated
function statuses(...values: any[]) {
  let calls = 0;
  const get = async () => values[Math.min(calls++, values.length - 1)];
  return { get, calls: () => calls };
}

test("a status is idle without progresses and tasks", () => {
  assert.equal(isIdle(IDLE), true);
  assert.equal(isIdle(PROGRESS), false);
  assert.equal(isIdle(TASK), false);
  // no status (e.g. 404) cannot be busy
  assert.equal(isIdle(null), true);
});

test("it returns after the idle settle time", async () => {
  const s = statuses(IDLE);
  const start = Date.now();
  await waitForIdle(s.get, fast);
  assert.ok(Date.now() - start >= fast.settleMs);
});

test("it waits while Agama is busy", async () => {
  const s = statuses(PROGRESS, PROGRESS, TASK, PROGRESS, IDLE);
  await waitForIdle(s.get, fast);
  // at least the busy polls and the idle ones for the settle time
  assert.ok(s.calls() >= 5 + fast.settleMs / fast.pollMs - 2);
});

test("a short idle gap between two calculations does not count as idle", async () => {
  // idle for a moment, then the next calculation starts, then really idle
  const gap = Math.floor(fast.settleMs / fast.pollMs / 2);
  const s = statuses(PROGRESS, ...Array(gap).fill(IDLE), PROGRESS, PROGRESS, IDLE);
  const seen: boolean[] = [];
  const get = async () => {
    const status = await s.get();
    seen.push(isIdle(status));
    return status;
  };
  await waitForIdle(get, fast);

  // it must not return in the gap: the last polls before returning are all idle
  const lastBusy = seen.lastIndexOf(false);
  assert.ok(lastBusy >= gap + 2, "returned in the short idle gap");
  assert.ok(seen.length - 1 - lastBusy >= fast.settleMs / fast.pollMs - 1);
});

test("it gives up when Agama stays busy", async () => {
  await assert.rejects(
    waitForIdle(statuses(PROGRESS).get, { settleMs: 30, pollMs: 5, timeoutMs: 60 }),
    /Timeout/
  );
});
