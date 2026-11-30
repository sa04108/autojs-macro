"use strict";

/**
 * User input monitor (pure logic, AutoJs6-agnostic):
 * - Decides whether an observed screen touch came from the USER or from the macro itself.
 * - Macro gestures (clickCoord / swipe / keyboard key taps ...) are wrapped as "self actions"
 *   so the outside-touch events they inevitably generate are ignored.
 * - Touches on our own windows (floating panel, dialogs) are ignored: Android only reveals real
 *   ACTION_OUTSIDE coordinates for same-UID windows, so non-zero coordinates mean "own window".
 * - When a genuine user touch is detected while armed, onUserInput(info) fires once per pause.
 */

const DEFAULT_SELF_ACTION_GRACE_MS = 450;
const DEFAULT_RESUME_GRACE_MS = 800;

// Adapter methods that inject real touch gestures and therefore trigger outside-touch events.
const SELF_GESTURE_METHODS = ["clickCoord", "longClickCoord", "swipe", "gesture", "gestures", "press"];

function createUserInputMonitor(options) {
  const opts = options || {};
  const nowFn =
    typeof opts.now === "function"
      ? opts.now
      : function () {
          return Date.now();
        };
  const selfActionGraceMs =
    typeof opts.selfActionGraceMs === "number" && opts.selfActionGraceMs >= 0
      ? opts.selfActionGraceMs
      : DEFAULT_SELF_ACTION_GRACE_MS;
  const resumeGraceMs =
    typeof opts.resumeGraceMs === "number" && opts.resumeGraceMs >= 0
      ? opts.resumeGraceMs
      : DEFAULT_RESUME_GRACE_MS;
  const onUserInput = typeof opts.onUserInput === "function" ? opts.onUserInput : function () {};

  let armed = false;
  let selfDepth = 0;
  let lastSelfActionEndAt = -Infinity;
  let suppressUntil = -Infinity;
  let detectedCount = 0;

  function arm() {
    armed = true;
    suppressUntil = nowFn() + resumeGraceMs;
  }

  function disarm() {
    armed = false;
  }

  function isArmed() {
    return armed;
  }

  function beginSelfAction() {
    selfDepth += 1;
  }

  function endSelfAction() {
    if (selfDepth > 0) {
      selfDepth -= 1;
    }
    lastSelfActionEndAt = nowFn();
  }

  function runSelfAction(fn) {
    beginSelfAction();
    try {
      return fn();
    } finally {
      endSelfAction();
    }
  }

  /** Ignore touches for a short window, e.g. right after the user pressed [재개]. */
  function suppressFor(ms) {
    const until = nowFn() + (typeof ms === "number" && ms > 0 ? ms : resumeGraceMs);
    if (until > suppressUntil) {
      suppressUntil = until;
    }
  }

  function classifyTouch(info) {
    const evt = info || {};
    const now = nowFn();
    if (!armed) {
      return "not_armed";
    }
    if (evt.ownWindow === true) {
      return "own_window";
    }
    if (selfDepth > 0) {
      return "self_action";
    }
    if (now - lastSelfActionEndAt < selfActionGraceMs) {
      return "self_action_grace";
    }
    if (now < suppressUntil) {
      return "suppressed";
    }
    return "user";
  }

  function handleTouch(info) {
    const verdict = classifyTouch(info);
    if (verdict !== "user") {
      return { accepted: false, reason: verdict };
    }
    detectedCount += 1;
    try {
      onUserInput(info || {});
    } catch (err) {
      // Never let a consumer error break the touch watcher callback thread
    }
    return { accepted: true, reason: "user" };
  }

  function getStats() {
    return {
      armed: armed,
      selfDepth: selfDepth,
      detectedCount: detectedCount
    };
  }

  return {
    arm: arm,
    disarm: disarm,
    isArmed: isArmed,
    beginSelfAction: beginSelfAction,
    endSelfAction: endSelfAction,
    runSelfAction: runSelfAction,
    suppressFor: suppressFor,
    classifyTouch: classifyTouch,
    handleTouch: handleTouch,
    getStats: getStats
  };
}

/**
 * Returns a derived adapter whose gesture-injecting methods are marked as self actions.
 * All other adapter members are inherited unchanged via the prototype chain.
 */
function wrapAdapterWithSelfActions(adapter, monitor) {
  if (!adapter || !monitor || typeof monitor.runSelfAction !== "function") {
    return adapter;
  }
  const wrapped = Object.create(adapter);
  for (let i = 0; i < SELF_GESTURE_METHODS.length; i += 1) {
    const name = SELF_GESTURE_METHODS[i];
    if (typeof adapter[name] !== "function") {
      continue;
    }
    const original = adapter[name];
    wrapped[name] = function () {
      const args = arguments;
      return monitor.runSelfAction(function () {
        return original.apply(adapter, args);
      });
    };
  }
  wrapped.__userInputMonitor = monitor;
  return wrapped;
}

/**
 * Android zeroes ACTION_OUTSIDE coordinates when the touched window belongs to another UID.
 * Non-zero coordinates therefore indicate a touch on one of our own (AutoJs6) windows.
 */
function isOwnWindowTouch(x, y) {
  const nx = Number(x) || 0;
  const ny = Number(y) || 0;
  return nx !== 0 || ny !== 0;
}

module.exports = {
  DEFAULT_SELF_ACTION_GRACE_MS: DEFAULT_SELF_ACTION_GRACE_MS,
  DEFAULT_RESUME_GRACE_MS: DEFAULT_RESUME_GRACE_MS,
  SELF_GESTURE_METHODS: SELF_GESTURE_METHODS,
  createUserInputMonitor: createUserInputMonitor,
  wrapAdapterWithSelfActions: wrapAdapterWithSelfActions,
  isOwnWindowTouch: isOwnWindowTouch
};
