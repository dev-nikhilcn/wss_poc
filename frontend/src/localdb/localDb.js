// Main-thread side of dbWorker.js: each call returns a promise; long jobs report progress.

let worker = null;
let nextId = 1;
const pending = new Map();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL("./dbWorker.js", import.meta.url), { type: "module" });
    worker.onmessage = (event) => {
      const { id, ok, result, error, progress } = event.data;
      const call = pending.get(id);
      if (!call) {
        return;
      }
      if (progress) {
        call.onProgress?.(progress);
        return;
      }
      pending.delete(id);
      if (ok) {
        call.resolve(result);
      } else {
        call.reject(Object.assign(new Error(error.message), { code: error.code, status: error.status }));
      }
    };
    worker.onerror = (event) => {
      for (const call of pending.values()) {
        call.reject(new Error(event.message || "The local database could not start"));
      }
      pending.clear();
    };
  }
  return worker;
}

function call(op, args, onProgress) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject, onProgress });
    getWorker().postMessage({ id, op, args });
  });
}

export const isSupported = () => typeof Worker !== "undefined" && Boolean(navigator.storage?.getDirectory);

export const localDb = {
  list: () => call("list"),
  status: (locId) => call("status", { locId }),
  download: (locId, url, token, onProgress) => call("download", { locId, url, token }, onProgress),
  update: (locId, url, token, onProgress) => call("update", { locId, url, token }, onProgress),
  cancel: (locId) => call("cancel", { locId }),
  tables: (locId) => call("tables", { locId }),
  page: (args) => call("page", args),
  clear: (locId) => call("clear", { locId }),
  clearAll: () => call("clearAll"),
  storage: () => call("storage")
};
