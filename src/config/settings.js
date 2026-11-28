"use strict";

/**
 * Local settings & secrets storage management.
 * API keys are strictly isolated in SECRETS_STORAGE_NAME and never written
 * to CONFIG_STORAGE_NAME.
 */

const SECRETS_STORAGE_NAME = "autojs_macro_secrets";
const CONFIG_STORAGE_NAME = "autojs_macro_config";
const API_KEY_STORAGE_KEY = "gemini_api_key";

const DEFAULT_BLOCKED_PACKAGES = [
  "com.kakaobank.channel",
  "viva.republica.toss",
  "com.kbstar.kbbank",
  "com.shinhan.sbanking",
  "com.wooribanking.smart.npib",
  "com.nh.mobilenh",
  "com.kebhana.hanapush",
  "com.samsung.android.spay",
  "com.android.vending"
];

const DEFAULT_CONFIG = {
  model: "gemini-2.5-flash",
  compileModel: "gemini-2.5-pro",
  thinkingBudget: 0,
  piiMaskingEnabled: true,
  stopBeforePay: true,
  maxSteps: 25,
  maxApiCalls: 25,
  httpTimeoutMs: 45000,
  blockedPackages: DEFAULT_BLOCKED_PACKAGES.slice(),
  customSensitiveKeywords: [],
  logDir: "logs"
};

function cloneArray(arr) {
  return Array.isArray(arr) ? arr.slice() : [];
}

function buildDefaultConfig() {
  return {
    model: DEFAULT_CONFIG.model,
    compileModel: DEFAULT_CONFIG.compileModel,
    thinkingBudget: DEFAULT_CONFIG.thinkingBudget,
    piiMaskingEnabled: DEFAULT_CONFIG.piiMaskingEnabled,
    stopBeforePay: DEFAULT_CONFIG.stopBeforePay,
    maxSteps: DEFAULT_CONFIG.maxSteps,
    maxApiCalls: DEFAULT_CONFIG.maxApiCalls,
    httpTimeoutMs: DEFAULT_CONFIG.httpTimeoutMs,
    blockedPackages: cloneArray(DEFAULT_CONFIG.blockedPackages),
    customSensitiveKeywords: cloneArray(DEFAULT_CONFIG.customSensitiveKeywords),
    logDir: DEFAULT_CONFIG.logDir
  };
}

function sanitizeStringList(list) {
  if (!Array.isArray(list)) {
    return [];
  }
  const seen = {};
  const result = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = String(list[i] || "").trim();
    if (item && !seen[item]) {
      seen[item] = true;
      result.push(item);
    }
  }
  return result;
}

function isSecretKeyName(key) {
  return /api[_-]?key|secret|token|password/i.test(String(key || ""));
}

function createSettingsStore(adapter) {
  if (!adapter || typeof adapter.createStorage !== "function") {
    throw new Error("createSettingsStore requires an adapter with createStorage()");
  }

  const secretsStorage = adapter.createStorage(SECRETS_STORAGE_NAME);
  const configStorage = adapter.createStorage(CONFIG_STORAGE_NAME);

  function getApiKey() {
    const raw = secretsStorage.get(API_KEY_STORAGE_KEY, "");
    return typeof raw === "string" ? raw.trim() : "";
  }

  function setApiKey(apiKey) {
    const normalized = typeof apiKey === "string" ? apiKey.trim() : "";
    if (!normalized) {
      secretsStorage.remove(API_KEY_STORAGE_KEY);
      return false;
    }
    secretsStorage.put(API_KEY_STORAGE_KEY, normalized);
    return true;
  }

  function clearApiKey() {
    secretsStorage.remove(API_KEY_STORAGE_KEY);
  }

  function hasApiKey() {
    return getApiKey().length > 0;
  }

  function getConfig() {
    const config = buildDefaultConfig();
    const keys = Object.keys(config);

    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (configStorage.contains(key)) {
        const storedValue = configStorage.get(key, config[key]);
        if (Array.isArray(config[key])) {
          config[key] = sanitizeStringList(storedValue);
        } else if (typeof config[key] === "boolean") {
          config[key] = Boolean(storedValue);
        } else if (typeof config[key] === "number") {
          const parsed = Number(storedValue);
          if (!isNaN(parsed) && isFinite(parsed)) {
            config[key] = parsed;
          }
        } else if (typeof storedValue === "string") {
          config[key] = storedValue;
        }
      }
    }

    return config;
  }

  function updateConfig(patch) {
    if (!patch || typeof patch !== "object") {
      return getConfig();
    }

    const allowedKeys = Object.keys(DEFAULT_CONFIG);
    const allowedMap = {};
    for (let i = 0; i < allowedKeys.length; i += 1) {
      allowedMap[allowedKeys[i]] = true;
    }

    const patchKeys = Object.keys(patch);
    for (let j = 0; j < patchKeys.length; j += 1) {
      const key = patchKeys[j];
      if (isSecretKeyName(key) || !allowedMap[key]) {
        continue;
      }

      const value = patch[key];
      const defaultVal = DEFAULT_CONFIG[key];

      if (Array.isArray(defaultVal)) {
        configStorage.put(key, sanitizeStringList(value));
      } else if (typeof defaultVal === "boolean") {
        configStorage.put(key, Boolean(value));
      } else if (typeof defaultVal === "number") {
        const num = Number(value);
        if (!isNaN(num) && isFinite(num) && num >= 0) {
          configStorage.put(key, Math.floor(num));
        }
      } else if (typeof defaultVal === "string") {
        const str = String(value || "").trim();
        if (str) {
          configStorage.put(key, str);
        }
      }
    }

    return getConfig();
  }

  function resetConfig() {
    configStorage.clear();
    return getConfig();
  }

  return {
    getApiKey: getApiKey,
    setApiKey: setApiKey,
    clearApiKey: clearApiKey,
    hasApiKey: hasApiKey,
    getConfig: getConfig,
    updateConfig: updateConfig,
    resetConfig: resetConfig
  };
}

module.exports = {
  SECRETS_STORAGE_NAME: SECRETS_STORAGE_NAME,
  CONFIG_STORAGE_NAME: CONFIG_STORAGE_NAME,
  DEFAULT_BLOCKED_PACKAGES: DEFAULT_BLOCKED_PACKAGES,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  createSettingsStore: createSettingsStore
};
