"use strict";

/**
 * Safety guardrails:
 * - CancellationError & CancellationToken for safe worker cancellation
 * - Bilingual (KO/EN) sensitive keyword detection across text/desc/id
 * - Blocked package list enforcement
 * - Action guard policy evaluation (allow / require_confirm / stop_before_pay / block)
 */

const DEFAULT_SENSITIVE_KEYWORDS = [
  "결제",
  "송금",
  "이체",
  "구매",
  "삭제",
  "승인",
  "충전",
  "출금",
  "pay",
  "send",
  "transfer",
  "purchase",
  "delete",
  "confirm",
  "submit",
  "approve"
];

function CancellationError(reason) {
  const msg = reason ? `Operation cancelled: ${reason}` : "Operation cancelled";
  const err = new Error(msg);
  err.name = "CancellationError";
  err.isCancelledError = true;
  err.code = "CANCELLED";
  err.reason = reason || "cancelled";
  return err;
}

function createCancellationToken() {
  let cancelled = false;
  let cancelReason = null;
  const listeners = [];
  const cancellables = [];
  const threads = [];

  function safeInvoke(fn, arg) {
    try {
      fn(arg);
    } catch (err) {
      // Never allow one cancel hook to prevent others from running
    }
  }

  function isCancelled() {
    return cancelled;
  }

  function getReason() {
    return cancelReason;
  }

  function throwIfCancelled() {
    if (cancelled) {
      throw CancellationError(cancelReason);
    }
  }

  function cancel(reason) {
    if (cancelled) {
      return false;
    }
    cancelled = true;
    cancelReason = reason ? String(reason) : "cancelled";

    for (let i = 0; i < cancellables.length; i += 1) {
      const item = cancellables[i];
      if (item && typeof item.cancel === "function") {
        safeInvoke(function () {
          item.cancel();
        });
      }
    }

    for (let j = 0; j < threads.length; j += 1) {
      const th = threads[j];
      if (th && typeof th.interrupt === "function") {
        safeInvoke(function () {
          th.interrupt();
        });
      }
    }

    const snapshot = listeners.slice();
    for (let k = 0; k < snapshot.length; k += 1) {
      safeInvoke(snapshot[k], cancelReason);
    }

    return true;
  }

  function onCancel(callback) {
    if (typeof callback !== "function") {
      return function () {};
    }
    if (cancelled) {
      safeInvoke(callback, cancelReason);
      return function () {};
    }
    listeners.push(callback);
    return function unsubscribe() {
      const idx = listeners.indexOf(callback);
      if (idx !== -1) {
        listeners.splice(idx, 1);
      }
    };
  }

  function registerCancellable(cancellable) {
    if (!cancellable || typeof cancellable.cancel !== "function") {
      return function () {};
    }
    if (cancelled) {
      safeInvoke(function () {
        cancellable.cancel();
      });
      return function () {};
    }
    cancellables.push(cancellable);
    return function unregister() {
      const idx = cancellables.indexOf(cancellable);
      if (idx !== -1) {
        cancellables.splice(idx, 1);
      }
    };
  }

  function registerThread(thread) {
    if (!thread || typeof thread.interrupt !== "function") {
      return function () {};
    }
    if (cancelled) {
      safeInvoke(function () {
        thread.interrupt();
      });
      return function () {};
    }
    threads.push(thread);
    return function unregister() {
      const idx = threads.indexOf(thread);
      if (idx !== -1) {
        threads.splice(idx, 1);
      }
    };
  }

  // --- Cooperative pause / resume ---
  // Pause never interrupts an in-flight action. Workers block only at explicit
  // checkpoints (waitIfPaused) placed on step boundaries, so waiter deadlines and
  // retry budgets are not consumed while the user is interacting with the screen.
  let paused = false;
  let pauseReason = null;
  let pauseEpoch = 0;
  const pauseListeners = [];

  function notifyPauseListeners() {
    const snapshot = pauseListeners.slice();
    for (let i = 0; i < snapshot.length; i += 1) {
      safeInvoke(function () {
        snapshot[i](paused, pauseReason);
      });
    }
  }

  function isPaused() {
    return paused;
  }

  function getPauseReason() {
    return pauseReason;
  }

  function getPauseEpoch() {
    return pauseEpoch;
  }

  function pause(reason) {
    if (cancelled || paused) {
      return false;
    }
    paused = true;
    pauseReason = reason ? String(reason) : "paused";
    pauseEpoch += 1;
    notifyPauseListeners();
    return true;
  }

  function resume() {
    if (!paused) {
      return false;
    }
    paused = false;
    pauseReason = null;
    notifyPauseListeners();
    return true;
  }

  function onPauseChange(callback) {
    if (typeof callback !== "function") {
      return function () {};
    }
    pauseListeners.push(callback);
    return function unsubscribe() {
      const idx = pauseListeners.indexOf(callback);
      if (idx !== -1) {
        pauseListeners.splice(idx, 1);
      }
    };
  }

  /**
   * Blocks the calling worker while paused. Returns true if it actually waited.
   * Throws CancellationError if cancelled before or during the pause.
   */
  function waitIfPaused(sleepFn, intervalMs) {
    throwIfCancelled();
    if (!paused) {
      return false;
    }
    const interval = typeof intervalMs === "number" && intervalMs > 0 ? intervalMs : 200;
    if (typeof sleepFn !== "function") {
      throw new Error("waitIfPaused requires a sleep function while paused");
    }
    while (paused) {
      throwIfCancelled();
      sleepFn(interval);
    }
    throwIfCancelled();
    return true;
  }

  return {
    isCancelled: isCancelled,
    getReason: getReason,
    cancel: cancel,
    throwIfCancelled: throwIfCancelled,
    onCancel: onCancel,
    registerCancellable: registerCancellable,
    registerThread: registerThread,
    pause: pause,
    resume: resume,
    isPaused: isPaused,
    getPauseReason: getPauseReason,
    getPauseEpoch: getPauseEpoch,
    onPauseChange: onPauseChange,
    waitIfPaused: waitIfPaused
  };
}

/**
 * Null-safe pause checkpoint for workers that may receive mock/legacy tokens.
 * Returns true if the worker waited for a resume.
 */
function waitIfTokenPaused(token, adapter, intervalMs) {
  if (!token) {
    return false;
  }
  if (typeof token.waitIfPaused !== "function") {
    if (typeof token.throwIfCancelled === "function") {
      token.throwIfCancelled();
    }
    return false;
  }
  const sleepFn =
    adapter && typeof adapter.sleep === "function"
      ? function (ms) {
          adapter.sleep(ms);
        }
      : null;
  if (!sleepFn && typeof token.isPaused === "function" && token.isPaused()) {
    // No way to block safely; treat as cancellation-only checkpoint.
    token.throwIfCancelled();
    return false;
  }
  return token.waitIfPaused(sleepFn, intervalMs);
}

function getTokenPauseEpoch(token) {
  if (token && typeof token.getPauseEpoch === "function") {
    return token.getPauseEpoch();
  }
  return 0;
}

function buildKeywordList(customKeywords) {
  const combined = DEFAULT_SENSITIVE_KEYWORDS.slice();
  if (Array.isArray(customKeywords)) {
    for (let i = 0; i < customKeywords.length; i += 1) {
      const kw = String(customKeywords[i] || "").trim();
      if (kw) {
        combined.push(kw);
      }
    }
  }
  return combined;
}

function checkSensitiveTarget(target, customKeywords) {
  if (!target || typeof target !== "object") {
    return {
      isSensitive: false,
      matchedKeyword: null,
      matchedField: null,
      matchedKeywords: []
    };
  }

  const fields = [
    { name: "text", value: target.text },
    { name: "textContains", value: target.textContains },
    { name: "desc", value: target.desc },
    { name: "contentDescription", value: target.contentDescription },
    { name: "descContains", value: target.descContains },
    { name: "id", value: target.id },
    { name: "resourceId", value: target.resourceId }
  ];

  const keywords = buildKeywordList(customKeywords);
  const matchedKeywords = [];
  let firstKeyword = null;
  let firstField = null;

  for (let i = 0; i < fields.length; i += 1) {
    const rawVal = fields[i].value;
    if (typeof rawVal !== "string" || !rawVal.trim()) {
      continue;
    }
    const lowerVal = rawVal.toLowerCase();

    for (let j = 0; j < keywords.length; j += 1) {
      const kw = keywords[j];
      const lowerKw = kw.toLowerCase();
      if (lowerVal.indexOf(lowerKw) !== -1) {
        if (firstKeyword === null) {
          firstKeyword = kw;
          firstField = fields[i].name;
        }
        if (matchedKeywords.indexOf(kw) === -1) {
          matchedKeywords.push(kw);
        }
      }
    }
  }

  return {
    isSensitive: firstKeyword !== null,
    matchedKeyword: firstKeyword,
    matchedField: firstField,
    matchedKeywords: matchedKeywords
  };
}

function isBlockedPackage(packageName, blockedPackages) {
  if (!packageName || !Array.isArray(blockedPackages) || blockedPackages.length === 0) {
    return false;
  }
  const normalizedTarget = String(packageName).trim().toLowerCase();
  if (!normalizedTarget) {
    return false;
  }
  for (let i = 0; i < blockedPackages.length; i += 1) {
    const entry = String(blockedPackages[i] || "").trim().toLowerCase();
    if (entry && entry === normalizedTarget) {
      return true;
    }
  }
  return false;
}

function evaluateActionGuard(action, ctx) {
  const safeAction = action || {};
  const contextObj = ctx || {};
  const currentPackage = contextObj.currentPackage || "";
  const blockedPackages = contextObj.blockedPackages || [];
  const customSensitiveKeywords = contextObj.customSensitiveKeywords || [];
  const stopBeforePay = contextObj.stopBeforePay !== undefined ? Boolean(contextObj.stopBeforePay) : true;
  const skipPermissions = Boolean(contextObj.skipPermissions) && !stopBeforePay;

  // 1. Package blocklist always takes highest priority
  if (isBlockedPackage(currentPackage, blockedPackages)) {
    return {
      decision: "block",
      reason: "blocked_package",
      packageName: currentPackage
    };
  }

  // Also block launch_app targeting a blocked package
  if (safeAction.type === "launch_app" && isBlockedPackage(safeAction.packageName, blockedPackages)) {
    return {
      decision: "block",
      reason: "blocked_target_package",
      packageName: safeAction.packageName
    };
  }

  // 2. Explicit confirm_user action
  if (safeAction.type === "confirm_user") {
    if (skipPermissions) {
      return {
        decision: "allow",
        reason: "skip_permissions"
      };
    }
    if (stopBeforePay || safeAction.stopBeforeFinalTap) {
      return {
        decision: "stop_before_pay",
        reason: "confirm_user_stop_before_pay"
      };
    }
    return {
      decision: "require_confirm",
      reason: "confirm_user"
    };
  }

  // 3. Sensitive target inspection for tap or interactive target actions
  if (safeAction.type === "tap" || safeAction.type === "click") {
    const selectorCheck = checkSensitiveTarget(safeAction.selector, customSensitiveKeywords);
    const nodeCheck = checkSensitiveTarget(contextObj.targetNode, customSensitiveKeywords);
    const hit = nodeCheck.isSensitive ? nodeCheck : selectorCheck;

    if (hit.isSensitive) {
      if (skipPermissions) {
        return {
          decision: "allow",
          reason: "skip_permissions",
          matchedKeyword: hit.matchedKeyword,
          matchedField: hit.matchedField,
          matchedKeywords: hit.matchedKeywords
        };
      }
      return {
        decision: stopBeforePay ? "stop_before_pay" : "require_confirm",
        reason: "sensitive_target",
        matchedKeyword: hit.matchedKeyword,
        matchedField: hit.matchedField,
        matchedKeywords: hit.matchedKeywords
      };
    }
  }

  return {
    decision: "allow",
    reason: "safe"
  };
}

module.exports = {
  DEFAULT_SENSITIVE_KEYWORDS: DEFAULT_SENSITIVE_KEYWORDS,
  CancellationError: CancellationError,
  createCancellationToken: createCancellationToken,
  waitIfTokenPaused: waitIfTokenPaused,
  getTokenPauseEpoch: getTokenPauseEpoch,
  checkSensitiveTarget: checkSensitiveTarget,
  isBlockedPackage: isBlockedPackage,
  evaluateActionGuard: evaluateActionGuard
};
