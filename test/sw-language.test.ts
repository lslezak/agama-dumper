import test from "node:test";
import assert from "node:assert/strict";
import {
  findExactLanguage,
  findLanguage,
  languageToLocale,
  localeToLanguage,
  matchLanguage,
} from "../demo/sw/language.js";

// the languages of the recorded dataset
const AVAILABLE = [
  "ca-ES", "de-DE", "en-US", "es-ES", "fr-FR", "id-ID", "it-IT", "ja-JP",
  "ka-GE", "pt-BR", "ru-RU", "sv-SE", "uk-UA", "zh-CN", "zh-TW",
]; // prettier-ignore

test("locales and languages are converted both ways", () => {
  assert.equal(localeToLanguage("de_DE.UTF-8"), "de-DE");
  assert.equal(localeToLanguage("de_DE"), "de-DE");
  assert.equal(localeToLanguage("en"), "en");
  assert.equal(languageToLocale("de-DE"), "de_DE.UTF-8");
  assert.equal(languageToLocale("pt-br"), "pt_BR.UTF-8");
  assert.equal(languageToLocale("en"), "en.UTF-8");
});

test("an exact match wins, the case is ignored", () => {
  assert.equal(findLanguage("de-DE", AVAILABLE), "de-DE");
  assert.equal(findLanguage("DE-de", AVAILABLE), "de-DE");
  assert.equal(findLanguage("zh-TW", AVAILABLE), "zh-TW");
  assert.equal(findLanguage("zh_TW", AVAILABLE), "zh-TW");
});

test("the language part is used if there is no exact match", () => {
  assert.equal(findLanguage("pt-PT", AVAILABLE), "pt-BR");
  assert.equal(findLanguage("zh", AVAILABLE), "zh-CN");
  assert.equal(findLanguage("zh-HK", AVAILABLE), "zh-CN");
  assert.equal(findLanguage("en-GB", AVAILABLE), "en-US");
  assert.equal(findLanguage("de", AVAILABLE), "de-DE");
  assert.equal(findLanguage("de-AT", AVAILABLE), "de-DE");
});

test("an unknown language is not found", () => {
  assert.equal(findLanguage("xx-YY", AVAILABLE), undefined);
  assert.equal(findLanguage("", AVAILABLE), undefined);
});

test("the first available of the preferred languages is selected", () => {
  assert.equal(matchLanguage(["de-DE", "en-US"], AVAILABLE), "de-DE");
  // the first preference is not available, the second is
  assert.equal(matchLanguage(["xx", "pt-PT", "de"], AVAILABLE), "pt-BR");
  // the order of the preferences matters, not the order of the available languages
  assert.equal(matchLanguage(["sv", "ca"], AVAILABLE), "sv-SE");
  assert.equal(matchLanguage(["en-GB", "en"], AVAILABLE), "en-US");
});

test("English is the default if nothing matches", () => {
  assert.equal(matchLanguage([], AVAILABLE), "en-US");
  assert.equal(matchLanguage(["xx", "yy-ZZ"], AVAILABLE), "en-US");
  // no English available: the first available language
  assert.equal(matchLanguage(["xx"], ["de-DE", "fr-FR"]), "de-DE");
  assert.equal(matchLanguage(["xx"], []), "en-US");
});

test("the exact search does not fall back to another country", () => {
  assert.equal(findExactLanguage("de-DE", AVAILABLE), "de-DE");
  assert.equal(findExactLanguage("DE_de", AVAILABLE), "de-DE");
  assert.equal(findExactLanguage("de-AT", AVAILABLE), undefined);
  assert.equal(findExactLanguage("pt-PT", AVAILABLE), undefined);
  assert.equal(findExactLanguage("zh", AVAILABLE), undefined);
});
