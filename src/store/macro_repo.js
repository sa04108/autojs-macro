"use strict";

/**
 * Local Macro Template Repository (CRUD)
 * - Uses only adapter file APIs (no Node.js fs).
 * - Rejects path-traversal IDs (../, /, \).
 * - Validates macros against schemas.validateMacroDefinition before saving.
 * - Safely skips corrupted JSON files when listing.
 */

const schemas = require("../ai/schemas");

const DEFAULT_MACRO_DIR = "macros";

function sanitizeMacroId(id) {
  if (typeof id !== "string" || !id.trim()) {
    const err = new Error("Macro ID must be a non-empty string");
    err.code = "INVALID_MACRO_ID";
    throw err;
  }
  const trimmed = id.trim();
  if (
    trimmed.indexOf("..") !== -1 ||
    trimmed.indexOf("/") !== -1 ||
    trimmed.indexOf("\\") !== -1 ||
    trimmed.indexOf("\0") !== -1 ||
    !/^[a-zA-Z0-9_-]{1,80}$/.test(trimmed)
  ) {
    const err2 = new Error(`Invalid or unsafe macro ID: "${trimmed}"`);
    err2.code = "INVALID_MACRO_ID";
    throw err2;
  }
  return trimmed;
}

function joinPath(dir, fileName) {
  const cleanDir = String(dir || DEFAULT_MACRO_DIR).replace(/\/+$/, "");
  return `${cleanDir}/${fileName}`;
}

const STORAGE_INDEX_KEY = "__ids__";
const STORAGE_ITEM_PREFIX = "item:";

function createMacroRepo(adapter, options) {
  if (!adapter) {
    throw new Error("createMacroRepo requires an adapter");
  }
  const opts = options || {};
  const macroDir = opts.macroDir || DEFAULT_MACRO_DIR;
  const storageName = opts.storageName || `autojs_macro_store:${String(macroDir)}`;
  let storage = null;
  if (typeof adapter.createStorage === "function") {
    try {
      storage = adapter.createStorage(storageName);
    } catch (err) {
      storage = null;
    }
  }

  function readStorageIds() {
    if (!storage || typeof storage.get !== "function") {
      return [];
    }
    try {
      const raw = storage.get(STORAGE_INDEX_KEY, "[]");
      const parsed = typeof raw === "string" ? JSON.parse(raw || "[]") : Array.isArray(raw) ? raw : [];
      if (!Array.isArray(parsed)) {
        return [];
      }
      const clean = [];
      const seen = {};
      for (let i = 0; i < parsed.length; i += 1) {
        const idStr = String(parsed[i] || "").trim();
        if (idStr && !seen[idStr]) {
          seen[idStr] = true;
          clean.push(idStr);
        }
      }
      return clean;
    } catch (err) {
      return [];
    }
  }

  function writeStorageIds(ids) {
    if (!storage || typeof storage.put !== "function") {
      return false;
    }
    try {
      storage.put(STORAGE_INDEX_KEY, JSON.stringify(ids));
      return true;
    } catch (err) {
      return false;
    }
  }

  function saveToStorage(safeId, jsonStr) {
    if (!storage || typeof storage.put !== "function") {
      return false;
    }
    try {
      storage.put(STORAGE_ITEM_PREFIX + safeId, String(jsonStr));
      const ids = readStorageIds();
      if (ids.indexOf(safeId) === -1) {
        ids.push(safeId);
        writeStorageIds(ids);
      }
      return true;
    } catch (err) {
      return false;
    }
  }

  function readFromStorage(safeId) {
    if (!storage || typeof storage.get !== "function") {
      return null;
    }
    try {
      const raw = storage.get(STORAGE_ITEM_PREFIX + safeId, "");
      if (raw === undefined || raw === null || raw === "") {
        return null;
      }
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      const validation = schemas.validateMacroDefinition(parsed);
      return validation.valid ? parsed : null;
    } catch (err) {
      return null;
    }
  }

  function removeFromStorage(safeId) {
    if (!storage) {
      return false;
    }
    let existed = false;
    try {
      if (typeof storage.contains === "function") {
        existed = Boolean(storage.contains(STORAGE_ITEM_PREFIX + safeId));
      } else if (typeof storage.get === "function") {
        existed = Boolean(storage.get(STORAGE_ITEM_PREFIX + safeId, ""));
      }
      if (typeof storage.remove === "function") {
        storage.remove(STORAGE_ITEM_PREFIX + safeId);
      }
      const ids = readStorageIds();
      const next = [];
      for (let i = 0; i < ids.length; i += 1) {
        if (ids[i] !== safeId) {
          next.push(ids[i]);
        } else {
          existed = true;
        }
      }
      writeStorageIds(next);
      return existed;
    } catch (err) {
      return false;
    }
  }

  function getMacroFilePath(id) {
    const safeId = sanitizeMacroId(id);
    return joinPath(macroDir, `${safeId}.json`);
  }

  function save(macro) {
    const validation = schemas.validateMacroDefinition(macro);
    if (!validation.valid) {
      const err = new Error(`Invalid macro definition: ${validation.errors.join("; ")}`);
      err.code = "INVALID_MACRO";
      err.errors = validation.errors;
      throw err;
    }

    const safeId = sanitizeMacroId(macro.id);
    const filePath = joinPath(macroDir, `${safeId}.json`);
    const jsonStr = JSON.stringify(macro, null, 2);

    let fileSaved = false;
    if (typeof adapter.writeFile === "function") {
      try {
        if (typeof adapter.ensureDir === "function") {
          adapter.ensureDir(macroDir);
        }
        fileSaved = Boolean(adapter.writeFile(filePath, jsonStr));
      } catch (fileErr) {
        fileSaved = false;
      }
    }

    const storageSaved = saveToStorage(safeId, JSON.stringify(macro));
    if (!fileSaved && !storageSaved) {
      const saveErr = new Error("Failed to persist macro to file or storage");
      saveErr.code = "MACRO_SAVE_FAILED";
      throw saveErr;
    }

    return {
      ok: true,
      id: safeId,
      path: filePath,
      persistedToFile: fileSaved,
      persistedToStorage: storageSaved
    };
  }

  function get(id) {
    const safeId = sanitizeMacroId(id);
    const filePath = joinPath(macroDir, `${safeId}.json`);
    try {
      if (typeof adapter.exists === "function" && adapter.exists(filePath)) {
        const raw = adapter.readFile(filePath);
        const parsed = JSON.parse(raw);
        const validation = schemas.validateMacroDefinition(parsed);
        if (validation.valid) {
          return parsed;
        }
      }
    } catch (err) {
      // Fall back to storage mirror below
    }
    return readFromStorage(safeId);
  }

  function exists(id) {
    const safeId = sanitizeMacroId(id);
    const filePath = joinPath(macroDir, `${safeId}.json`);
    try {
      if (typeof adapter.exists === "function" && adapter.exists(filePath)) {
        return true;
      }
    } catch (err) {
      // Fall back to storage check
    }
    return Boolean(readFromStorage(safeId));
  }

  function list() {
    const byId = {};

    if (adapter.listFiles) {
      let filesList = [];
      try {
        filesList = adapter.listFiles(macroDir) || [];
      } catch (err) {
        filesList = [];
      }

      for (let i = 0; i < filesList.length; i += 1) {
        const name = String(filesList[i] || "");
        if (!name || name.slice(-5).toLowerCase() !== ".json") {
          continue;
        }
        const filePath =
          name.indexOf("/") !== -1 ? name : joinPath(macroDir, name);
        try {
          const raw = adapter.readFile(filePath);
          const parsed = JSON.parse(raw);
          const validation = schemas.validateMacroDefinition(parsed);
          if (validation.valid) {
            byId[String(parsed.id)] = parsed;
          }
        } catch (err2) {
          // Safely skip corrupted JSON files
        }
      }
    }

    const storedIds = readStorageIds();
    for (let j = 0; j < storedIds.length; j += 1) {
      const sid = storedIds[j];
      if (!byId[sid]) {
        const fromStore = readFromStorage(sid);
        if (fromStore) {
          byId[String(fromStore.id)] = fromStore;
        }
      }
    }

    const keys = Object.keys(byId);
    const macros = [];
    for (let k = 0; k < keys.length; k += 1) {
      macros.push(byId[keys[k]]);
    }

    macros.sort(function (a, b) {
      const ta = a.createdAt ? String(a.createdAt) : "";
      const tb = b.createdAt ? String(b.createdAt) : "";
      if (tb !== ta) {
        return tb < ta ? -1 : 1;
      }
      return String(a.name || "").localeCompare(String(b.name || ""));
    });

    return macros;
  }

  function remove(id) {
    const safeId = sanitizeMacroId(id);
    const filePath = joinPath(macroDir, `${safeId}.json`);
    let fileRemoved = false;
    try {
      if (typeof adapter.exists === "function" && adapter.exists(filePath)) {
        fileRemoved = Boolean(adapter.removeFile(filePath));
      }
    } catch (err) {
      fileRemoved = false;
    }
    const storageRemoved = removeFromStorage(safeId);
    return Boolean(fileRemoved || storageRemoved);
  }

  function buildDuplicateName(sourceName, existingMacros) {
    const raw = String(sourceName || "매크로").trim() || "매크로";
    const stem = raw.replace(/\s*\(복사본(?:\s+\d+)?\)$/, "").trim() || raw;
    const used = {};
    const listArr = Array.isArray(existingMacros) ? existingMacros : [];
    for (let i = 0; i < listArr.length; i += 1) {
      const m = listArr[i];
      if (m && m.name) {
        used[String(m.name).trim()] = true;
      }
    }
    const firstCandidate = `${stem} (복사본)`;
    if (!used[firstCandidate]) {
      return firstCandidate;
    }
    let seq = 2;
    while (used[`${stem} (복사본 ${seq})`]) {
      seq += 1;
    }
    return `${stem} (복사본 ${seq})`;
  }

  function buildDuplicateId(sourceId, nowMs) {
    const cleanBase = String(sourceId || "macro")
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .replace(/_copy_\d+(?:_\d+)?$/, "")
      .slice(0, 48) || "macro";
    const ts = typeof nowMs === "number" && isFinite(nowMs) ? Math.floor(nowMs) : Date.now();
    let candidate = `${cleanBase}_copy_${ts}`.slice(0, 80);
    let seq = 2;
    while (exists(candidate)) {
      const suffix = `_${seq}`;
      candidate = `${cleanBase}_copy_${ts}`.slice(0, 80 - suffix.length) + suffix;
      seq += 1;
    }
    return sanitizeMacroId(candidate);
  }

  function duplicate(id, duplicateOptions) {
    const source = get(id);
    if (!source) {
      return null;
    }
    const dupOpts = duplicateOptions && typeof duplicateOptions === "object" ? duplicateOptions : {};
    const nowMs =
      typeof dupOpts.nowMs === "number" && isFinite(dupOpts.nowMs)
        ? dupOpts.nowMs
        : typeof adapter.now === "function"
          ? adapter.now()
          : Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cloned = JSON.parse(JSON.stringify(source));
    cloned.id = buildDuplicateId(source.id, nowMs);
    cloned.name =
      typeof dupOpts.name === "string" && dupOpts.name.trim()
        ? dupOpts.name.trim()
        : buildDuplicateName(source.name || source.id, list());
    cloned.createdAt = nowIso;
    cloned.updatedAt = nowIso;
    if (cloned.runCount !== undefined) {
      cloned.runCount = 0;
    }
    if (cloned.lastRunAt !== undefined) {
      delete cloned.lastRunAt;
    }
    if (cloned.lastStatus !== undefined) {
      delete cloned.lastStatus;
    }
    save(cloned);
    return cloned;
  }

  return {
    save: save,
    get: get,
    exists: exists,
    list: list,
    remove: remove,
    duplicate: duplicate,
    getMacroDir: function () {
      return macroDir;
    }
  };
}

module.exports = {
  DEFAULT_MACRO_DIR: DEFAULT_MACRO_DIR,
  sanitizeMacroId: sanitizeMacroId,
  createMacroRepo: createMacroRepo
};
