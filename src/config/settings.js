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

const DEFAULT_DECISION_MODEL = "gemini-decision-1";
const DEFAULT_UPDATE_CHANNELS = ["production", "development"];
const DEFAULT_DOCK_EDGES = ["left", "right"];
const MIN_HEAL_ATTEMPTS = 1;
const MAX_HEAL_ATTEMPTS = 10;

const DEFAULT_CONFIG = {
  decisionModel: DEFAULT_DECISION_MODEL,
  decisionConfidenceThreshold: 0.75,
  maxHealAttempts: 3,
  updateChannel: "production",
  floatingDockEdge: "left",
  floatingDockYRatio: 0.22,
  piiMaskingEnabled: true,
  stopBeforePay: true,
  skipPermissions: false,
  pauseOnUserInput: true,
  httpTimeoutMs: 45000,
  blockedPackages: DEFAULT_BLOCKED_PACKAGES.slice(),
  customSensitiveKeywords: [],
  logDir: "logs"
};

function cloneArray(arr) {
  return Array.isArray(arr) ? arr.slice() : [];
}

function clampDockYRatio(value) {
  const num = Number(value);
  if (isNaN(num) || !isFinite(num)) {
    return DEFAULT_CONFIG.floatingDockYRatio;
  }
  const clamped = Math.max(0, Math.min(1, num));
  return Math.round(clamped * 1000) / 1000;
}

function clampDecisionConfidenceThreshold(value) {
  const num = Number(value);
  if (isNaN(num) || !isFinite(num)) {
    return DEFAULT_CONFIG.decisionConfidenceThreshold;
  }
  const clamped = Math.max(0.3, Math.min(0.99, num));
  return Math.round(clamped * 100) / 100;
}

function clampMaxHealAttempts(value) {
  const num = Number(value);
  if (isNaN(num) || !isFinite(num)) {
    return DEFAULT_CONFIG.maxHealAttempts;
  }
  const floored = Math.floor(num);
  if (floored < MIN_HEAL_ATTEMPTS) {
    return MIN_HEAL_ATTEMPTS;
  }
  if (floored > MAX_HEAL_ATTEMPTS) {
    return MAX_HEAL_ATTEMPTS;
  }
  return floored;
}

function buildDefaultConfig() {
  return {
    decisionModel: DEFAULT_CONFIG.decisionModel,
    decisionConfidenceThreshold: DEFAULT_CONFIG.decisionConfidenceThreshold,
    maxHealAttempts: DEFAULT_CONFIG.maxHealAttempts,
    updateChannel: DEFAULT_CONFIG.updateChannel,
    floatingDockEdge: DEFAULT_CONFIG.floatingDockEdge,
    floatingDockYRatio: DEFAULT_CONFIG.floatingDockYRatio,
    piiMaskingEnabled: DEFAULT_CONFIG.piiMaskingEnabled,
    stopBeforePay: DEFAULT_CONFIG.stopBeforePay,
    skipPermissions: DEFAULT_CONFIG.skipPermissions,
    pauseOnUserInput: DEFAULT_CONFIG.pauseOnUserInput,
    httpTimeoutMs: DEFAULT_CONFIG.httpTimeoutMs,
    blockedPackages: cloneArray(DEFAULT_CONFIG.blockedPackages),
    customSensitiveKeywords: cloneArray(DEFAULT_CONFIG.customSensitiveKeywords),
    logDir: DEFAULT_CONFIG.logDir
  };
}

function coerceString(value) {
  if (typeof value === "string") {
    return value;
  }
  if (value !== null && value !== undefined && typeof value === "object" && typeof value.toString === "function") {
    try {
      const str = String(value);
      return str === "[object Object]" ? "" : str;
    } catch (err) {
      return "";
    }
  }
  return "";
}

function coerceArray(value) {
  if (Array.isArray(value)) {
    return value;
  }
  if (value && typeof value === "object") {
    if (typeof value.size === "function" && typeof value.get === "function") {
      const listCopy = [];
      const len = Number(value.size()) || 0;
      for (let i = 0; i < len; i += 1) {
        listCopy.push(value.get(i));
      }
      return listCopy;
    }
    if (typeof value.length === "number" && value.length >= 0) {
      const arrCopy = [];
      for (let j = 0; j < value.length; j += 1) {
        arrCopy.push(value[j]);
      }
      return arrCopy;
    }
  }
  const asStr = coerceString(value).trim();
  if (asStr && asStr.charAt(0) === "[") {
    try {
      const parsed = JSON.parse(asStr);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    } catch (err) {
      return [];
    }
  }
  return [];
}

function sanitizeStringList(list) {
  const arr = coerceArray(list);
  if (!arr.length) {
    return [];
  }
  const seen = {};
  const result = [];
  for (let i = 0; i < arr.length; i += 1) {
    const item = coerceString(arr[i]).trim();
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
    return coerceString(raw).trim();
  }

  function setApiKey(apiKey) {
    const normalized = coerceString(apiKey).trim();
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
            if (key === "floatingDockYRatio") {
              config[key] = clampDockYRatio(parsed);
            } else if (key === "decisionConfidenceThreshold") {
              config[key] = clampDecisionConfidenceThreshold(parsed);
            } else if (key === "maxHealAttempts") {
              config[key] = clampMaxHealAttempts(parsed);
            } else {
              config[key] = parsed;
            }
          }
        } else {
          const strVal = coerceString(storedValue).trim();
          if (key === "floatingDockEdge") {
            const lowerEdge = strVal.toLowerCase();
            if (DEFAULT_DOCK_EDGES.indexOf(lowerEdge) !== -1) {
              config[key] = lowerEdge;
            }
          } else if (key === "updateChannel") {
            const lowerChannel = strVal.toLowerCase();
            if (DEFAULT_UPDATE_CHANNELS.indexOf(lowerChannel) !== -1) {
              config[key] = lowerChannel;
            }
          } else if (strVal) {
            config[key] = strVal;
          }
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
        if (!isNaN(num) && isFinite(num)) {
          if (key === "floatingDockYRatio") {
            configStorage.put(key, clampDockYRatio(num));
          } else if (key === "decisionConfidenceThreshold") {
            configStorage.put(key, clampDecisionConfidenceThreshold(num));
          } else if (key === "maxHealAttempts") {
            configStorage.put(key, clampMaxHealAttempts(num));
          } else if (num >= 0) {
            configStorage.put(key, Math.floor(num));
          }
        }
      } else if (typeof defaultVal === "string") {
        const str = String(value || "").trim();
        if (key === "updateChannel") {
          const lowerChannel = str.toLowerCase();
          if (DEFAULT_UPDATE_CHANNELS.indexOf(lowerChannel) !== -1) {
            configStorage.put(key, lowerChannel);
          }
        } else if (key === "floatingDockEdge") {
          const lowerEdge = str.toLowerCase();
          if (DEFAULT_DOCK_EDGES.indexOf(lowerEdge) !== -1) {
            configStorage.put(key, lowerEdge);
          }
        } else if (str) {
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
  DEFAULT_DECISION_MODEL: DEFAULT_DECISION_MODEL,
  DEFAULT_UPDATE_CHANNELS: DEFAULT_UPDATE_CHANNELS,
  DEFAULT_DOCK_EDGES: DEFAULT_DOCK_EDGES,
  MIN_HEAL_ATTEMPTS: MIN_HEAL_ATTEMPTS,
  MAX_HEAL_ATTEMPTS: MAX_HEAL_ATTEMPTS,
  clampDecisionConfidenceThreshold: clampDecisionConfidenceThreshold,
  clampMaxHealAttempts: clampMaxHealAttempts,
  DEFAULT_CONFIG: DEFAULT_CONFIG,
  createSettingsStore: createSettingsStore
};
