import type { DemoState, StateStore } from "./state.js";

// The state store in IndexedDB: one database with one object store and one record. A tiny helper
// instead of a library, the worker has no dependencies.
const DB_NAME = "agama-demo";
const STORE = "state";
const KEY = "state";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export class IdbStateStore implements StateStore {
  async load(): Promise<DemoState | undefined> {
    const db = await open();
    try {
      return await request(db.transaction(STORE).objectStore(STORE).get(KEY));
    } finally {
      db.close();
    }
  }

  async save(state: DemoState): Promise<void> {
    const db = await open();
    try {
      await request(db.transaction(STORE, "readwrite").objectStore(STORE).put(state, KEY));
    } finally {
      db.close();
    }
  }
}
