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

// the demo UI has its own root, it does not touch the root of the Agama UI
const host = document.createElement("div");
host.id = "agama-demo-root";
document.body.append(host);

createRoot(host).render(
  <App
    messages={selectMessages(navigator.languages)}
    flags={flags}
    limiter={new ToastLimiter(flags)}
  />
);
