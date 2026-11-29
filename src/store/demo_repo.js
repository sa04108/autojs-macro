"use strict";

/**
 * Local Demonstration Repository (CRUD + Package/Goal Matching)
 * - Uses only adapter file APIs (no Node.js fs).
 * - Rejects path-traversal IDs (../, /, \).
 * - Validates demonstrations against demo_schema.validateDemonstration before saving.
 * - Safely skips corrupted JSON files when listing.
 */

const demoSchema = require("../recorder/demo_schema");

const DEFAULT_DEMO_DIR = "demos";

function sanitizeDemoId(id) {
  if (typeof id !== "string" || !id.trim()) {
    const err = new Error("Demo ID must be a non-empty string");
    err.code = "INVALID_DEMO_ID";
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
    const err2 = new Error(`Invalid or unsafe demo ID: "${trimmed}"`);
    err2.code = "INVALID_DEMO_ID";
    throw err2;
  }
  return trimmed;
}

function joinPath(dir, fileName) {
  const cleanDir = String(dir || DEFAULT_DEMO_DIR).replace(/\/+$/, "");
  return `${cleanDir}/${fileName}`;
}

function normalizePkg(pkg) {
  return String(pkg || "").trim().toLowerCase();
}

function tokenizeText(text) {
  const raw = String(text || "").toLowerCase();
  if (!raw.trim()) {
    return [];
  }
  const parts = raw.split(/[^a-z0-9가-힣]+/);
  const seen = {};
  const tokens = [];
  for (let i = 0; i < parts.length; i += 1) {
    const t = parts[i].trim();
    if (t.length >= 2 && !seen[t]) {
      seen[t] = true;
      tokens.push(t);
    }
  }
  return tokens;
}

function demoMatchesPackage(demo, normalizedPkg) {
  if (!demo || !normalizedPkg) {
    return false;
  }
  if (normalizePkg(demo.targetPackage) === normalizedPkg) {
    return true;
  }
  if (Array.isArray(demo.packages)) {
    for (let i = 0; i < demo.packages.length; i += 1) {
      if (normalizePkg(demo.packages[i]) === normalizedPkg) {
        return true;
      }
    }
  }
  if (Array.isArray(demo.steps)) {
    for (let j = 0; j < demo.steps.length; j += 1) {
      if (demo.steps[j] && normalizePkg(demo.steps[j].packageName) === normalizedPkg) {
        return true;
      }
    }
  }
  return false;
}

function scoreDemoRelevance(demo, goalTokens) {
  if (!demo || !Array.isArray(goalTokens) || goalTokens.length === 0) {
    return 0;
  }

  const titleLower = String(demo.title || "").toLowerCase();
  const noteLower = String(demo.userNote || "").toLowerCase();
  const anchorChunks = [];

  if (Array.isArray(demo.steps)) {
    for (let i = 0; i < demo.steps.length; i += 1) {
      const s = demo.steps[i];
      if (!s) {
        continue;
      }
      if (Array.isArray(s.screenAnchors)) {
        for (let a = 0; a < s.screenAnchors.length; a += 1) {
          anchorChunks.push(String(s.screenAnchors[a] || "").toLowerCase());
        }
      }
      if (s.targetSnapshot && s.targetSnapshot.text) {
        anchorChunks.push(String(s.targetSnapshot.text).toLowerCase());
      }
    }
  }
  const anchorsText = anchorChunks.join(" ");

  let score = 0;
  for (let k = 0; k < goalTokens.length; k += 1) {
    const token = goalTokens[k];
    if (titleLower.indexOf(token) !== -1) {
      score += 3;
    }
    if (noteLower.indexOf(token) !== -1) {
      score += 2;
    }
    if (anchorsText.indexOf(token) !== -1) {
      score += 1;
    }
  }
  return score;
}

function createDemoRepo(adapter, options) {
  if (!adapter) {
    throw new Error("createDemoRepo requires an adapter");
  }
  const opts = options || {};
  const demoDir = opts.demoDir || DEFAULT_DEMO_DIR;

  function getDemoFilePath(id) {
    const safeId = sanitizeDemoId(id);
    return joinPath(demoDir, `${safeId}.json`);
  }

  function save(demo) {
    const validation = demoSchema.validateDemonstration(demo);
    if (!validation.valid) {
      const err = new Error(`Invalid demonstration: ${validation.errors.join("; ")}`);
      err.code = "INVALID_DEMO";
      err.errors = validation.errors;
      throw err;
    }

    const safeId = sanitizeDemoId(demo.id);
    const filePath = joinPath(demoDir, `${safeId}.json`);
    adapter.ensureDir(demoDir);
    adapter.writeFile(filePath, JSON.stringify(demo, null, 2));

    return {
      ok: true,
      id: safeId,
      path: filePath
    };
  }

  function get(id) {
    const filePath = getDemoFilePath(id);
    if (!adapter.exists(filePath)) {
      return null;
    }
    try {
      const raw = adapter.readFile(filePath);
      const parsed = JSON.parse(raw);
      const validation = demoSchema.validateDemonstration(parsed);
      return validation.valid ? parsed : null;
    } catch (err) {
      return null;
    }
  }

  function exists(id) {
    const filePath = getDemoFilePath(id);
    return Boolean(adapter.exists(filePath));
  }

  function list() {
    if (!adapter.listFiles) {
      return [];
    }
    let filesList = [];
    try {
      filesList = adapter.listFiles(demoDir) || [];
    } catch (err) {
      return [];
    }

    const demos = [];
    for (let i = 0; i < filesList.length; i += 1) {
      const name = String(filesList[i] || "");
      if (!name || name.slice(-5).toLowerCase() !== ".json") {
        continue;
      }
      const filePath = name.indexOf("/") !== -1 ? name : joinPath(demoDir, name);
      try {
        const raw = adapter.readFile(filePath);
        const parsed = JSON.parse(raw);
        const validation = demoSchema.validateDemonstration(parsed);
        if (validation.valid) {
          demos.push(parsed);
        }
      } catch (err) {
        // Safely skip corrupted JSON files
      }
    }

    demos.sort(function (a, b) {
      const ta = a.createdAt ? String(a.createdAt) : "";
      const tb = b.createdAt ? String(b.createdAt) : "";
      if (tb !== ta) {
        return tb < ta ? -1 : 1;
      }
      return String(a.title || "").localeCompare(String(b.title || ""));
    });

    return demos;
  }

  function remove(id) {
    const filePath = getDemoFilePath(id);
    if (!adapter.exists(filePath)) {
      return false;
    }
    return Boolean(adapter.removeFile(filePath));
  }

  function findByPackage(packageName) {
    const normalizedPkg = normalizePkg(packageName);
    if (!normalizedPkg) {
      return [];
    }
    const all = list();
    const matched = [];
    for (let i = 0; i < all.length; i += 1) {
      if (demoMatchesPackage(all[i], normalizedPkg)) {
        matched.push(all[i]);
      }
    }
    return matched;
  }

  function findRelevant(packageName, goalText, limit) {
    const maxCount = typeof limit === "number" && limit > 0 ? Math.floor(limit) : 1;
    const candidates = findByPackage(packageName);
    if (candidates.length === 0) {
      return [];
    }

    const goalTokens = tokenizeText(goalText);
    const scored = [];
    for (let i = 0; i < candidates.length; i += 1) {
      scored.push({
        demo: candidates[i],
        score: scoreDemoRelevance(candidates[i], goalTokens),
        index: i
      });
    }

    scored.sort(function (a, b) {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      // Preserve recency order from list() when scores tie
      return a.index - b.index;
    });

    const out = [];
    const count = scored.length < maxCount ? scored.length : maxCount;
    for (let j = 0; j < count; j += 1) {
      out.push(scored[j].demo);
    }
    return out;
  }

  return {
    save: save,
    get: get,
    exists: exists,
    list: list,
    remove: remove,
    findByPackage: findByPackage,
    findRelevant: findRelevant,
    getDemoDir: function () {
      return demoDir;
    }
  };
}

module.exports = {
  DEFAULT_DEMO_DIR: DEFAULT_DEMO_DIR,
  sanitizeDemoId: sanitizeDemoId,
  tokenizeText: tokenizeText,
  createDemoRepo: createDemoRepo
};
