// The fake WebSocket. A Service Worker cannot intercept WebSockets, but the Agama web UI waits for
// the connection to /api/ws and gets all the live updates from it. This replaces window.WebSocket
// for the two Agama URLs; there is no server, so the "server" never sends anything by itself, the
// demo pushes the events (e.g. after a language change, see emit()). Any other WebSocket is passed
// to the original implementation.

type Constructor = new (url: string | URL, protocols?: string | string[]) => WebSocket;

const EVENTS_PATH = /\/api\/ws$/;
const TERMINAL_PATH = /\/api\/terminal\/ws$/;

export const TERMINAL_MESSAGE = "The terminal is not available in the online demo.\r\n";

// the fake sockets which are open, the events are sent to them
const sockets = new Set<FakeWebSocket>();

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;

  readonly url: string;
  readonly protocol = "";
  readonly extensions = "";
  readonly bufferedAmount = 0;
  binaryType: BinaryType = "blob";
  readyState: number = 0;

  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(url: string | URL) {
    super();
    this.url = new URL(String(url), "http://localhost").toString();

    // The handlers are set after the constructor returns, so the connection is opened later. The
    // state is CONNECTING until then, like in a real browser.
    setTimeout(() => this.open(), 0);
  }

  private open() {
    if (this.readyState !== FakeWebSocket.CONNECTING) return;

    this.readyState = FakeWebSocket.OPEN;
    sockets.add(this);
    this.fire("open", new Event("open"));

    if (TERMINAL_PATH.test(new URL(this.url).pathname)) {
      // the terminal shows the text, an ArrayBuffer is what the real terminal sends
      this.receive(new TextEncoder().encode(TERMINAL_MESSAGE).buffer);
    }
  }

  // deliver a message from the "server"
  receive(data: string | ArrayBuffer) {
    if (this.readyState === FakeWebSocket.OPEN)
      this.fire("message", new MessageEvent("message", { data }));
  }

  private fire(type: string, event: Event) {
    const handler = (this as any)[`on${type}`] as ((event: Event) => void) | null;
    handler?.call(this, event);
    this.dispatchEvent(event);
  }

  // nothing is sent anywhere
  send() {}

  close(code = 1000, reason = "") {
    if (this.readyState >= FakeWebSocket.CLOSING) return;

    this.readyState = FakeWebSocket.CLOSING;
    // like in a browser the socket is closed asynchronously
    setTimeout(() => {
      this.readyState = FakeWebSocket.CLOSED;
      sockets.delete(this);
      this.fire("close", new CloseEvent("close", { code, reason, wasClean: true }));
    }, 0);
  }
}

// The URLs which are handled by the fake sockets.
export function isDemoSocket(url: string | URL): boolean {
  let pathname: string;
  try {
    pathname = new URL(String(url), "http://localhost").pathname;
  } catch {
    return false;
  }
  return EVENTS_PATH.test(pathname) || TERMINAL_PATH.test(pathname);
}

// Replace the WebSocket of the global object. It returns the original constructor.
export function installWebSocketShim(target: { WebSocket: Constructor }): Constructor {
  const Original = target.WebSocket;

  // A constructor which returns an object uses that object, so the original (or the fake) socket is
  // the result of "new WebSocket(...)".
  function DemoWebSocket(url: string | URL, protocols?: string | string[]) {
    if (isDemoSocket(url)) return new FakeWebSocket(url);
    return new Original(url, protocols);
  }
  Object.assign(DemoWebSocket, {
    CONNECTING: 0,
    OPEN: 1,
    CLOSING: 2,
    CLOSED: 3,
    prototype: Original?.prototype,
  });

  target.WebSocket = DemoWebSocket as unknown as Constructor;
  return Original;
}

// Send events to all open Agama event sockets (not to the terminal), the same JSON messages as the
// Agama server sends, e.g. { type: "SystemChanged", scope: "l10n" }
export function emit(...events: Array<Record<string, unknown>>) {
  for (const socket of sockets) {
    if (EVENTS_PATH.test(new URL(socket.url).pathname)) {
      for (const event of events) socket.receive(JSON.stringify(event));
    }
  }
}

// the number of the open sockets, for the tests
export function openSockets(): number {
  return sockets.size;
}
