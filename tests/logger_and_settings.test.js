"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const {
  SECRETS_STORAGE_NAME,
  CONFIG_STORAGE_NAME,
  DEFAULT_CONFIG,
  createSettingsStore
} = require("../src/config/settings");
const {
  maskSensitiveText,
  sanitizeLogData,
  createLogger
} = require("../src/utils/logger");

function createMockFileAdapter() {
  const filesMap = {};
  let clock = 1700000000000;

  const adapter = createAutoJsAdapter({
    now: () => {
      clock += 10;
      return clock;
    },
    ensureDir: () => true,
    exists: (p) => Object.prototype.hasOwnProperty.call(filesMap, p),
    readFile: (p) => filesMap[p] || "",
    writeFile: (p, content) => {
      filesMap[p] = String(content);
      return true;
    },
    appendFile: (p, content) => {
      filesMap[p] = (filesMap[p] || "") + String(content);
      return true;
    },
    getFileSize: (p) => Buffer.byteLength(filesMap[p] || "", "utf8"),
    removeFile: (p) => {
      delete filesMap[p];
      return true;
    },
    listFiles: () => Object.keys(filesMap)
  });

  return { adapter, filesMap };
}

test("settings store isolates API key exclusively in autojs_macro_secrets", () => {
  const storagesByName = {};
  const adapter = createAutoJsAdapter({
    createStorage: (name) => {
      if (!storagesByName[name]) {
        const data = {};
        storagesByName[name] = {
          _raw: data,
          get: (k, def) => (Object.prototype.hasOwnProperty.call(data, k) ? data[k] : def),
          put: (k, v) => {
            data[k] = v;
          },
          remove: (k) => {
            delete data[k];
          },
          contains: (k) => Object.prototype.hasOwnProperty.call(data, k),
          clear: () => {
            Object.keys(data).forEach((k) => delete data[k]);
          }
        };
      }
      return storagesByName[name];
    }
  });

  const store = createSettingsStore(adapter);

  assert.equal(store.hasApiKey(), false);
  assert.equal(store.getApiKey(), "");

  store.setApiKey("  AIzaSyDummyTestKey1234567890abcd  ");
  assert.equal(store.hasApiKey(), true);
  assert.equal(store.getApiKey(), "AIzaSyDummyTestKey1234567890abcd");

  // Verify API key is only in SECRETS_STORAGE_NAME and never in CONFIG_STORAGE_NAME
  assert.equal(
    storagesByName[SECRETS_STORAGE_NAME]._raw.gemini_api_key,
    "AIzaSyDummyTestKey1234567890abcd"
  );

  // Even if someone mistakenly passes apiKey into updateConfig, it must be ignored
  const updated = store.updateConfig({
    apiKey: "AIzaSyShouldNeverBeInConfig1234567890",
    model: "gemini-2.5-flash-lite",
    availableModels: ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3-flash-preview", "gemini-2.5-pro"],
    thinkingLevel: "low",
    thinkingBudget: 1024,
    piiMaskingEnabled: false,
    stopBeforePay: true
  });

  assert.equal(updated.model, "gemini-2.5-flash-lite");
  assert.equal(updated.thinkingLevel, "low");
  assert.equal(updated.thinkingBudget, 1024);
  assert.equal(updated.piiMaskingEnabled, false);
  assert.equal(updated.skipPermissions, false);

  const skipEnabled = store.updateConfig({ stopBeforePay: false, skipPermissions: true });
  assert.equal(skipEnabled.stopBeforePay, false);
  assert.equal(skipEnabled.skipPermissions, true);
  assert.equal(
    Object.prototype.hasOwnProperty.call(storagesByName[CONFIG_STORAGE_NAME]._raw, "apiKey"),
    false
  );

  // Can reset thinkingLevel back to empty string (auto/default)
  const clearedLevel = store.updateConfig({ thinkingLevel: "" });
  assert.equal(clearedLevel.thinkingLevel, "");

  // updateChannel defaults to "production", accepts "development", and ignores invalid values
  assert.equal(clearedLevel.updateChannel, "production");
  const devChannelCfg = store.updateConfig({ updateChannel: "DEVELOPMENT" });
  assert.equal(devChannelCfg.updateChannel, "development");
  const invalidChannelCfg = store.updateConfig({ updateChannel: "canary" });
  assert.equal(invalidChannelCfg.updateChannel, "development");

  // floatingDockEdge, floatingDockYRatio (float clamped 0..1), and recentPrompts (max 5 deduped)
  assert.equal(devChannelCfg.floatingDockEdge, "left");
  assert.equal(devChannelCfg.floatingDockYRatio, 0.22);
  const dockUpdated = store.updateConfig({
    floatingDockEdge: "RIGHT",
    floatingDockYRatio: 0.735,
    recentPrompts: ["cmd1", "cmd2", "cmd1", "cmd3", "cmd4", "cmd5", "cmd6"]
  });
  assert.equal(dockUpdated.floatingDockEdge, "right");
  assert.equal(dockUpdated.floatingDockYRatio, 0.735);
  assert.deepEqual(dockUpdated.recentPrompts, ["cmd1", "cmd2", "cmd3", "cmd4", "cmd5"]);

  const clampedDock = store.updateConfig({
    floatingDockEdge: "top",
    floatingDockYRatio: 1.8
  });
  assert.equal(clampedDock.floatingDockEdge, "right");
  assert.equal(clampedDock.floatingDockYRatio, 1);

  const reset = store.resetConfig();
  assert.equal(reset.updateChannel, "production");
  assert.equal(reset.model, "gemini-2.5-flash");
  assert.equal(reset.thinkingLevel, "low");
  assert.equal(reset.model, DEFAULT_CONFIG.model);
  assert.deepEqual(reset.availableModels, [
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-3-flash-preview",
    "gemini-2.5-pro"
  ]);
  assert.equal(reset.piiMaskingEnabled, true);
  assert.equal(reset.stopBeforePay, true);
  assert.equal(reset.skipPermissions, false);

  store.clearApiKey();
  assert.equal(store.hasApiKey(), false);
});

test("settings store preserves model & arrays when Rhino/Java wrapper types or JSON strings are returned", () => {
  const javaBackedData = {
    model: { toString: () => "gemini-2.5-flash-lite" },
    thinkingLevel: { toString: () => "HIGH" },
    updateChannel: { toString: () => "DEVELOPMENT" },
    floatingDockEdge: { toString: () => "RIGHT" },
    availableModels: {
      size: () => 2,
      get: (idx) => ({ toString: () => (idx === 0 ? "gemini-2.5-flash-lite" : "gemini-2.5-pro") })
    },
    recentPrompts: JSON.stringify(["최근 명령 1", "최근 명령 2"])
  };

  const adapter = createAutoJsAdapter({
    createStorage: () => ({
      get: (k, def) =>
        Object.prototype.hasOwnProperty.call(javaBackedData, k) ? javaBackedData[k] : def,
      put: (k, v) => {
        javaBackedData[k] = v;
      },
      remove: (k) => {
        delete javaBackedData[k];
      },
      contains: (k) => Object.prototype.hasOwnProperty.call(javaBackedData, k),
      clear: () => {}
    })
  });

  const store = createSettingsStore(adapter);
  const cfg = store.getConfig();

  assert.equal(cfg.model, "gemini-2.5-flash-lite");
  assert.equal(cfg.thinkingLevel, "high");
  assert.equal(cfg.updateChannel, "development");
  assert.equal(cfg.floatingDockEdge, "right");
  assert.deepEqual(cfg.availableModels, ["gemini-2.5-flash-lite", "gemini-2.5-pro"]);
  assert.deepEqual(cfg.recentPrompts, ["최근 명령 1", "최근 명령 2"]);
});

test("settings store migrates legacy Gemini 4 preset list to Flash-first defaults while preserving custom/API lists", () => {
  const legacyData = {
    model: "gemini-4-hydrogen",
    availableModels: ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-4-argon"]
  };
  const legacyAdapter = createAutoJsAdapter({
    createStorage: () => ({
      get: (k, def) => (Object.prototype.hasOwnProperty.call(legacyData, k) ? legacyData[k] : def),
      put: (k, v) => {
        legacyData[k] = v;
      },
      remove: (k) => {
        delete legacyData[k];
      },
      contains: (k) => Object.prototype.hasOwnProperty.call(legacyData, k),
      clear: () => {}
    })
  });
  const legacyCfg = createSettingsStore(legacyAdapter).getConfig();
  assert.equal(legacyCfg.model, "gemini-2.5-flash");
  assert.deepEqual(legacyCfg.availableModels, [
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-3-flash-preview",
    "gemini-2.5-pro"
  ]);

  const customData = {
    model: "gemini-3-flash-preview",
    availableModels: ["gemini-3-flash-preview", "gemini-2.5-pro"]
  };
  const customAdapter = createAutoJsAdapter({
    createStorage: () => ({
      get: (k, def) => (Object.prototype.hasOwnProperty.call(customData, k) ? customData[k] : def),
      put: () => {},
      remove: () => {},
      contains: (k) => Object.prototype.hasOwnProperty.call(customData, k),
      clear: () => {}
    })
  });
  const customCfg = createSettingsStore(customAdapter).getConfig();
  assert.equal(customCfg.model, "gemini-3-flash-preview");
  assert.deepEqual(customCfg.availableModels, ["gemini-3-flash-preview", "gemini-2.5-pro"]);
});

test("settings store defaults maxSteps/maxApiCalls to 25, clamps 1..200, and resets back to 25", () => {
  const storeData = {};
  const adapter = createAutoJsAdapter({
    createStorage: () => ({
      get: (k, def) => (Object.prototype.hasOwnProperty.call(storeData, k) ? storeData[k] : def),
      put: (k, v) => {
        storeData[k] = v;
      },
      remove: (k) => {
        delete storeData[k];
      },
      contains: (k) => Object.prototype.hasOwnProperty.call(storeData, k),
      clear: () => {
        Object.keys(storeData).forEach((k) => delete storeData[k]);
      }
    })
  });

  const store = createSettingsStore(adapter);
  const initial = store.getConfig();
  assert.equal(initial.maxSteps, 25);
  assert.equal(initial.maxApiCalls, 25);

  const raised = store.updateConfig({ maxSteps: 60, maxApiCalls: 60 });
  assert.equal(raised.maxSteps, 60);
  assert.equal(raised.maxApiCalls, 60);

  const clampedLow = store.updateConfig({ maxSteps: 0, maxApiCalls: -5 });
  assert.equal(clampedLow.maxSteps, 1);
  assert.equal(clampedLow.maxApiCalls, 1);

  const clampedHigh = store.updateConfig({ maxSteps: 999, maxApiCalls: 500 });
  assert.equal(clampedHigh.maxSteps, 200);
  assert.equal(clampedHigh.maxApiCalls, 200);

  const afterReset = store.resetConfig();
  assert.equal(afterReset.maxSteps, 25);
  assert.equal(afterReset.maxApiCalls, 25);
});

test("maskSensitiveText and sanitizeLogData redact API keys, headers, Bearer tokens, and PII", () => {
  const raw =
    "header x-goog-api-key: AIzaSyDummySecretKey1234567890abc, " +
    "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig, " +
    "phone 010-1234-5678, card 1234-5678-9012-3456, account 110-123-456789";

  const masked = maskSensitiveText(raw);
  assert.equal(masked.includes("AIzaSy"), false);
  assert.equal(masked.includes("eyJhbGci"), false);
  assert.equal(masked.includes("010-1234-5678"), false);
  assert.equal(masked.includes("1234-5678-9012-3456"), false);
  assert.equal(masked.includes("110-123-456789"), false);
  assert.ok(masked.includes("[MASKED_API_KEY]"));
  assert.ok(masked.includes("[MASKED_TOKEN]"));
  assert.ok(masked.includes("[MASKED_PHONE]"));
  assert.ok(masked.includes("[MASKED_CARD]"));
  assert.ok(masked.includes("[MASKED_ACCOUNT]"));

  const circular = {
    "x-goog-api-key": "secret-val",
    nested: { msg: "key AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz123" }
  };
  circular.self = circular;

  const sanitized = sanitizeLogData(circular);
  assert.equal(sanitized["x-goog-api-key"], "[MASKED_SECRET]");
  assert.equal(sanitized.nested.msg, "key [MASKED_API_KEY]");
  assert.equal(sanitized.self, "[Circular]");
});

test("createLogger writes sanitized JSONL traceStep entries and rotates files by size and maxFiles", () => {
  const { adapter, filesMap } = createMockFileAdapter();
  const logger = createLogger(adapter, {
    logDir: "logs",
    filePrefix: "trace",
    maxFileSizeBytes: 220,
    maxFiles: 3
  });

  for (let i = 1; i <= 8; i += 1) {
    logger.traceStep({
      step: i,
      screenHash: "a1b2c3d4",
      action: `tap_${i}`,
      durationMs: 42,
      meta: { note: "AIzaSySecretKey1234567890abcdefg 010-2222-3333" }
    });
  }

  const fileNames = Object.keys(filesMap);
  assert.ok(fileNames.length <= 3, `expected at most 3 files, got ${fileNames.length}`);
  assert.ok(filesMap["logs/trace.jsonl"]);

  // Verify JSONL format and masking across all written files
  for (const name of fileNames) {
    const content = filesMap[name];
    assert.equal(content.includes("AIzaSy"), false);
    assert.equal(content.includes("010-2222-3333"), false);
    const lines = content.trim().split("\n");
    for (const line of lines) {
      const parsed = JSON.parse(line);
      assert.equal(parsed.event, "step_trace");
      assert.equal(parsed.data.meta.note, "[MASKED_API_KEY] [MASKED_PHONE]");
    }
  }
});
