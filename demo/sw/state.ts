import {
  languageToLocale,
  localeToLanguage,
  findExactLanguage,
  matchLanguage,
} from "./language.js";

// The state of the simulated server which is kept in the Service Worker. It survives page reloads
// and the restarts of the worker (it is stored in IndexedDB, see idb.ts).
export interface DemoState {
  dataset: string;
  // the locale used by the Agama API, e.g. "de_DE.UTF-8"
  locale: string;
  // true if the user selected the language. While it is false the language is the default from the
  // browser, it is computed (not stored) and follows the browser settings.
  chosen: boolean;
}

// where the state is stored, a record exists only after the user selected something
export interface StateStore {
  load(): Promise<DemoState | undefined>;
  save(state: DemoState): Promise<void>;
}

export interface StateInput {
  stored: DemoState | undefined;
  // the dataset used if nothing is stored (or the stored one is not available any more)
  dataset: string;
  // the browser languages (navigator.languages)
  preferred: readonly string[];
  // the languages of the dataset
  languages: readonly string[];
}

// The current state: the selected language if there is one, otherwise the default language from
// the browser. A stored language which is not available in the dataset (exactly) is ignored.
export function currentState({ stored, dataset, preferred, languages }: StateInput): DemoState {
  if (stored?.chosen) {
    const language = findExactLanguage(localeToLanguage(stored.locale), languages);
    if (language)
      return { dataset: stored.dataset, locale: languageToLocale(language), chosen: true };
  }

  return {
    dataset: stored?.dataset ?? dataset,
    locale: languageToLocale(matchLanguage(preferred, languages)),
    chosen: false,
  };
}

// the state after the user selected the language
export function withLanguage(state: DemoState, language: string): DemoState {
  return { dataset: state.dataset, locale: languageToLocale(language), chosen: true };
}
