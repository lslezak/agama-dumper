// The Service Worker of the Agama demo: it answers the requests of the Agama web UI to the REST API
// (/api/...) with the recorded responses, see SPECIFICATION.md section 6. The routing decisions are in
// routing.ts, this file only connects them to the browser: fetch events, messages, IndexedDB.
//
// The worker must not keep anything important in memory: browsers stop idle workers at any time.

import type { PageMessage, StateReply, WorkerMessage } from "../shared/messages.js";
import { DumpLoader } from "./data.js";
import { IdbStateStore } from "./idb.js";
import { localeToLanguage } from "./language.js";
import { handleRequest, isApiPath } from "./routing.js";
import type { DemoRequest, RouteDeps } from "./routing.js";
import { currentState, withLanguage } from "./state.js";
import type { DemoState } from "./state.js";

declare const self: ServiceWorkerGlobalScope;

// the build id is in the query of the worker URL (sw.js?v=...), the same id is used for the data
const buildId = new URL(self.location.href).searchParams.get("v") ?? "dev";
const loader = new DumpLoader(new URL("demo/data/", self.location.href), buildId);
const store = new IdbStateStore();

// The state: the saved language selection or the default from the browser. Nothing is saved until
// the user selects something.
async function getState(): Promise<DemoState> {
  const [index, stored] = await Promise.all([loader.index(), store.load()]);
  const dataset = index.find((d) => d.id === stored?.dataset) ?? index[0];

  return currentState({
    stored,
    dataset: dataset.id,
    preferred: self.navigator.languages,
    languages: dataset.languages,
  });
}

async function availableLanguages(): Promise<string[]> {
  const [index, state] = await Promise.all([loader.index(), getState()]);
  return (index.find((d) => d.id === state.dataset) ?? index[0]).languages;
}

// send a message to all pages (also to those which are not controlled yet)
async function broadcast(message: WorkerMessage) {
  const clients = await self.clients.matchAll({ includeUncontrolled: true, type: "window" });
  clients.forEach((client) => client.postMessage(message));
}

async function setLanguage(language: string) {
  await store.save(withLanguage(await getState(), language));
  await broadcast({ type: "language-changed", language });
}

const deps: RouteDeps = {
  getState,
  availableLanguages,
  setLanguage,
  loadDump: (dataset, language) => loader.load(dataset, language),
  ignored: (method, path) => void broadcast({ type: "ignored", method, path }),
  warn: (message) => console.warn(`[agama-demo] ${message}`),
  error: (message) => console.error(`[agama-demo] ${message}`),
};

// the body of a request as JSON, undefined if there is no body or it is not JSON
async function jsonBody(request: Request): Promise<unknown> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;

  try {
    return JSON.parse(await request.text());
  } catch {
    return undefined;
  }
}

async function respond(request: Request): Promise<Response> {
  const demoRequest: DemoRequest = {
    method: request.method,
    url: request.url,
    body: await jsonBody(request),
  };

  const response = await handleRequest(demoRequest, deps);
  if (!response) return fetch(request);

  // a response to HEAD has no body
  const body =
    response.json === undefined || request.method === "HEAD" ? null : JSON.stringify(response.json);
  return new Response(body, { status: response.status, headers: response.headers });
}

self.addEventListener("install", (event) => {
  // replace an older worker as soon as possible
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  // control the pages which are already open, so the first visit works without a reload
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // everything else (the web UI files, the recorded data, ...) goes to the network as usual
  if (url.origin !== self.location.origin || !isApiPath(url.pathname)) return;

  event.respondWith(
    respond(event.request).catch((error) => {
      console.error(`[agama-demo] ${event.request.method} ${url.pathname} failed:`, error);
      return new Response(JSON.stringify({ title: "Internal error", detail: String(error) }), {
        status: 500,
        headers: { "content-type": "application/problem+json" },
      });
    })
  );
});

async function stateReply(): Promise<StateReply> {
  const [state, languages] = await Promise.all([getState(), availableLanguages()]);
  return {
    dataset: state.dataset,
    language: localeToLanguage(state.locale),
    locale: state.locale,
    chosen: state.chosen,
    languages,
  };
}

self.addEventListener("message", (event) => {
  const message = event.data as PageMessage | undefined;

  switch (message?.type) {
    case "claim":
      event.waitUntil(self.clients.claim());
      break;
    case "get-state":
      event.waitUntil(stateReply().then((reply) => event.ports[0]?.postMessage(reply)));
      break;
    case "set-language":
      event.waitUntil(
        availableLanguages().then((languages) =>
          languages.includes(message.language)
            ? setLanguage(message.language)
            : console.warn(`[agama-demo] unknown language ${message.language}`)
        )
      );
      break;
  }
});
