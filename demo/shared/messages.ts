// Messages between the page (boot.js, the demo UI) and the Service Worker, see SPECIFICATION.md
// (sections 6.3 and 7).

// page => worker
export type PageMessage =
  // the worker should take control of the page (after a hard reload, which bypasses it)
  | { type: "claim" }
  // request: the answer is a StateReply sent to the port which comes with the message
  | { type: "get-state" }
  // the user selected a language in the welcome dialog, the language is in the "de-DE" format
  | { type: "set-language"; language: string };

// the answer to "get-state"
export interface StateReply {
  dataset: string;
  // the current language ("de-DE") and the locale used by the Agama API ("de_DE.UTF-8")
  language: string;
  locale: string;
  // true if the user selected the language, false if it is the default from the browser
  chosen: boolean;
  // the languages available in the dataset
  languages: string[];
}

// worker => page
export type WorkerMessage =
  // the language was changed, the page has to make Agama refresh the translated data
  | { type: "language-changed"; language: string }
  // a request which would change something was ignored
  | { type: "ignored"; method: string; path: string };
