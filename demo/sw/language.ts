// Language handling. The Agama API uses locales ("de_DE.UTF-8"), the web UI and the dump files use
// language tags ("de-DE").

// "de_DE.UTF-8" => "de-DE", "de_DE" => "de-DE", "en" => "en"
export function localeToLanguage(locale: string): string {
  return locale.split(".")[0].replace("_", "-");
}

// "de-DE" => "de_DE.UTF-8", "en" => "en.UTF-8" (the same conversion as in the web UI and the dumper)
export function languageToLocale(language: string): string {
  const [lang, country] = language.split("-", 2);
  return (country ? `${lang}_${country.toUpperCase()}` : lang) + ".UTF-8";
}

const lower = (text: string) => text.toLowerCase();

// Finds the available language which is exactly the requested language tag (the case and the
// "-" or "_" separator are ignored), undefined if the language is not available.
export function findExactLanguage(
  requested: string,
  available: readonly string[]
): string | undefined {
  const tag = lower(requested.replace("_", "-"));
  return available.find((a) => lower(a) === tag);
}

// Finds the available language for the requested language tag: the exact match first
// ("de-DE"), then the first available language with the same language part ("pt-PT" => "pt-BR",
// "zh" => "zh-CN", "en-GB" => "en-US"). The case is ignored. Returns undefined if there is none.
export function findLanguage(requested: string, available: readonly string[]): string | undefined {
  const exact = findExactLanguage(requested, available);
  if (exact) return exact;

  const language = lower(requested.replace("_", "-")).split("-")[0];
  return available.find((a) => lower(a).split("-")[0] === language);
}

// The same selection as the Agama UI makes (findSupportedLanguage() in context/installerL10n.tsx):
// the first of the preferred languages (e.g. navigator.languages) which is available, with a
// fallback to the language part. If there is none then "en-US", or the first available language.
export function matchLanguage(
  preferred: readonly string[],
  available: readonly string[],
  fallback = "en-US"
): string {
  for (const tag of preferred) {
    const found = findLanguage(tag, available);
    if (found) return found;
  }

  return findLanguage(fallback, available) ?? available[0] ?? fallback;
}
