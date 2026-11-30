// The script which starts the demo. It is inserted into the <head> of index.html (see the patch), runs
// synchronously before the Agama web UI and must not have any dependencies. See SPECIFICATION.md
// section 7.

import { emit, installWebSocketShim } from "./boot/websocket.js";
import { ensureServiceWorker } from "./boot/serviceworker.js";
import type { WorkerMessage } from "./shared/messages.js";

// 1. The fake WebSocket must be in place before the Agama code opens the connection.
installWebSocketShim(window as unknown as { WebSocket: typeof WebSocket });

// the build id is in the URL of this script (boot.js?v=...)
const script = document.currentScript as HTMLScriptElement | null;
const buildId = (script && new URL(script.src).searchParams.get("v")) || "dev";

// 2. The messages from the Service Worker
function onMessage(message: WorkerMessage) {
  if (message?.type === "language-changed") {
    // The real server sends these events after a language change, they make the web UI load all
    // the translated data again (the language itself is in the system information).
    emit(
      { type: "SystemChanged", scope: "l10n" },
      { type: "ProposalChanged", scope: "l10n" },
      { type: "IssuesChanged", scope: "l10n" }
    );
  }

  // the demo UI and the tests can listen to the messages
  window.dispatchEvent(new CustomEvent("agama-demo:message", { detail: message }));
}

// 3. The demo UI (the welcome dialog, the badge and the messages) is loaded after the Service Worker
// controls the page, it is a separate file so it does not delay the Agama UI. A page which is not
// controlled is reloaded, the UI is loaded after that.
function loadUi() {
  const base = script?.src || new URL("demo/boot.js", document.baseURI).toString();
  const version = encodeURIComponent(buildId);

  const style = document.createElement("link");
  style.rel = "stylesheet";
  style.href = new URL(`ui.css?v=${version}`, base).toString();

  const code = document.createElement("script");
  code.src = new URL(`ui.js?v=${version}`, base).toString();

  document.head.append(style, code);
}

// 4. The Service Worker must control the page
ensureServiceWorker(buildId, onMessage).then((controlled) => {
  if (!controlled) return;
  // the UI needs the <body>
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", loadUi);
  else loadUi();
});
