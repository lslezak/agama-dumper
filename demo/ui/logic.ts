// The logic of the demo UI without React and the DOM, so it can be tested in Node.

import type { PageMessage, StateReply } from "../shared/messages.js";

// ---- the flags which are remembered for the browser session

export const FLAGS = {
  // the welcome dialog was shown
  welcome: "agama-demo-welcome-shown",
  // the user does not want the messages about the ignored changes
  toastOff: "agama-demo-toast-off",
};

type StorageLike = Pick<Storage, "getItem" | "setItem">;

// The flags are in sessionStorage: they last for the browser session (tab), nothing is stored for
// longer. If the storage is not available the flags are not remembered.
export class SessionFlags {
  constructor(private storage?: StorageLike) {}

  has(key: string): boolean {
    try {
      const value = this.storage?.getItem(key);
      return value !== null && value !== undefined;
    } catch {
      return false;
    }
  }

  set(key: string) {
    try {
      this.storage?.setItem(key, "1");
    } catch {
      // not remembered
    }
  }
}

// ---- the messages about the ignored changes

// How often the message is shown: not more than once in 10 seconds (a form can send several
// requests), and never again after the user disabled it for the session.
export class ToastLimiter {
  private last?: number;

  constructor(
    private flags: SessionFlags,
    private intervalMs = 10_000,
    private now: () => number = Date.now
  ) {}

  // true if the message should be shown now
  allow(): boolean {
    if (this.flags.has(FLAGS.toastOff)) return false;

    const now = this.now();
    if (this.last !== undefined && now - this.last < this.intervalMs) return false;

    this.last = now;
    return true;
  }

  // "Do not show again": for the rest of the session
  disable() {
    this.flags.set(FLAGS.toastOff);
  }
}

// ---- the details of the build (demo/about.json, written by "agama-demo assemble")

// the date and the short hash of the last git commit, "modified" if there are uncommitted changes
export interface Version {
  date?: string;
  commit?: string;
  modified?: boolean;
}

export interface About {
  build: { date: string };
  demo: Version;
  agama: { version?: string; date?: string };
  datasets: (Version & { id: string; title?: string })[];
}

// "abcdef123 (2026-12-01)" for a dataset or the demo itself (the short hash and the date of the last commit), what is
// not known is left out, "modified" is added for data which is not committed
// ("abcdef123 (2026-12-01, modified)"). Empty if nothing is known.
export function describeDataset(dataset: Version, modifiedText: string): string {
  const details = [dataset.date, dataset.modified ? modifiedText : undefined].filter(Boolean);
  return [dataset.commit, details.length ? `(${details.join(", ")})` : ""]
    .filter(Boolean)
    .join(" ");
}

// "v25-909-g89ac61956" (git describe: the tag, the number of commits after it, the commit) is
// shown as "v25+909.89ac61956". A version in another format (e.g. only the tag) is not changed.
export function formatVersion(version: string): string {
  return version.replace(/^(.+)-(\d+)-g([0-9a-f]+)$/, "$1+$2.$3");
}

// "v25+909.89ac61956 (2026-12-01)" for the Agama checkout, empty if nothing is known
export function describeAgama(agama: About["agama"]): string {
  if (!agama.version) return agama.date ?? "";
  const version = formatVersion(agama.version);
  return agama.date ? `${version} (${agama.date})` : version;
}

// ---- the Service Worker

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

// Asks the worker for its state, the current language is in it ("de-DE"). It is the language of
// the Agama UI: the one the user selected there, or the default from the browser.
export function requestState(worker: WorkerLike, timeoutMs = 5000): Promise<StateReply> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      reject(new Error("The Service Worker did not answer"));
    }, timeoutMs);

    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(event.data as StateReply);
    };

    worker.postMessage({ type: "get-state" } satisfies PageMessage, [channel.port2]);
  });
}
