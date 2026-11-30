import { localeToLanguage, findExactLanguage } from "./language.js";
import type { DemoState } from "./state.js";
import { defaultTransformers } from "./transformers.js";
import type { DemoResponse, Transformer } from "./transformers.js";

// The routing of the requests: it decides what the simulated Agama server answers (see
// SPECIFICATION.md, section 6.2). It is a plain function and all the effects (state, data, messages)
// are provided by the caller, so it can be tested without a browser.

// the recorded data of one dataset in one language
export interface DumpData {
  // dump.json: the language independent responses
  common: Record<string, unknown>;
  // dump-<language>.json: the translated responses
  localized: Record<string, unknown>;
}

export interface RouteDeps {
  getState(): Promise<DemoState>;
  // the languages available in the dataset of the current state
  availableLanguages(): Promise<string[]>;
  // the user selected a language ("de-DE"): store it and let the page know
  setLanguage(language: string): Promise<void>;
  loadDump(dataset: string, language: string): Promise<DumpData>;
  // a request which would change something was ignored
  ignored(method: string, path: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface DemoRequest {
  method: string;
  // the absolute URL of the request
  url: string;
  // the parsed JSON body, undefined if there is none or it is not JSON
  body?: unknown;
}

const JSON_HEADERS = { "content-type": "application/json" };
const PROBLEM_HEADERS = { "content-type": "application/problem+json" };
// marks the answers to the requests which were ignored
const IGNORED_HEADERS = { "x-agama-demo": "ignored" };

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const ok = (json?: unknown): DemoResponse => ({
  status: 200,
  headers: json === undefined ? {} : JSON_HEADERS,
  json,
});

function problem(status: number, title: string, detail: string): DemoResponse {
  return {
    status,
    headers: PROBLEM_HEADERS,
    json: { type: "about:blank", title, status, detail },
  };
}

// true if the request is for the Agama API (the paths the Service Worker handles)
export function isApiPath(pathname: string): boolean {
  return pathname.startsWith("/api/");
}

// the key of the recorded data: the path without the trailing slash, the same as the dumper uses
function dataKey(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
}

// Handles an API request. Resolves to undefined if it is not an API request.
export async function handleRequest(
  request: DemoRequest,
  deps: RouteDeps,
  transformers: Transformer[] = defaultTransformers
): Promise<DemoResponse | undefined> {
  const url = new URL(request.url);
  if (!isApiPath(url.pathname)) return undefined;

  const method = request.method.toUpperCase();
  const path = dataKey(url.pathname);

  const ignore = (): DemoResponse => {
    deps.ignored(method, path);
    return { status: 200, headers: IGNORED_HEADERS };
  };

  if (path === "/api/auth") return authResponse(method);

  if (path === "/api/action" && method === "POST") {
    return actionResponse(request.body, deps, ignore);
  }

  if (path === "/api/private/password_check" && method === "POST") {
    // no complaints about the password, the web UI only shows a warning if it gets one
    return ok({});
  }

  if (MUTATING.has(method)) return ignore();

  if (method !== "GET" && method !== "HEAD") {
    return problem(405, "Method not allowed", `${method} ${path} is not supported by the demo`);
  }

  if (path === "/api/private/solve_storage_model") {
    return solveStorageModel(url.searchParams.get("model"));
  }

  if (path === "/api/private/download_logs" || path === "/api/private/list_logs") {
    return problem(404, "Not found", "The logs are not available in the online demo");
  }

  return recordedResponse(method, path, deps, transformers);
}

// The visitor is always logged in. The login only works after a "logout", any password is accepted.
function authResponse(method: string): DemoResponse {
  switch (method) {
    case "POST":
      return ok({ token: "demo" });
    case "GET":
    case "HEAD":
    case "DELETE":
      return ok();
    default:
      return problem(405, "Method not allowed", `${method} /api/auth is not supported`);
  }
}

// POST /api/action: the language is the only thing which can be changed, everything else is ignored
async function actionResponse(
  body: unknown,
  deps: RouteDeps,
  ignore: () => DemoResponse
): Promise<DemoResponse> {
  const config = isObject(body) ? body.configureL10n : undefined;

  if (isObject(config) && typeof config.locale === "string") {
    const language = findExactLanguage(
      localeToLanguage(config.locale),
      await deps.availableLanguages()
    );
    // a language which is not available in the dataset is ignored, the keymap is ignored as well
    if (language) {
      await deps.setLanguage(language);
      return ok();
    }
  }

  return ignore();
}

// The "solved" storage model is the model from the request, nothing is calculated.
function solveStorageModel(model: string | null): DemoResponse {
  if (model === null) return problem(400, "Bad request", "The model parameter is missing");

  try {
    return ok(JSON.parse(model));
  } catch {
    return problem(400, "Bad request", "The model parameter is not a valid JSON");
  }
}

function has(object: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

// the response from the recorded data: the translated data of the current language first, then the
// language independent data
async function recordedResponse(
  method: string,
  path: string,
  deps: RouteDeps,
  transformers: Transformer[]
): Promise<DemoResponse> {
  const state = await deps.getState();

  let dump: DumpData;
  try {
    dump = await deps.loadDump(state.dataset, localeToLanguage(state.locale));
  } catch (error) {
    deps.error(`Cannot load the recorded data: ${error}`);
    return problem(503, "Service unavailable", `Cannot load the recorded data: ${error}`);
  }

  let value: unknown;
  if (has(dump.localized, path)) {
    value = dump.localized[path];
  } else if (has(dump.common, path)) {
    value = dump.common[path];
  } else {
    deps.warn(`No recorded response for ${method} ${path}`);
    return problem(404, "Not found", `There is no recorded response for ${path}`);
  }

  // the response was recorded as "not found" (e.g. there is no proposal yet)
  if (value === null) return problem(404, "Not found", `${path} not found`);

  const response = ok(value);
  return transformers.reduce((r, transform) => transform({ method, path, state }, r), response);
}
