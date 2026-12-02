import type { WorkerMessage } from "../shared/messages.js";

// Makes sure the Service Worker controls the page, see SPECIFICATION.md section 7.1.

// A reload is done at most once to get under the control of the worker, this flag (in
// sessionStorage, it is session only) prevents a reload loop when the worker cannot take control.
const RELOAD_FLAG = "agama-demo-reloaded";

const storage = {
  get: (key: string): boolean => {
    try {
      return sessionStorage.getItem(key) !== null;
    } catch {
      return false;
    }
  },
  set: (key: string) => {
    try {
      sessionStorage.setItem(key, "1");
    } catch {
      // storage is not available, nothing can be remembered
    }
  },
  remove: (key: string) => {
    try {
      sessionStorage.removeItem(key);
    } catch {
      // ignore
    }
  },
};

// A full screen message. It is used before the demo UI is available, so it is plain DOM with inline
// styles and no dependencies. The element is added to <html>, the <body> does not exist yet.
function overlay(id: string, title: string, text?: string): HTMLElement {
  document.getElementById(id)?.remove();

  const element = document.createElement("div");
  element.id = id;
  element.setAttribute("role", "status");
  element.style.cssText = [
    "position:fixed",
    "inset:0",
    "z-index:2147483647",
    "display:flex",
    "flex-direction:column",
    "align-items:center",
    "justify-content:center",
    "gap:0.75rem",
    "padding:2rem",
    "text-align:center",
    "font:16px/1.4 system-ui,sans-serif",
    "background:#fff",
    "color:#1a1a1a",
  ].join(";");

  const heading = document.createElement("strong");
  heading.textContent = title;
  heading.style.fontSize = "1.25rem";
  element.append(heading);

  if (text) {
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    paragraph.style.maxWidth = "40rem";
    element.append(paragraph);
  }

  document.documentElement.append(element);
  return element;
}

export const showCover = () => overlay("agama-demo-cover", "Preparing the demo…");

// The Agama UI starts while the page waits for the worker, its requests for /api would go to the
// web host (there is no backend). They are held back, never answered: the page is reloaded anyway.
function holdApiRequests() {
  const isApi = (url: string | URL) => {
    try {
      return new URL(url, document.baseURI).pathname.startsWith("/api/");
    } catch {
      return false;
    }
  };

  const originalFetch = window.fetch;
  window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
    const url = input instanceof Request ? input.url : input;
    if (isApi(url)) return new Promise<Response>(() => {});
    return originalFetch.call(this, input, init);
  };

  const held = new WeakSet<XMLHttpRequest>();
  const { open, send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    if (isApi(args[1] as string | URL)) held.add(this);
    return (open as (...a: unknown[]) => void).apply(this, args);
  };
  XMLHttpRequest.prototype.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
    if (held.has(this)) return;
    return send.call(this, body);
  };
}

export const showError = (title: string, text: string) => overlay("agama-demo-error", title, text);

// Registers the worker and, if the page is not controlled by the worker of this build yet, waits
// until it takes control and reloads the page. That happens on the first visit, after a hard reload
// (it bypasses the worker) and on the first visit after a new deployment.
// The messages from the worker are passed to the callback. Resolves to true if the page is
// controlled by the worker now, false if it is not (it is going to be reloaded, or it failed).
export async function ensureServiceWorker(
  buildId: string,
  onMessage: (m: WorkerMessage) => void
): Promise<boolean> {
  if (!("serviceWorker" in navigator)) {
    showError(
      "This demo needs Service Workers",
      "Your browser does not support them or they are disabled (for example in a private window). " +
        "The demo also needs a secure connection (https:// or localhost)."
    );
    return false;
  }

  const container = navigator.serviceWorker;
  container.addEventListener("message", (event) => onMessage(event.data as WorkerMessage));
  container.startMessages();

  const scriptUrl = new URL(`sw.js?v=${encodeURIComponent(buildId)}`, document.baseURI).toString();
  const controller = container.controller;
  // A worker of an older deployment answers with its own (old) data. The page loaded under it is
  // reloaded once the worker of this build takes over: waiting for the new worker without a reload
  // is not enough, the Agama UI may have asked the old one already.
  const outdated = !!controller && controller.scriptURL !== scriptUrl;
  const reloaded = storage.get(RELOAD_FLAG);
  // after one reload the page continues with any worker, even an old one (no reload loop)
  const ready = !!controller && (!outdated || reloaded);

  if (ready) {
    storage.remove(RELOAD_FLAG);
  } else {
    if (reloaded) {
      showError(
        "The demo could not be started",
        "The Service Worker did not take control of the page. Please reload the page."
      );
      return false;
    }

    showCover();
    holdApiRequests();
    // Only a page which was not ready at its start reloads: when a new version of the worker
    // replaces the old one in the middle of a session the page must stay as it is.
    container.addEventListener(
      "controllerchange",
      () => {
        storage.set(RELOAD_FLAG);
        location.reload();
      },
      { once: true }
    );
  }

  try {
    const registration = await container.register(scriptUrl);

    if (!ready) {
      // After a hard reload the worker is already active but does not control the page. A worker
      // which is just installed claims the pages by itself after activation. The newest worker is
      // asked: after a new deployment the active one is still the old worker.
      const worker = registration.installing ?? registration.waiting ?? registration.active;
      const claim = () => worker?.postMessage({ type: "claim" });
      if (worker?.state === "activated") claim();
      else worker?.addEventListener("statechange", () => worker.state === "activated" && claim());
    }
  } catch (error) {
    document.getElementById("agama-demo-cover")?.remove();
    showError("The demo could not be started", `The Service Worker failed to start: ${error}`);
    return false;
  }

  return ready;
}
