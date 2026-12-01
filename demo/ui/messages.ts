import ca from "../messages/ca.json";
import de from "../messages/de.json";
import en from "../messages/en.json";
import es from "../messages/es.json";
import fr from "../messages/fr.json";
import id from "../messages/id.json";
import it from "../messages/it.json";
import ja from "../messages/ja.json";
import ka from "../messages/ka.json";
import ptBR from "../messages/pt-BR.json";
import ru from "../messages/ru.json";
import sv from "../messages/sv.json";
import uk from "../messages/uk.json";
import zhCN from "../messages/zh-CN.json";
import zhTW from "../messages/zh-TW.json";

// The texts of the demo UI, in the languages supported by Agama (English is the original, the other
// catalogs have the same keys, the type check and a test make sure of it). To add a language put
// the file in demo/messages/ and list it here, the language of the browser selects it (the Agama UI
// has its own language selection, this one is independent of it).
export type Messages = typeof en;

// the keys are lower case language tags, "pt-br" and "zh-cn" are the only variants of their language
export const catalogs: Record<string, Messages> = {
  ca,
  de,
  en,
  es,
  fr,
  id,
  it,
  ja,
  ka,
  "pt-br": ptBR,
  ru,
  sv,
  uk,
  "zh-cn": zhCN,
  "zh-tw": zhTW,
};

// the traditional Chinese: the script or one of the regions which use it
const TRADITIONAL = ["hant", "tw", "hk", "mo"];

// the catalog for a language tag ("de-DE", "zh-Hant", "pt-PT"), undefined if there is none
function catalogFor(tag: string): Messages | undefined {
  const [language, ...rest] = tag.toLowerCase().split("-");

  // the language is written the same way in all the regions, except Chinese and Portuguese
  if (language === "zh") {
    return catalogs[rest.some((part) => TRADITIONAL.includes(part)) ? "zh-tw" : "zh-cn"];
  }
  if (language === "pt") return catalogs["pt-br"];
  return catalogs[language];
}

// the catalog for the first of the preferred languages ("de-DE", "en") which has one, English if none
export function selectMessages(preferred: readonly string[]): Messages {
  for (const tag of preferred) {
    const catalog = catalogFor(tag);
    if (catalog) return catalog;
  }
  return en;
}
