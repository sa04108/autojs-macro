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

function createMacroRepo(adapter, options) {
  if (!adapter) {
    throw new Error("createMacroRepo requires an adapter");
  }
  const opts = options || {};
  const macroDir = opts.macroDir || DEFAULT_MACRO_DIR;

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
    adapter.ensureDir(macroDir);
    adapter.writeFile(filePath, JSON.stringify(macro, null, 2));

    return {
      ok: true,
      id: safeId,
      path: filePath
    };
  }

  function get(id) {
    const filePath = getMacroFilePath(id);
    if (!adapter.exists(filePath)) {
      return null;
    }
    try {
      const raw = adapter.readFile(filePath);
      const parsed = JSON.parse(raw);
      const validation = schemas.validateMacroDefinition(parsed);
      return validation.valid ? parsed : null;
    } catch (err) {
      return null;
    }
  }

  function exists(id) {
    const filePath = getMacroFilePath(id);
    return Boolean(adapter.exists(filePath));
  }

  function list() {
    if (!adapter.listFiles) {
      return [];
    }
    let filesList = [];
    try {
      filesList = adapter.listFiles(macroDir) || [];
    } catch (err) {
      return [];
    }

    const macros = [];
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
          macros.push(parsed);
        }
      } catch (err) {
        // Safely skip corrupted JSON files
      }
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
    const filePath = getMacroFilePath(id);
    if (!adapter.exists(filePath)) {
      return false;
    }
    return Boolean(adapter.removeFile(filePath));
  }

  return {
    save: save,
    get: get,
    exists: exists,
    list: list,
    remove: remove,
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
