import en from "../messages/en.json";

// The texts of the demo UI. Only English exists for now. To add a language put the file in
// demo/messages/ and list it here, the language of the browser selects it (the Agama UI has its own
// language selection, this one is independent of it).
export type Messages = typeof en;

const catalogs: Record<string, Messages> = { en };

// the catalog for the first of the preferred languages ("de-DE", "en") which has one, English if none
export function selectMessages(preferred: readonly string[]): Messages {
  for (const tag of preferred) {
    const catalog = catalogs[tag.toLowerCase().split("-")[0]];
    if (catalog) return catalog;
  }
  return en;
}
