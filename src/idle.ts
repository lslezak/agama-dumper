import { warn } from "./log.js";
import { responseSchema, missingProperties } from "./openapi-schema.js";
import type { Assumption } from "./openapi-schema.js";

// Agama is busy while it has a running progress or task (e.g. it recalculates the software proposal
// after the language has been changed), the data is incomplete then
export function isIdle(status: any): boolean {
  return !status || (!status.progresses?.length && !status.tasks?.length);
}

export interface IdleOptions {
  // how long Agama must be continuously idle (a new calculation might start a moment after the
  // previous one finished)
  settleMs: number;
  // how often to check the status
  pollMs: number;
  // give up after this time
  timeoutMs: number;
}

export const DEFAULT_IDLE_OPTIONS: IdleOptions = {
  settleMs: 3000,
  pollMs: 500,
  timeoutMs: 10 * 60 * 1000,
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Wait until Agama has finished all running calculations, otherwise the recorded data would be
// incomplete. The status is read by the getStatus function.
export async function waitForIdle(
  getStatus: () => Promise<any>,
  options: IdleOptions = DEFAULT_IDLE_OPTIONS
) {
  const start = Date.now();
  let idleSince: number | undefined;
  let reported = false;

  for (;;) {
    if (isIdle(await getStatus())) {
      idleSince ??= Date.now();
      if (Date.now() - idleSince >= options.settleMs) return;
    } else {
      idleSince = undefined;
      if (!reported) {
        warn("Waiting until Agama finishes the running calculations");
        reported = true;
      }
    }

    if (Date.now() - start > options.timeoutMs) {
      throw new Error("Timeout: Agama is still busy, cannot record consistent data");
    }
    await sleep(options.pollMs);
  }
}

// What the dumper assumes about the API (checked by "agama-demo validate")
export const contract: Assumption[] = [
  {
    description:
      "GET /api/status reports the running progresses and tasks (used to wait for Agama)",
    check(openapi) {
      const schema = responseSchema(openapi, "/api/status", "get");
      if (!schema) return "GET /api/status has no JSON response";
      const missing = missingProperties(openapi, schema, ["progresses", "tasks"]);
      return missing.length ? `the status has no ${missing.join(", ")}` : undefined;
    },
  },
];
