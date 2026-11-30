import type { PageMessage, StateReply } from "../shared/messages.js";

// The logic of the demo UI without React and the DOM, so it can be tested in Node.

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

// ---- the languages of the dataset

export interface LanguageOption {
  id: string;
  // the name of the language in the language itself, from the languages.json of Agama
  name: string;
}

// The options for the language selector, in the order of the languages in the dataset. A language
// which has no name in languages.json is shown by its code.
export function languageOptions(
  languages: readonly string[],
  names: Record<string, string>
): LanguageOption[] {
  return languages.map((id) => ({ id, name: names[id] ?? id }));
}

// ---- the Service Worker

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

// asks the worker for its state (the language and the available languages)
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

// the user selected the language (the worker saves it and tells all the pages)
export function selectLanguage(worker: WorkerLike, language: string) {
  worker.postMessage({ type: "set-language", language } satisfies PageMessage);
}
