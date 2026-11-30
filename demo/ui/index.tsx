import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.js";
import { SessionFlags, ToastLimiter } from "./logic.js";
import { selectMessages } from "./messages.js";

// The entry point of the demo UI bundle, loaded by boot.js once the Service Worker controls the page.

function sessionStorageOrUndefined(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

const flags = new SessionFlags(sessionStorageOrUndefined());

// the names of the languages are the languages.json of Agama, it is in the root of the site
const languageNames: Promise<Record<string, string>> = fetch(
  new URL("languages.json", document.baseURI)
)
  .then((response) => response.json())
  .catch(() => ({}));

// the demo UI has its own root, it does not touch the root of the Agama UI
const host = document.createElement("div");
host.id = "agama-demo-root";
document.body.append(host);

createRoot(host).render(
  <App
    messages={selectMessages(navigator.languages)}
    worker={navigator.serviceWorker?.controller ?? null}
    flags={flags}
    limiter={new ToastLimiter(flags)}
    languageNames={languageNames}
  />
);
