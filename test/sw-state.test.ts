import test from "node:test";
import assert from "node:assert/strict";
import { currentState, withLanguage } from "../demo/sw/state.js";
import type { DemoState } from "../demo/sw/state.js";

const languages = ["de-DE", "en-US", "pt-BR"];
const input = { dataset: "tumbleweed", languages, preferred: ["pt-PT"] };

test("without a stored state the language comes from the browser", () => {
  assert.deepEqual(currentState({ ...input, stored: undefined }), {
    dataset: "tumbleweed",
    locale: "pt_BR.UTF-8",
    chosen: false,
  });
});

test("the default follows the browser while the user has not selected a language", () => {
  const stored: DemoState = { dataset: "tumbleweed", locale: "pt_BR.UTF-8", chosen: false };
  // the browser setting changed
  const state = currentState({ ...input, stored, preferred: ["de"] });
  assert.equal(state.locale, "de_DE.UTF-8");
  assert.equal(state.chosen, false);
});

test("the selected language wins over the browser language", () => {
  const stored: DemoState = { dataset: "tumbleweed", locale: "de_DE.UTF-8", chosen: true };
  const state = currentState({ ...input, stored, preferred: ["pt-BR"] });
  assert.deepEqual(state, stored);
});

test("a selected language which is not available any more is ignored", () => {
  const stored: DemoState = { dataset: "tumbleweed", locale: "fr_FR.UTF-8", chosen: true };
  const state = currentState({ ...input, stored });
  assert.equal(state.locale, "pt_BR.UTF-8");
  assert.equal(state.chosen, false);
});

test("selecting a language marks it as chosen and keeps the dataset", () => {
  const state = withLanguage({ dataset: "other", locale: "en_US.UTF-8", chosen: false }, "de-DE");
  assert.deepEqual(state, { dataset: "other", locale: "de_DE.UTF-8", chosen: true });
});

test("the stored dataset is kept when the language is the default", () => {
  const stored: DemoState = { dataset: "sles", locale: "en_US.UTF-8", chosen: false };
  assert.equal(currentState({ ...input, stored }).dataset, "sles");
});

test("a selected language is matched exactly, a similar one is not used", () => {
  // there is "pt-BR" but not "pt-PT", the selection is ignored and the default from the browser is used
  const stored: DemoState = { dataset: "tumbleweed", locale: "pt_PT.UTF-8", chosen: true };
  const state = currentState({ ...input, stored, preferred: ["de"] });
  assert.equal(state.locale, "de_DE.UTF-8");
  assert.equal(state.chosen, false);
});
