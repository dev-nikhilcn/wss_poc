// Local copy of each location's database, kept in the browser's private storage (OPFS).
// Runs in a module worker: SQLite's "opfs-sahpool" storage needs worker-only file handles,
// and needs no special server headers.
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Decompress, decompress } from "fzstd";

const POOL_NAME = "datalynkr-poc";
const META_TABLE = "_poc_local";
const BUNDLE_MAGIC = "TPCH";

let sqlite3 = null;
let pool = null;
const openDbs = new Map(); // locId → { name, db }
const jobs = new Map(); // locId → AbortController

class WorkerError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

// Started once: messages that arrive together all wait for the same start-up
// (a second install would fight the first for the storage's exclusive file handles).
let starting = null;

function ready() {
  if (!starting) {
    starting = (async () => {
      sqlite3 = await sqlite3InitModule({ print() {}, printErr() {} });
      pool = await sqlite3.installOpfsSAHPoolVfs({ name: POOL_NAME, initialCapacity: 6 });
    })();
    starting.catch(() => {
      starting = null;
    });
  }
  return starting;
}

// ---------- files and metadata ----------

const filePrefix = (locId) => `/loc-${locId}-`;

function filesFor(locId) {
  return pool.getFileNames().filter((name) => name.startsWith(filePrefix(locId)) && name.endsWith(".db"));
}

function readMeta(db) {
  const exists = db.selectValue(`SELECT count(*) FROM sqlite_master WHERE type='table' AND name='${META_TABLE}'`);
  if (!exists) {
    return null;
  }
  const meta = {};
  db.exec({
    sql: `SELECT key, value FROM ${META_TABLE}`,
    rowMode: "array",
    callback: ([key, value]) => {
      meta[key] = value;
    }
  });
  return meta;
}

function writeMeta(db, values) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${META_TABLE} (key TEXT PRIMARY KEY, value TEXT)`);
  for (const [key, value] of Object.entries(values)) {
    db.exec({ sql: `INSERT OR REPLACE INTO ${META_TABLE} (key, value) VALUES (?, ?)`, bind: [key, String(value)] });
  }
}

function closeLoc(locId) {
  const open = openDbs.get(locId);
  if (open) {
    open.db.close();
    openDbs.delete(locId);
  }
}

/** The location's complete local database (one with our metadata), or null. Leftovers are removed. */
function openLoc(locId) {
  const open = openDbs.get(locId);
  if (open) {
    return open;
  }
  const names = filesFor(locId).sort().reverse(); // newest first (the name holds the time)
  let chosen = null;
  for (const name of names) {
    if (!chosen) {
      try {
        const db = new pool.OpfsSAHPoolDb(name);
        if (readMeta(db)?.sync_version != null) {
          chosen = { name, db };
          continue;
        }
        db.close();
      } catch {
        // unreadable file: removed below
      }
    }
    if (!jobs.has(locId)) {
      // A download in progress may own a file that has no metadata yet.
      pool.unlink(name);
    }
  }
  if (chosen) {
    openDbs.set(locId, chosen);
  }
  return chosen;
}

function fileSize(db) {
  return Number(db.selectValue("PRAGMA page_count")) * Number(db.selectValue("PRAGMA page_size"));
}

function describe(locId) {
  const open = openLoc(locId);
  if (!open) {
    return { locId, exists: false };
  }
  const meta = readMeta(open.db);
  return {
    locId,
    exists: true,
    syncVersion: Number(meta.sync_version),
    schemaVersion: meta.schema_version != null && meta.schema_version !== "" ? Number(meta.schema_version) : null,
    downloadedAt: meta.downloaded_at || null,
    updatedAt: meta.updated_at || null,
    sizeBytes: fileSize(open.db)
  };
}

function listLocal() {
  const locIds = new Set();
  for (const name of pool.getFileNames()) {
    const match = /^\/loc-(\d+)-\d+\.db$/.exec(name);
    if (match) {
      locIds.add(Number(match[1]));
    }
  }
  return [...locIds].map(describe).filter((item) => item.exists);
}

// ---------- HTTP ----------

async function readError(response) {
  const body = await response.json().catch(() => ({}));
  const code = body.code || body.error || `HTTP_${response.status}`;
  const message = body.message || body.error || `Request failed (${response.status})`;
  return new WorkerError(String(code), String(message), { status: response.status, body });
}

function startJob(locId) {
  if (jobs.has(locId)) {
    throw new WorkerError("BUSY", "A download or update is already running for this location");
  }
  const controller = new AbortController();
  jobs.set(locId, controller);
  return controller;
}

// ---------- full download ----------

async function download({ locId, url, token }, progress) {
  const controller = startJob(locId);
  const name = `${filePrefix(locId)}${Date.now()}.db`;
  let imported = false;
  try {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    if (!response.ok) {
      throw await readError(response);
    }
    const sourceBytes = Number(response.headers.get("x-database-source-bytes")) || null;
    const reader = response.body.getReader();
    const queue = [];
    const decoder = new Decompress((block) => queue.push(block.slice()));
    let received = 0;
    let written = 0;
    let lastReport = 0;
    let finished = false;

    const report = (force) => {
      const now = Date.now();
      if (force || now - lastReport > 250) {
        lastReport = now;
        progress({ phase: "download", receivedBytes: received, writtenBytes: written, totalBytes: sourceBytes });
      }
    };

    // Pull model: the import asks for the next piece; network data is read only as fast as it is written.
    const nextChunk = async () => {
      while (queue.length === 0) {
        if (finished) {
          return undefined;
        }
        const { value, done } = await reader.read();
        if (done) {
          finished = true;
          decoder.push(new Uint8Array(0), true);
        } else {
          received += value.byteLength;
          decoder.push(value, false);
        }
      }
      const chunk = queue.shift();
      written += chunk.byteLength;
      report(false);
      return chunk;
    };

    await pool.reserveMinimumCapacity(pool.getFileCount() + 4);
    await pool.importDb(name, nextChunk);
    imported = true;
    report(true);

    progress({ phase: "finishing" });
    const db = new pool.OpfsSAHPoolDb(name);
    let syncVersion = 0;
    let schemaVersion = "";
    try {
      const hasSyncMeta = db.selectValue("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='sync_meta'");
      if (hasSyncMeta) {
        syncVersion = Number(db.selectValue("SELECT sync_version FROM sync_meta WHERE id = 1") ?? 0);
        schemaVersion = db.selectValue("SELECT sync_version FROM sync_meta WHERE id = 2") ?? "";
      }
      db.exec("PRAGMA journal_mode = DELETE");
      const now = new Date().toISOString();
      writeMeta(db, {
        sync_version: syncVersion,
        schema_version: schemaVersion,
        downloaded_at: now,
        updated_at: now,
        source_bytes: sourceBytes ?? ""
      });
    } catch (error) {
      db.close();
      throw error;
    }
    db.close();

    // The new copy is complete: it replaces the old one.
    closeLoc(locId);
    for (const old of filesFor(locId)) {
      if (old !== name) {
        pool.unlink(old);
      }
    }
    return describe(locId);
  } catch (error) {
    if (imported || pool.getFileNames().includes(name)) {
      try {
        pool.unlink(name);
      } catch {
        // already gone
      }
    }
    if (controller.signal.aborted) {
      throw new WorkerError("CANCELLED", "Download cancelled");
    }
    throw error;
  } finally {
    jobs.delete(locId);
  }
}

// ---------- update (patches) ----------

/** Bundle layout (reference ui-sync-bundle.service.js): "TPCH", uint32 BE manifest length, manifest JSON, patch blobs. */
function parseBundle(bytes) {
  if (bytes.length < 8 || new TextDecoder().decode(bytes.subarray(0, 4)) !== BUNDLE_MAGIC) {
    throw new WorkerError("BAD_BUNDLE", "The update is not in the expected format");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const manifestLength = view.getUint32(4, false);
  const manifest = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + manifestLength)));
  let offset = 8 + manifestLength;
  const patches = (manifest.patches || []).map((patch) => {
    const blob = bytes.subarray(offset, offset + patch.byteSize);
    offset += patch.byteSize;
    return { ...patch, blob };
  });
  if (offset !== bytes.length || patches.some((patch) => patch.blob.length !== patch.byteSize)) {
    throw new WorkerError("BAD_BUNDLE", "The update's patch sizes do not match its contents");
  }
  return { manifest, patches };
}

function applyPatches(db, patches) {
  const { capi, wasm } = sqlite3;
  const conflicts = { data: 0, notFound: 0, conflict: 0, constraint: 0 };
  // Same row changed on both sides → take the agent's row; row already gone → skip that change.
  const onConflict = (_ctx, kind) => {
    if (kind === capi.SQLITE_CHANGESET_DATA) {
      conflicts.data += 1;
      return capi.SQLITE_CHANGESET_REPLACE;
    }
    if (kind === capi.SQLITE_CHANGESET_CONFLICT) {
      conflicts.conflict += 1;
      return capi.SQLITE_CHANGESET_REPLACE;
    }
    if (kind === capi.SQLITE_CHANGESET_NOTFOUND) {
      conflicts.notFound += 1;
      return capi.SQLITE_CHANGESET_OMIT;
    }
    conflicts.constraint += 1;
    return capi.SQLITE_CHANGESET_ABORT;
  };

  for (const patch of patches) {
    if (patch.blob.length === 0) {
      continue;
    }
    const pointer = wasm.allocFromTypedArray(patch.blob);
    try {
      const rc = capi.sqlite3changeset_apply(db.pointer, patch.blob.length, pointer, 0, onConflict, 0);
      if (rc !== 0) {
        throw new WorkerError("PATCH_FAILED", `Patch v${patch.syncVersion} could not be applied (${capi.sqlite3_js_rc_str(rc)})`);
      }
    } finally {
      wasm.dealloc(pointer);
    }
  }
  return conflicts;
}

async function update({ locId, url, token }, progress) {
  const open = openLoc(locId);
  if (!open) {
    throw new WorkerError("NO_LOCAL_DB", "Download the database first");
  }
  const controller = startJob(locId);
  const startVersion = Number(readMeta(open.db).sync_version);
  const totals = { patches: 0, bytes: 0, conflicts: { data: 0, notFound: 0, conflict: 0, constraint: 0 } };
  try {
    for (let round = 1; ; round += 1) {
      const meta = readMeta(open.db);
      const since = Number(meta.sync_version);
      progress({ phase: "update", round, since });
      const response = await fetch(`${url}?since=${since}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal
      });

      const contentType = response.headers.get("content-type") || "";
      if (response.status === 409) {
        const body = await response.json().catch(() => ({}));
        if (body.recommendFullDownload) {
          return { result: "fullDownloadNeeded", reason: body.fullDownloadReason || null, fromVersion: startVersion, toVersion: since, agentVersion: body.syncVersion ?? null, ...totals };
        }
        throw new WorkerError(body.error || "SYNC_IN_PROGRESS", body.message || "The agent is busy. Try again shortly.", { status: 409 });
      }
      if (!response.ok) {
        throw await readError(response);
      }
      if (contentType.includes("application/json")) {
        const body = await response.json();
        return { result: totals.patches ? "updated" : "upToDate", fromVersion: startVersion, toVersion: since, agentVersion: body.syncVersion ?? since, ...totals };
      }

      const compressed = new Uint8Array(await response.arrayBuffer());
      const { manifest, patches } = parseBundle(decompress(compressed));
      if (Number(manifest.since) !== since) {
        throw new WorkerError("BAD_BUNDLE", `The update starts at v${manifest.since}, but this copy is at v${since}`);
      }
      if (meta.schema_version !== "" && manifest.schemaVersion != null && String(manifest.schemaVersion) !== String(meta.schema_version)) {
        return { result: "fullDownloadNeeded", reason: "SCHEMA_CHANGED", fromVersion: startVersion, toVersion: since, agentVersion: manifest.latestSyncVersion ?? manifest.syncVersion, ...totals };
      }

      // All patches of a reply and the new version are saved together, or not at all.
      open.db.exec("BEGIN IMMEDIATE");
      try {
        const conflicts = applyPatches(open.db, patches);
        writeMeta(open.db, { sync_version: manifest.syncVersion, updated_at: new Date().toISOString() });
        open.db.exec("COMMIT");
        for (const key of Object.keys(conflicts)) {
          totals.conflicts[key] += conflicts[key];
        }
      } catch (error) {
        open.db.exec("ROLLBACK");
        throw error;
      }
      totals.patches += patches.length;
      totals.bytes += compressed.length;
      progress({ phase: "update", round, since: manifest.syncVersion, patches: totals.patches });

      if (!manifest.hasMore) {
        return { result: "updated", fromVersion: startVersion, toVersion: Number(manifest.syncVersion), agentVersion: Number(manifest.syncVersion), ...totals };
      }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      throw new WorkerError("CANCELLED", "Update cancelled");
    }
    throw error;
  } finally {
    jobs.delete(locId);
  }
}

// ---------- viewer ----------

const quoteId = (name) => `"${String(name).replace(/"/g, '""')}"`;

function tables(locId) {
  const open = openLoc(locId);
  if (!open) {
    throw new WorkerError("NO_LOCAL_DB", "No local database for this location");
  }
  const list = open.db.selectObjects(
    `SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' AND name <> '${META_TABLE}' ORDER BY name`
  );
  return list.map((item) => ({ ...item, rowCount: Number(open.db.selectValue(`SELECT count(*) FROM ${quoteId(item.name)}`)) }));
}

function page({ locId, table, offset, limit, orderBy, desc }) {
  const open = openLoc(locId);
  if (!open) {
    throw new WorkerError("NO_LOCAL_DB", "No local database for this location");
  }
  const known = open.db.selectValue(
    "SELECT count(*) FROM sqlite_master WHERE type IN ('table','view') AND name = ?",
    [table]
  );
  if (!known || table === META_TABLE) {
    throw new WorkerError("NO_TABLE", `Table ${table} not found`);
  }
  const columns = open.db.selectObjects(`PRAGMA table_info(${quoteId(table)})`).map((column) => column.name);
  const order = orderBy && columns.includes(orderBy) ? ` ORDER BY ${quoteId(orderBy)} ${desc ? "DESC" : "ASC"}` : "";
  const size = Math.min(Math.max(Number(limit) || 50, 1), 500);
  const start = Math.max(Number(offset) || 0, 0);
  const rows = open.db.selectArrays(`SELECT * FROM ${quoteId(table)}${order} LIMIT ? OFFSET ?`, [size, start]).map((row) =>
    row.map((value) => (value instanceof Uint8Array ? { blob: value.length } : value))
  );
  const total = Number(open.db.selectValue(`SELECT count(*) FROM ${quoteId(table)}`));
  return { table, columns, rows, total, offset: start, limit: size };
}

// ---------- clear ----------

function clearLoc(locId) {
  if (jobs.has(locId)) {
    throw new WorkerError("BUSY", "Wait for the download or update to finish, or cancel it");
  }
  closeLoc(locId);
  for (const name of filesFor(locId)) {
    pool.unlink(name);
  }
  return { locId, exists: false };
}

async function clearAll() {
  if (jobs.size) {
    throw new WorkerError("BUSY", "Wait for downloads and updates to finish, or cancel them");
  }
  for (const locId of [...openDbs.keys()]) {
    closeLoc(locId);
  }
  await pool.wipeFiles();
  return { cleared: true };
}

function storageEstimate() {
  return navigator.storage?.estimate ? navigator.storage.estimate() : null;
}

// ---------- messages ----------

const handlers = {
  list: () => listLocal(),
  status: ({ locId }) => describe(locId),
  download: (args, progress) => download(args, progress),
  update: (args, progress) => update(args, progress),
  cancel: ({ locId }) => {
    jobs.get(locId)?.abort();
    return { cancelled: jobs.has(locId) };
  },
  tables: ({ locId }) => tables(locId),
  page: (args) => page(args),
  clear: ({ locId }) => clearLoc(locId),
  clearAll: () => clearAll(),
  storage: () => storageEstimate()
};

self.onmessage = async (event) => {
  const { id, op, args } = event.data;
  const progress = (data) => self.postMessage({ id, progress: data });
  try {
    await ready();
    const handler = handlers[op];
    if (!handler) {
      throw new WorkerError("BAD_OP", `Unknown operation ${op}`);
    }
    const result = await handler(args || {}, progress);
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: { code: error.code || "ERROR", message: error.message || String(error), status: error.status || null }
    });
  }
};
