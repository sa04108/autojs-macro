"use strict";

/**
 * Local JSONL trace logger with automatic secret/PII masking and file rotation.
 */

const LEVEL_PRIORITY = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40
};

const SENSITIVE_KEY_PATTERN = /^(?:api[_-]?key|x-goog-api-key|authorization|auth[_-]?token|access[_-]?token|refresh[_-]?token|secret|password|passwd)$/i;

function maskSensitiveText(input) {
  if (typeof input !== "string" || !input) {
    return input;
  }

  let text = input;

  // Gemini / Google API keys (AIza...)
  text = text.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[MASKED_API_KEY]");

  // x-goog-api-key header or key-value pair
  text = text.replace(
    /(x-goog-api-key\s*[:=]\s*["']?)([^\s"',;\}]+)(["']?)/gi,
    "$1[MASKED_API_KEY]$3"
  );

  // URL query parameter ?key=... or &key=...
  text = text.replace(/([?&]key=)([^&\s"']+)/gi, "$1[MASKED_API_KEY]");

  // Bearer tokens
  text = text.replace(/(Bearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi, "$1[MASKED_TOKEN]");

  // Korean Resident Registration Number (6 digits - 7 digits starting with 1-4)
  text = text.replace(/\b\d{6}[-\s]?[1-4]\d{6}\b/g, "[MASKED_RRN]");

  // Credit/Debit card numbers (16 digits with optional hyphen/space)
  text = text.replace(/\b(?:\d{4}[-\s]){3}\d{4}\b/g, "[MASKED_CARD]");
  text = text.replace(/\b\d{16}\b/g, "[MASKED_CARD]");

  // Korean mobile phone numbers (010/011/016/017/018/019)
  text = text.replace(/\b01[016789][-.\s]?\d{3,4}[-.\s]?\d{4}\b/g, "[MASKED_PHONE]");

  // Bank account numbers (hyphenated 3-group or 4-group patterns, or 11-15 consecutive digits)
  text = text.replace(/\b\d{3,4}-\d{2,6}-\d{4,6}(?:-\d{1,3})?\b/g, "[MASKED_ACCOUNT]");
  text = text.replace(/\b\d{11,15}\b/g, "[MASKED_ACCOUNT]");

  return text;
}

function sanitizeValue(value, depth, seen) {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    return maskSensitiveText(value);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (typeof value === "function") {
    return "[Function]";
  }

  if (depth > 8) {
    return "[MaxDepth]";
  }

  if (value instanceof Error) {
    return {
      name: value.name || "Error",
      message: maskSensitiveText(String(value.message || "")),
      code: value.code !== undefined ? value.code : undefined
    };
  }

  if (typeof value === "object") {
    if (seen.indexOf(value) !== -1) {
      return "[Circular]";
    }
    seen.push(value);

    if (Array.isArray(value)) {
      const arr = [];
      for (let i = 0; i < value.length; i += 1) {
        arr.push(sanitizeValue(value[i], depth + 1, seen));
      }
      seen.pop();
      return arr;
    }

    const result = {};
    const keys = Object.keys(value);
    for (let j = 0; j < keys.length; j += 1) {
      const key = keys[j];
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = "[MASKED_SECRET]";
      } else {
        result[key] = sanitizeValue(value[key], depth + 1, seen);
      }
    }
    seen.pop();
    return result;
  }

  return maskSensitiveText(String(value));
}

function sanitizeLogData(data) {
  return sanitizeValue(data, 0, []);
}

function joinPath(dir, name) {
  if (!dir) {
    return name;
  }
  const cleanDir = dir.endsWith("/") ? dir.slice(0, -1) : dir;
  return `${cleanDir}/${name}`;
}

function byteLengthUtf8(str) {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function createLogger(adapter, options) {
  const opts = options || {};
  const logDir = opts.logDir || "logs";
  const filePrefix = opts.filePrefix || "trace";
  const maxFileSizeBytes = typeof opts.maxFileSizeBytes === "number" && opts.maxFileSizeBytes > 0
    ? opts.maxFileSizeBytes
    : 512 * 1024;
  const maxFiles = typeof opts.maxFiles === "number" && opts.maxFiles >= 1
    ? Math.floor(opts.maxFiles)
    : 5;
  const minLevel = opts.minLevel && LEVEL_PRIORITY[opts.minLevel] ? opts.minLevel : "debug";

  function getActiveFilePath() {
    return joinPath(logDir, `${filePrefix}.jsonl`);
  }

  function getArchiveFilePath(index) {
    return joinPath(logDir, `${filePrefix}.${index}.jsonl`);
  }

  function rotateIfNeeded(incomingBytes) {
    if (!adapter || typeof adapter.getFileSize !== "function") {
      return;
    }

    const activePath = getActiveFilePath();
    if (!adapter.exists(activePath)) {
      return;
    }

    const currentSize = adapter.getFileSize(activePath);
    if (currentSize + incomingBytes <= maxFileSizeBytes) {
      return;
    }

    if (maxFiles <= 1) {
      adapter.removeFile(activePath);
      return;
    }

    // Remove the oldest allowed archive
    const oldestArchive = getArchiveFilePath(maxFiles - 1);
    if (adapter.exists(oldestArchive)) {
      adapter.removeFile(oldestArchive);
    }

    // Shift archives: (maxFiles - 2) -> (maxFiles - 1), ..., 1 -> 2
    for (let i = maxFiles - 2; i >= 1; i -= 1) {
      const src = getArchiveFilePath(i);
      const dst = getArchiveFilePath(i + 1);
      if (adapter.exists(src)) {
        const content = adapter.readFile(src);
        adapter.writeFile(dst, content);
        adapter.removeFile(src);
      }
    }

    // Move active file to .1.jsonl
    const activeContent = adapter.readFile(activePath);
    adapter.writeFile(getArchiveFilePath(1), activeContent);
    adapter.removeFile(activePath);
  }

  function log(level, event, data) {
    const normalizedLevel = LEVEL_PRIORITY[level] ? level : "info";
    if (LEVEL_PRIORITY[normalizedLevel] < LEVEL_PRIORITY[minLevel]) {
      return null;
    }

    const ts = adapter && typeof adapter.now === "function" ? adapter.now() : Date.now();
    const entry = {
      ts: ts,
      isoTime: new Date(ts).toISOString(),
      level: normalizedLevel,
      event: maskSensitiveText(String(event || "log"))
    };

    if (data !== undefined) {
      entry.data = sanitizeLogData(data);
    }

    const line = JSON.stringify(entry) + "\n";

    if (adapter && typeof adapter.ensureDir === "function" && typeof adapter.appendFile === "function") {
      try {
        adapter.ensureDir(logDir);
        rotateIfNeeded(byteLengthUtf8(line));
        adapter.appendFile(getActiveFilePath(), line);
      } catch (err) {
        // Logger must never crash automation execution
      }
    }

    return entry;
  }

  function traceStep(stepInfo) {
    const info = stepInfo || {};
    return log(info.error ? "error" : "info", "step_trace", {
      step: info.step !== undefined ? info.step : null,
      screenHash: info.screenHash || null,
      action: info.action || null,
      durationMs: typeof info.durationMs === "number" ? info.durationMs : null,
      status: info.status || (info.error ? "error" : "ok"),
      error: info.error || null,
      meta: info.meta !== undefined ? info.meta : undefined
    });
  }

  return {
    log: log,
    debug: function (event, data) {
      return log("debug", event, data);
    },
    info: function (event, data) {
      return log("info", event, data);
    },
    warn: function (event, data) {
      return log("warn", event, data);
    },
    error: function (event, data) {
      return log("error", event, data);
    },
    traceStep: traceStep,
    getLogFilePath: getActiveFilePath
  };
}

module.exports = {
  maskSensitiveText: maskSensitiveText,
  sanitizeLogData: sanitizeLogData,
  createLogger: createLogger
};
