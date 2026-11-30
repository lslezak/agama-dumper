import test from "node:test";
import assert from "node:assert/strict";
import {
  TERMINAL_MESSAGE,
  emit,
  installWebSocketShim,
  isDemoSocket,
  openSockets,
} from "../demo/boot/websocket.js";

// a stand-in for the browser WebSocket which records how it was created
class OriginalWebSocket {
  static created: Array<[string, unknown]> = [];
  constructor(
    public url: string,
    public protocols?: unknown
  ) {
    OriginalWebSocket.created.push([String(url), protocols]);
  }
}

const target = { WebSocket: OriginalWebSocket as unknown as typeof WebSocket };
const Original = installWebSocketShim(target);
const WS = target.WebSocket;

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

// a socket with the handlers like the Agama code sets them (right after the constructor)
function connect(url: string) {
  const socket = new WS(url);
  const log: string[] = [];
  const messages: any[] = [];
  socket.onopen = () => log.push("open");
  socket.onmessage = (event) => {
    log.push("message");
    messages.push(event.data);
  };
  socket.onclose = () => log.push("close");
  return { socket, log, messages };
}

test("the shim returns the original constructor and replaces it", () => {
  assert.equal(Original, OriginalWebSocket);
  assert.notEqual(WS, OriginalWebSocket);
});

test("only the two Agama URLs are handled by the demo", () => {
  assert.equal(isDemoSocket("wss://demo.example.com/api/ws"), true);
  assert.equal(isDemoSocket("ws://localhost:8080/demo/api/ws"), true);
  assert.equal(isDemoSocket("wss://demo.example.com/demo/api/terminal/ws"), true);
  assert.equal(isDemoSocket(new URL("wss://demo.example.com/api/ws")), true);
  assert.equal(isDemoSocket("wss://demo.example.com/api/ws/other"), false);
  assert.equal(isDemoSocket("wss://demo.example.com/socket"), false);
  assert.equal(isDemoSocket("not a url"), false);
});

test("other WebSockets are created by the original implementation", () => {
  const socket = new WS("wss://other.example.com/socket", ["chat"]);
  assert.ok(socket instanceof OriginalWebSocket);
  assert.deepEqual(OriginalWebSocket.created.at(-1), ["wss://other.example.com/socket", ["chat"]]);
});

test("the connection is opened after the constructor, the handlers set later are called", async () => {
  const { socket, log } = connect("wss://demo.example.com/api/ws");

  // like a browser: connecting, the handlers are not called yet
  assert.equal(socket.readyState, 0);
  assert.deepEqual(log, []);

  await tick();
  assert.equal(socket.readyState, 1);
  // the real server does not send anything when the connection opens
  assert.deepEqual(log, ["open"]);
  socket.close();
});

test("the constants are the same as in a browser", () => {
  assert.deepEqual([WS.CONNECTING, WS.OPEN, WS.CLOSING, WS.CLOSED], [0, 1, 2, 3]);
  const { socket } = connect("wss://demo.example.com/api/ws");
  assert.deepEqual([socket.CONNECTING, socket.OPEN, socket.CLOSING, socket.CLOSED], [0, 1, 2, 3]);
  socket.close();
});

test("the events are sent to the open event sockets as JSON in the given order", async () => {
  const one = connect("wss://demo.example.com/api/ws");
  const two = connect("wss://demo.example.com/api/ws");
  await tick();

  emit({ type: "SystemChanged", scope: "l10n" }, { type: "IssuesChanged", scope: "l10n" });
  assert.deepEqual(
    one.messages.map((m) => JSON.parse(m)),
    [
      { type: "SystemChanged", scope: "l10n" },
      { type: "IssuesChanged", scope: "l10n" },
    ]
  );
  assert.equal(JSON.stringify(two.messages), JSON.stringify(one.messages));

  one.socket.close();
  two.socket.close();
});

test("a socket which is still connecting or closed gets no events", async () => {
  const early = connect("wss://demo.example.com/api/ws");
  emit({ type: "SystemChanged", scope: "l10n" });
  assert.deepEqual(early.messages, []);

  await tick();
  early.socket.close();
  await tick();
  emit({ type: "SystemChanged", scope: "l10n" });
  assert.deepEqual(early.messages, []);
});

test("closing is asynchronous and calls onclose", async () => {
  const { socket, log } = connect("wss://demo.example.com/api/ws");
  await tick();

  socket.close();
  assert.equal(socket.readyState, 2);
  await tick();
  assert.equal(socket.readyState, 3);
  assert.deepEqual(log, ["open", "close"]);
  assert.equal(openSockets(), 0);

  // closing again does nothing
  socket.close();
  await tick();
  assert.deepEqual(log, ["open", "close"]);
});

test("the terminal shows a message and does not get the events", async () => {
  const { socket, messages, log } = connect("wss://demo.example.com/api/terminal/ws");
  socket.binaryType = "arraybuffer";
  await tick();

  assert.deepEqual(log, ["open", "message"]);
  assert.ok(messages[0] instanceof ArrayBuffer);
  assert.equal(new TextDecoder().decode(messages[0]), TERMINAL_MESSAGE);

  emit({ type: "SystemChanged", scope: "l10n" });
  assert.equal(messages.length, 1);

  // writing to the terminal is accepted and ignored
  socket.send(new TextEncoder().encode("ls\r"));
  socket.send(JSON.stringify({ type: "resize", cols: 80, rows: 24 }));
  socket.close();
});

test("addEventListener works as well as the on... handlers", async () => {
  const socket = new WS("wss://demo.example.com/api/ws");
  const seen: string[] = [];
  socket.addEventListener("open", () => seen.push("open"));
  socket.addEventListener("message", (event) => seen.push((event as MessageEvent).data));
  await tick();

  emit({ type: "ProposalChanged", scope: "l10n" });
  assert.deepEqual(seen, ["open", JSON.stringify({ type: "ProposalChanged", scope: "l10n" })]);
  socket.close();
});
