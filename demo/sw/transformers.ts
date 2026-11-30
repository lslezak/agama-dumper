import type { DemoState } from "./state.js";

// The response of the simulated server, the body is JSON (undefined = no body).
export interface DemoResponse {
  status: number;
  headers: Record<string, string>;
  json?: unknown;
}

export interface TransformContext {
  method: string;
  // the API path without query and trailing slash, e.g. "/api/system"
  path: string;
  state: DemoState;
}

// A transformer changes a response found in the recorded data depending on the state. This is the
// place to extend when the simulated server should react to the state, e.g. to simulate the
// installation progress later.
export type Transformer = (context: TransformContext, response: DemoResponse) => DemoResponse;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// The language independent responses are recorded in a single language, but they contain the
// locale. Replace it by the current one, otherwise it would be wrong after switching the language.
const LOCALE_PATHS = new Set(["/api/config", "/api/extended_config"]);

export const localeTransformer: Transformer = ({ path, state }, response) => {
  const json = response.json;
  if (!LOCALE_PATHS.has(path) || !isObject(json) || !isObject(json.l10n)) return response;
  if (typeof json.l10n.locale !== "string") return response;

  return { ...response, json: { ...json, l10n: { ...json.l10n, locale: state.locale } } };
};

export const defaultTransformers: Transformer[] = [localeTransformer];
