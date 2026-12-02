"use strict";

/**
 * Accessibility-based User Demonstration Recorder
 * - Captures raw AccessibilityEvents (CLICK, TEXT_CHANGED, SCROLLED, WINDOW_STATE_CHANGED)
 * - Filters self-package overlay and Android System UI / IME events
 * - Coalesces rapid typing and scroll bursts into semantic steps
 * - Masks password fields ([MASKED_PASSWORD]) and PII before storing
 * - Records screen_transition Diff fallback when clicks are missed (WebView / custom views)
 * - Bridges recorded demonstrations to macro_compiler.compileTraceToMacro()
 */

const uiDumper = require("../perception/ui_dumper");
const demoSchema = require("./demo_schema");

const ACCESSIBILITY_EVENT_TYPES = {
  VIEW_CLICKED: 1,
  VIEW_LONG_CLICKED: 2,
  VIEW_FOCUSED: 8,
  VIEW_TEXT_CHANGED: 16,
  WINDOW_STATE_CHANGED: 32,
  WINDOW_CONTENT_CHANGED: 2048,
  VIEW_SCROLLED: 4096
};

const MASKED_PASSWORD_TOKEN = "[MASKED_PASSWORD]";

function readEventProp(obj, methodName, propName) {
  if (!obj || typeof obj !== "object") {
    return undefined;
  }
  if (methodName && typeof obj[methodName] === "function") {
    try {
      const val = obj[methodName]();
      if (val !== undefined && val !== null) {
        return val;
      }
    } catch (err) {
      // Fall through to property lookups below
    }
  }
  if (propName && obj[propName] !== undefined && obj[propName] !== null && typeof obj[propName] !== "function") {
    return obj[propName];
  }
  if (methodName && obj[methodName] !== undefined && obj[methodName] !== null && typeof obj[methodName] !== "function") {
    return obj[methodName];
  }
  return undefined;
}

function normalizeEventType(rawType) {
  let numType = null;
  if (typeof rawType === "number") {
    numType = rawType;
  } else if (rawType !== null && rawType !== undefined && typeof rawType !== "boolean") {
    const rawStr = String(rawType).trim();
    if (/^\d+$/.test(rawStr)) {
      numType = Number(rawStr);
    }
  }

  if (numType !== null) {
    if (numType === ACCESSIBILITY_EVENT_TYPES.VIEW_CLICKED) {
      return "VIEW_CLICKED";
    }
    if (numType === ACCESSIBILITY_EVENT_TYPES.VIEW_LONG_CLICKED) {
      return "VIEW_LONG_CLICKED";
    }
    if (numType === ACCESSIBILITY_EVENT_TYPES.VIEW_FOCUSED) {
      return "VIEW_FOCUSED";
    }
    if (numType === ACCESSIBILITY_EVENT_TYPES.VIEW_TEXT_CHANGED) {
      return "VIEW_TEXT_CHANGED";
    }
    if (numType === ACCESSIBILITY_EVENT_TYPES.WINDOW_STATE_CHANGED) {
      return "WINDOW_STATE_CHANGED";
    }
    if (numType === ACCESSIBILITY_EVENT_TYPES.WINDOW_CONTENT_CHANGED) {
      return "WINDOW_CONTENT_CHANGED";
    }
    if (numType === ACCESSIBILITY_EVENT_TYPES.VIEW_SCROLLED) {
      return "VIEW_SCROLLED";
    }
    return "OTHER";
  }

  const str = String(rawType || "").trim().toUpperCase();
  if (str === "TYPE_VIEW_CLICKED" || str === "VIEW_CLICKED" || str === "CLICK" || str === "TAP") {
    return "VIEW_CLICKED";
  }
  if (str === "TYPE_VIEW_LONG_CLICKED" || str === "VIEW_LONG_CLICKED" || str === "LONG_CLICK" || str === "LONG_TAP") {
    return "VIEW_LONG_CLICKED";
  }
  if (str === "TYPE_VIEW_FOCUSED" || str === "VIEW_FOCUSED" || str === "FOCUSED") {
    return "VIEW_FOCUSED";
  }
  if (str === "TYPE_VIEW_TEXT_CHANGED" || str === "VIEW_TEXT_CHANGED" || str === "TEXT_CHANGED" || str === "INPUT") {
    return "VIEW_TEXT_CHANGED";
  }
  if (str === "TYPE_WINDOW_STATE_CHANGED" || str === "WINDOW_STATE_CHANGED" || str === "WINDOW") {
    return "WINDOW_STATE_CHANGED";
  }
  if (str === "TYPE_WINDOW_CONTENT_CHANGED" || str === "WINDOW_CONTENT_CHANGED" || str === "CONTENT_CHANGED") {
    return "WINDOW_CONTENT_CHANGED";
  }
  if (str === "TYPE_VIEW_SCROLLED" || str === "VIEW_SCROLLED" || str === "SCROLLED" || str === "SCROLL") {
    return "VIEW_SCROLLED";
  }
  if (str === "BACK") {
    return "BACK";
  }
  return "OTHER";
}

function readEventTextList(rawText) {
  if (rawText === undefined || rawText === null) {
    return "";
  }
  if (typeof rawText === "string") {
    return rawText;
  }
  if (Array.isArray(rawText)) {
    return rawText
      .map(function (item) {
        return item === null || item === undefined ? "" : String(item);
      })
      .join(" ")
      .trim();
  }
  if (typeof rawText.size === "function" && typeof rawText.get === "function") {
    const parts = [];
    const len = rawText.size();
    for (let i = 0; i < len; i += 1) {
      const val = rawText.get(i);
      if (val !== null && val !== undefined) {
        parts.push(String(val));
      }
    }
    return parts.join(" ").trim();
  }
  return String(rawText);
}

function simplifyClassName(className) {
  if (!className) {
    return "";
  }
  const str = String(className);
  const idx = str.lastIndexOf(".");
  return idx !== -1 ? str.slice(idx + 1) : str;
}

function normalizeBounds(rawBounds) {
  if (!rawBounds) {
    return null;
  }
  if (Array.isArray(rawBounds) && rawBounds.length >= 4) {
    return [
      Number(rawBounds[0]) || 0,
      Number(rawBounds[1]) || 0,
      Number(rawBounds[2]) || 0,
      Number(rawBounds[3]) || 0
    ];
  }
  if (typeof rawBounds === "object") {
    return [
      Number(rawBounds.left) || 0,
      Number(rawBounds.top) || 0,
      Number(rawBounds.right) || 0,
      Number(rawBounds.bottom) || 0
    ];
  }
  return null;
}

function isValidBoundsRect(bounds) {
  return (
    Array.isArray(bounds) &&
    bounds.length >= 4 &&
    Number(bounds[2]) > Number(bounds[0]) &&
    Number(bounds[3]) > Number(bounds[1])
  );
}

function readSourceBounds(source) {
  if (!source || typeof source !== "object") {
    return null;
  }
  const direct = readEventProp(source, "bounds", "bounds");
  if (direct) {
    const norm = normalizeBounds(direct);
    if (isValidBoundsRect(norm)) {
      return norm;
    }
  }
  if (typeof source.getBoundsInScreen === "function" && typeof android !== "undefined" && android.graphics && android.graphics.Rect) {
    try {
      const rect = new android.graphics.Rect();
      source.getBoundsInScreen(rect);
      const fromRect = [Number(rect.left) || 0, Number(rect.top) || 0, Number(rect.right) || 0, Number(rect.bottom) || 0];
      if (isValidBoundsRect(fromRect)) {
        return fromRect;
      }
    } catch (err) {
      return null;
    }
  }
  return null;
}

function firstNonEmptyString(values) {
  if (!Array.isArray(values)) {
    return "";
  }
  for (let i = 0; i < values.length; i += 1) {
    const val = values[i];
    if (val === undefined || val === null) {
      continue;
    }
    const str = readEventTextList(val).trim();
    if (str) {
      return str;
    }
  }
  return "";
}

function isPasswordField(source, event) {
  const srcPwd = readEventProp(source, "isPassword", "password");
  if (srcPwd) {
    return true;
  }
  const evtPwd = readEventProp(event, "isPassword", "password");
  if (evtPwd) {
    return true;
  }
  return false;
}

function maskValue(value, isPassword, maskPii) {
  if (isPassword) {
    return MASKED_PASSWORD_TOKEN;
  }
  const str = value === undefined || value === null ? "" : String(value);
  if (!str) {
    return "";
  }
  return maskPii ? uiDumper.maskPiiText(str) : str;
}

function extractTargetSnapshot(source, event, options) {
  const opts = options || {};
  const maskPii = opts.maskPii !== undefined ? Boolean(opts.maskPii) : true;
  const pwd = isPasswordField(source, event);

  // Evaluate each candidate as a trimmed string so empty Rhino/Java CharSequence objects
  // (which are truthy in JS) do not block fallthrough to event.getText()/getContentDescription().
  const rawId = firstNonEmptyString([
    readEventProp(source, "id", "id"),
    readEventProp(source, "getViewIdResourceName", "resourceId")
  ]);
  const rawText = firstNonEmptyString([
    readEventProp(source, "text", "text"),
    readEventProp(source, "getText", "text"),
    readEventProp(event, "getText", "text")
  ]);
  const rawDesc = firstNonEmptyString([
    readEventProp(source, "desc", "desc"),
    readEventProp(source, "getContentDescription", "contentDescription"),
    readEventProp(event, "getContentDescription", "contentDescription")
  ]);
  const rawClass = firstNonEmptyString([
    readEventProp(source, "className", "className"),
    readEventProp(source, "getClassName", "className"),
    readEventProp(event, "getClassName", "className")
  ]);

  const idStr = rawId;
  const textStr = maskValue(rawText, pwd, maskPii).trim();
  const descStr = maskValue(rawDesc, false, maskPii).trim();
  const classStr = simplifyClassName(rawClass);
  const bounds = readSourceBounds(source);
  const clickable = Boolean(readEventProp(source, "clickable", "clickable") || readEventProp(source, "isClickable", "clickable"));
  const editable = Boolean(readEventProp(source, "editable", "editable") || readEventProp(source, "isEditable", "editable"));
  const scrollable = Boolean(readEventProp(source, "scrollable", "scrollable") || readEventProp(source, "isScrollable", "scrollable"));

  if (!idStr && !textStr && !descStr && !classStr && !bounds) {
    return null;
  }

  return {
    id: idStr,
    text: textStr,
    desc: descStr,
    className: classStr,
    bounds: bounds,
    clickable: clickable,
    editable: editable,
    scrollable: scrollable,
    password: pwd
  };
}

/**
 * When event.getSource() is null or lacks id/bounds (e.g., WebView or transient popup buttons),
 * enrich the snapshot by matching event text/desc/id against the current screen dump nodes.
 */
function enrichSnapshotFromDump(snapshot, dump) {
  if (!snapshot || typeof snapshot !== "object" || !dump || !Array.isArray(dump.nodes) || dump.nodes.length === 0) {
    return snapshot;
  }
  const hasId = Boolean(snapshot.id);
  const hasBounds = isValidBoundsRect(snapshot.bounds);
  if (hasId && hasBounds) {
    return snapshot;
  }

  let bestNode = null;
  let bestScore = 0;

  for (let i = 0; i < dump.nodes.length; i += 1) {
    const node = dump.nodes[i];
    if (!node || typeof node !== "object") {
      continue;
    }
    let score = 0;
    if (snapshot.id && node.id && String(node.id) === String(snapshot.id)) {
      score += 100;
    }
    if (snapshot.text && snapshot.text !== MASKED_PASSWORD_TOKEN && node.text && String(node.text).trim() === snapshot.text) {
      score += 60;
    }
    if (snapshot.desc && node.desc && String(node.desc).trim() === snapshot.desc) {
      score += 60;
    }
    if (score === 0) {
      continue;
    }
    if (snapshot.className && node.className && simplifyClassName(node.className) === snapshot.className) {
      score += 15;
    }
    if (node.clickable || node.editable) {
      score += 10;
    }
    if (isValidBoundsRect(node.bounds)) {
      score += 5;
    }
    if (score > bestScore) {
      bestScore = score;
      bestNode = node;
    }
  }

  if (!bestNode) {
    return snapshot;
  }

  return {
    id: snapshot.id || (bestNode.id ? String(bestNode.id).trim() : ""),
    text: snapshot.text || (bestNode.text ? String(bestNode.text).trim() : ""),
    desc: snapshot.desc || (bestNode.desc ? String(bestNode.desc).trim() : ""),
    className: snapshot.className || simplifyClassName(bestNode.className),
    bounds: hasBounds ? snapshot.bounds : isValidBoundsRect(bestNode.bounds) ? bestNode.bounds.slice(0, 4) : null,
    clickable: Boolean(snapshot.clickable || bestNode.clickable),
    editable: Boolean(snapshot.editable || bestNode.editable),
    scrollable: Boolean(snapshot.scrollable || bestNode.scrollable),
    password: Boolean(snapshot.password)
  };
}

/**
 * Finds the most specific (smallest-area) clickable or identifiable UI node
 * containing screen coordinates (x, y). Used when ACTION_OUTSIDE provides valid
 * non-zero coordinates on WebView/custom elements that omit VIEW_CLICKED.
 */
function findNodeSnapshotAtPoint(dump, x, y, options) {
  const opts = options || {};
  const maskPii = opts.maskPii !== undefined ? Boolean(opts.maskPii) : true;
  if (!dump || !Array.isArray(dump.nodes) || dump.nodes.length === 0) {
    return null;
  }
  const px = Number(x);
  const py = Number(y);
  if (isNaN(px) || isNaN(py) || !isFinite(px) || !isFinite(py) || (px <= 0 && py <= 0)) {
    return null;
  }

  let bestNode = null;
  let bestScore = -1;
  let bestArea = Infinity;

  for (let i = 0; i < dump.nodes.length; i += 1) {
    const node = dump.nodes[i];
    if (!node || typeof node !== "object" || !isValidBoundsRect(node.bounds)) {
      continue;
    }
    const b = node.bounds;
    const l = Number(b[0]);
    const t = Number(b[1]);
    const r = Number(b[2]);
    const bot = Number(b[3]);
    if (px < l || px > r || py < t || py > bot) {
      continue;
    }
    const area = (r - l) * (bot - t);
    const idStr = node.id ? String(node.id).trim() : "";
    const textStr = node.text ? String(node.text).trim() : "";
    const descStr = node.desc ? String(node.desc).trim() : "";
    const hasIdentity = Boolean(idStr || textStr || descStr);

    if (!node.clickable && !node.editable && !hasIdentity) {
      continue;
    }

    let score = 0;
    if (node.clickable) {
      score += 50;
    }
    if (idStr) {
      score += 30;
    }
    if (textStr || descStr) {
      score += 20;
    }

    if (score > bestScore || (score === bestScore && area < bestArea)) {
      bestScore = score;
      bestArea = area;
      bestNode = node;
    }
  }

  if (!bestNode) {
    return null;
  }

  const rawText = bestNode.text ? String(bestNode.text).trim() : "";
  const rawDesc = bestNode.desc ? String(bestNode.desc).trim() : "";
  return {
    id: bestNode.id ? String(bestNode.id).trim() : "",
    text: maskValue(rawText, false, maskPii).trim(),
    desc: maskValue(rawDesc, false, maskPii).trim(),
    className: simplifyClassName(bestNode.className),
    bounds: bestNode.bounds.slice(0, 4),
    clickable: Boolean(bestNode.clickable),
    editable: Boolean(bestNode.editable),
    scrollable: Boolean(bestNode.scrollable),
    password: false
  };
}

function buildTargetKey(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return "";
  }
  if (snapshot.id) {
    return `id:${snapshot.id}`;
  }
  if (Array.isArray(snapshot.bounds) && snapshot.bounds.length >= 4) {
    return `bounds:${snapshot.bounds.join(",")}`;
  }
  if (snapshot.desc) {
    return `desc:${snapshot.desc}`;
  }
  if (snapshot.className) {
    return `cls:${snapshot.className}`;
  }
  return "";
}

function extractScreenAnchors(dump, options) {
  const opts = options || {};
  const maxAnchors = typeof opts.maxAnchors === "number" && opts.maxAnchors > 0 ? opts.maxAnchors : 6;
  const maskPii = opts.maskPii !== undefined ? Boolean(opts.maskPii) : true;
  if (!dump || !Array.isArray(dump.nodes)) {
    return [];
  }

  const seen = {};
  const anchors = [];
  for (let i = 0; i < dump.nodes.length && anchors.length < maxAnchors; i += 1) {
    const n = dump.nodes[i];
    if (!n) {
      continue;
    }
    const candidate = (n.text && String(n.text).trim()) || (n.desc && String(n.desc).trim()) || "";
    if (!candidate) {
      continue;
    }
    const safe = maskPii ? uiDumper.maskPiiText(candidate) : candidate;
    const clipped = safe.length > 40 ? safe.slice(0, 37) + "..." : safe;
    if (!seen[clipped]) {
      seen[clipped] = true;
      anchors.push(clipped);
    }
  }
  return anchors;
}

function inferScrollDirection(event, lastScrollState) {
  const explicitDir = readEventProp(event, "direction", "direction");
  if (typeof explicitDir === "string") {
    const lower = explicitDir.trim().toLowerCase();
    if (demoSchema.VALID_SWIPE_DIRECTIONS.indexOf(lower) !== -1) {
      return lower;
    }
  }

  const scrollY = readEventProp(event, "getScrollY", "scrollY");
  const scrollX = readEventProp(event, "getScrollX", "scrollX");
  const fromIndex = readEventProp(event, "getFromIndex", "fromIndex");

  if (lastScrollState) {
    if (typeof scrollY === "number" && typeof lastScrollState.scrollY === "number" && scrollY !== lastScrollState.scrollY) {
      return scrollY > lastScrollState.scrollY ? "up" : "down";
    }
    if (typeof fromIndex === "number" && typeof lastScrollState.fromIndex === "number" && fromIndex !== lastScrollState.fromIndex) {
      return fromIndex > lastScrollState.fromIndex ? "up" : "down";
    }
    if (typeof scrollX === "number" && typeof lastScrollState.scrollX === "number" && scrollX !== lastScrollState.scrollX) {
      return scrollX > lastScrollState.scrollX ? "left" : "right";
    }
  }

  // Default scroll gesture direction (scrolling down a list = swipe up)
  return "up";
}

function hasStableSelectorAttr(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return false;
  }
  return Boolean(snapshot.id || snapshot.text || snapshot.desc || snapshot.className);
}

function buildSelectorFromSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return null;
  }
  const hasValidBounds = isValidBoundsRect(snapshot.bounds);
  const sel = {};
  if (snapshot.id) {
    sel.id = snapshot.id;
  } else if (snapshot.text && snapshot.text !== MASKED_PASSWORD_TOKEN) {
    sel.text = snapshot.text;
  } else if (snapshot.desc) {
    sel.desc = snapshot.desc;
  } else if (snapshot.className && hasValidBounds) {
    sel.className = snapshot.className;
    if (snapshot.clickable) {
      sel.clickable = true;
    }
    if (snapshot.editable) {
      sel.editable = true;
    }
  }
  if (hasValidBounds) {
    sel.bounds = snapshot.bounds.slice(0, 4);
  }
  return Object.keys(sel).length > 0 ? sel : null;
}

/**
 * Returns true if a recorded demonstration step can be compiled into a macro step.
 * Uncompilable items (empty-selector clicks/inputs, masked passwords, anchorless transitions)
 * are excluded from recorded steps so recording count matches compiled steps.
 */
function isStepCompilable(step) {
  if (!step || typeof step !== "object" || !step.eventType) {
    return false;
  }
  if (step.eventType === "launch_app") {
    return Boolean(step.packageName);
  }
  if (step.eventType === "tap" || step.eventType === "long_tap") {
    return Boolean(buildSelectorFromSnapshot(step.targetSnapshot));
  }
  if (step.eventType === "input") {
    if (step.value === MASKED_PASSWORD_TOKEN) {
      return false;
    }
    return Boolean(buildSelectorFromSnapshot(step.targetSnapshot));
  }
  if (step.eventType === "swipe" || step.eventType === "back") {
    return true;
  }
  if (step.eventType === "screen_transition") {
    return Array.isArray(step.nextScreenAnchors) && step.nextScreenAnchors.length > 0;
  }
  return false;
}

/**
 * Converts a recorded Demonstration into a trace array compatible with
 * macro_compiler.compileTraceToMacro().
 */
function demoToCompilerTrace(demo, options) {
  if (!demo || !Array.isArray(demo.steps)) {
    return [];
  }
  const opts = options || {};
  const autoLaunchApp = opts.autoLaunchApp !== false;
  const trace = [];

  if (
    autoLaunchApp &&
    typeof demo.targetPackage === "string" &&
    demo.targetPackage.trim() &&
    (!demo.steps[0] || demo.steps[0].eventType !== "launch_app")
  ) {
    trace.push({
      step: 1,
      packageName: demo.targetPackage.trim(),
      screenHash: (demo.steps[0] && demo.steps[0].screenHash) || "",
      ok: true,
      action: {
        type: "launch_app",
        packageName: demo.targetPackage.trim()
      }
    });
  }

  for (let i = 0; i < demo.steps.length; i += 1) {
    const s = demo.steps[i];
    if (!isStepCompilable(s)) {
      continue;
    }

    if (s.eventType === "launch_app" && s.packageName) {
      trace.push({
        step: trace.length + 1,
        packageName: s.packageName,
        screenHash: s.screenHash || "",
        ok: true,
        action: {
          type: "launch_app",
          packageName: s.packageName
        }
      });
    } else if (s.eventType === "tap" || s.eventType === "long_tap") {
      const sel = buildSelectorFromSnapshot(s.targetSnapshot);
      if (!sel) {
        continue;
      }
      const tapAction = {
        type: "tap",
        selector: sel
      };
      if (s.eventType === "long_tap") {
        tapAction.longClick = true;
      }
      const tapEntry = {
        step: trace.length + 1,
        packageName: s.packageName || "",
        screenHash: s.screenHash || "",
        ok: true,
        action: tapAction,
        resolvedNodeSnapshot: s.targetSnapshot || null
      };
      if (Array.isArray(s.screenAnchors) && s.screenAnchors.length > 0) {
        tapEntry.expectedScreenAnchors = s.screenAnchors.slice(0, 5);
      }
      if (Array.isArray(s.nextScreenAnchors) && s.nextScreenAnchors.length > 0) {
        tapEntry.expectedNextScreenAnchors = s.nextScreenAnchors.slice(0, 5);
      }
      trace.push(tapEntry);
    } else if (s.eventType === "input") {
      if (s.value === MASKED_PASSWORD_TOKEN) {
        // Never compile masked password placeholders as literal input values
        continue;
      }
      const sel2 = buildSelectorFromSnapshot(s.targetSnapshot);
      if (!sel2) {
        continue;
      }
      const inputAction = {
        type: "input",
        selector: sel2,
        value: String(s.value !== undefined && s.value !== null ? s.value : "")
      };
      if (s.inputMethod === "keyboard" || s.inputMethod === "inject") {
        inputAction.inputMethod = s.inputMethod;
      }
      const inputEntry = {
        step: trace.length + 1,
        packageName: s.packageName || "",
        screenHash: s.screenHash || "",
        ok: true,
        action: inputAction,
        resolvedNodeSnapshot: s.targetSnapshot || null
      };
      if (Array.isArray(s.screenAnchors) && s.screenAnchors.length > 0) {
        inputEntry.expectedScreenAnchors = s.screenAnchors.slice(0, 5);
      }
      if (Array.isArray(s.nextScreenAnchors) && s.nextScreenAnchors.length > 0) {
        inputEntry.expectedNextScreenAnchors = s.nextScreenAnchors.slice(0, 5);
      }
      trace.push(inputEntry);
    } else if (s.eventType === "swipe") {
      const swipeEntry = {
        step: trace.length + 1,
        packageName: s.packageName || "",
        screenHash: s.screenHash || "",
        ok: true,
        action: {
          type: "swipe",
          direction: s.direction || "up"
        }
      };
      if (Array.isArray(s.screenAnchors) && s.screenAnchors.length > 0) {
        swipeEntry.expectedScreenAnchors = s.screenAnchors.slice(0, 5);
      }
      if (Array.isArray(s.nextScreenAnchors) && s.nextScreenAnchors.length > 0) {
        swipeEntry.expectedNextScreenAnchors = s.nextScreenAnchors.slice(0, 5);
      }
      trace.push(swipeEntry);
    } else if (s.eventType === "back") {
      trace.push({
        step: trace.length + 1,
        packageName: s.packageName || "",
        screenHash: s.screenHash || "",
        ok: true,
        action: {
          type: "back",
          count: 1
        }
      });
    } else if (s.eventType === "screen_transition") {
      const transitionEntry = {
        step: trace.length + 1,
        packageName: s.packageName || "",
        screenHash: s.screenHash || "",
        ok: true,
        action: {
          type: "tap",
          selector: { className: "UnidentifiedElement", clickable: true },
          unidentified: true,
          recordedEventType: "screen_transition"
        },
        resolvedNodeSnapshot: null
      };
      if (Array.isArray(s.screenAnchors) && s.screenAnchors.length > 0) {
        transitionEntry.expectedScreenAnchors = s.screenAnchors.slice(0, 5);
      }
      if (Array.isArray(s.nextScreenAnchors) && s.nextScreenAnchors.length > 0) {
        transitionEntry.expectedNextScreenAnchors = s.nextScreenAnchors.slice(0, 5);
      }
      trace.push(transitionEntry);
    }
  }
  return trace;
}

function createDemoRecorder(options) {
  const opts = options || {};
  const adapter = opts.adapter;
  const maskPii = opts.maskPii !== undefined ? Boolean(opts.maskPii) : true;
  const scrollCoalesceWindowMs =
    typeof opts.scrollCoalesceWindowMs === "number" && opts.scrollCoalesceWindowMs >= 0
      ? opts.scrollCoalesceWindowMs
      : 600;
  const transitionLinkWindowMs =
    typeof opts.transitionLinkWindowMs === "number" && opts.transitionLinkWindowMs >= 0
      ? opts.transitionLinkWindowMs
      : 2000;
  const touchFallbackWindowMs =
    typeof opts.touchFallbackWindowMs === "number" && opts.touchFallbackWindowMs >= 0
      ? opts.touchFallbackWindowMs
      : 1200;
  const contentCheckThrottleMs =
    typeof opts.contentCheckThrottleMs === "number" && opts.contentCheckThrottleMs >= 0
      ? opts.contentCheckThrottleMs
      : 250;
  const onStepRecorded = typeof opts.onStepRecorded === "function" ? opts.onStepRecorded : null;

  let recording = false;
  let subscription = null;
  let touchWatcher = null;
  let startedAt = 0;
  let steps = [];
  let packagesSeen = [];
  let packagesMap = {};
  let lastScreenHash = "";
  let lastScreenAnchors = [];
  let lastPackage = "";
  let lastScrollState = null;
  let lastTouchEvent = null;
  let lastActionStepAt = 0;
  let lastContentCheckAt = 0;

  function getNow() {
    return adapter && typeof adapter.now === "function" ? adapter.now() : Date.now();
  }

  function getSelfPackageLower() {
    if (adapter && typeof adapter.getSelfPackageName === "function") {
      return String(adapter.getSelfPackageName() || "").trim().toLowerCase();
    }
    return "";
  }

  function isExcludedPackage(pkg) {
    if (!pkg) {
      return false;
    }
    const lower = String(pkg).trim().toLowerCase();
    const selfPkg = getSelfPackageLower();
    if (selfPkg && lower === selfPkg) {
      return true;
    }
    return uiDumper.isSystemUiPackage(lower);
  }

  function recordPackage(pkg) {
    const clean = String(pkg || "").trim();
    if (!clean || isExcludedPackage(clean)) {
      return;
    }
    if (!packagesMap[clean]) {
      packagesMap[clean] = true;
      packagesSeen.push(clean);
    }
  }

  function safeDumpScreen() {
    if (!adapter) {
      return null;
    }
    try {
      return uiDumper.dumpCurrentScreen(adapter, { maskPii: maskPii });
    } catch (err) {
      return null;
    }
  }

  function hasActiveTouchWindow(ts) {
    return Boolean(
      lastTouchEvent &&
        !lastTouchEvent.handled &&
        ts >= lastTouchEvent.at &&
        ts - lastTouchEvent.at <= touchFallbackWindowMs
    );
  }

  function handleOutsideTouch(touchEvt) {
    if (!recording) {
      return;
    }
    const evt = touchEvt && typeof touchEvt === "object" ? touchEvt : {};
    const at = typeof evt.at === "number" ? evt.at : getNow();
    const x = Number(evt.x) || 0;
    const y = Number(evt.y) || 0;
    let candidateSnap = null;
    let candidatePackage = "";
    let candidateHash = "";
    let candidateAnchors = [];

    if (x > 0 || y > 0) {
      const dump = safeDumpScreen();
      if (dump && !isExcludedPackage(dump.packageName)) {
        candidateSnap = findNodeSnapshotAtPoint(dump, x, y, { maskPii: maskPii });
        candidatePackage = dump.packageName || "";
        candidateHash = dump.screenHash || "";
        candidateAnchors = extractScreenAnchors(dump, { maskPii: maskPii });
      }
    }

    lastTouchEvent = {
      x: x,
      y: y,
      at: at,
      handled: false,
      candidateSnap: candidateSnap,
      candidatePackage: candidatePackage,
      candidateHash: candidateHash,
      candidateAnchors: candidateAnchors
    };
  }

  function pushStep(stepObj) {
    stepObj.seq = steps.length + 1;
    steps.push(stepObj);
    if (onStepRecorded) {
      try {
        onStepRecorded(stepObj, steps.length);
      } catch (err) {
        // Ignore UI callback error
      }
    }
  }

  function handleAccessibilityEvent(rawEvent, eventNameHint) {
    if (!recording || !rawEvent) {
      return;
    }

    let kind = normalizeEventType(readEventProp(rawEvent, "getEventType", "eventType"));
    if (kind === "OTHER" && eventNameHint) {
      kind = normalizeEventType(eventNameHint);
    }
    if (kind === "OTHER") {
      return;
    }

    const rawPkg = readEventProp(rawEvent, "getPackageName", "packageName");
    const eventPkg = rawPkg ? String(rawPkg).trim() : "";
    if (eventPkg && isExcludedPackage(eventPkg)) {
      return;
    }

    const ts =
      typeof rawEvent.timestamp === "number" ? rawEvent.timestamp : getNow();

    // Fast-exit high-frequency WebView fallback events BEFORE dumping screen when no user touch is active
    if (kind === "WINDOW_CONTENT_CHANGED") {
      if (!hasActiveTouchWindow(ts)) {
        return;
      }
      if (lastActionStepAt > 0 && ts - lastActionStepAt <= 350) {
        return;
      }
      if (lastContentCheckAt > 0 && ts - lastContentCheckAt < contentCheckThrottleMs) {
        return;
      }
      lastContentCheckAt = ts;
    }

    if (kind === "VIEW_FOCUSED") {
      if (!hasActiveTouchWindow(ts)) {
        return;
      }
      if (lastActionStepAt > 0 && ts - lastActionStepAt <= 250) {
        return;
      }
    }

    const dump = safeDumpScreen();
    const pkg = eventPkg || (dump && dump.packageName) || lastPackage || "";
    if (isExcludedPackage(pkg)) {
      return;
    }
    if (pkg) {
      recordPackage(pkg);
    }

    const screenHash = (dump && dump.screenHash) || lastScreenHash || "";
    const screenAnchors = dump ? extractScreenAnchors(dump, { maskPii: maskPii }) : lastScreenAnchors.slice();
    const source = readEventProp(rawEvent, "getSource", "source");

    if (kind === "VIEW_CLICKED" || kind === "VIEW_LONG_CLICKED") {
      const rawSnap = extractTargetSnapshot(source, rawEvent, { maskPii: maskPii });
      let snap = enrichSnapshotFromDump(rawSnap, dump);
      if ((!snap || !buildSelectorFromSnapshot(snap)) && hasActiveTouchWindow(ts) && lastTouchEvent.candidateSnap) {
        snap = lastTouchEvent.candidateSnap;
      }
      if (lastTouchEvent && ts >= lastTouchEvent.at && ts - lastTouchEvent.at <= touchFallbackWindowMs) {
        lastTouchEvent.handled = true;
      }
      if (!snap || !buildSelectorFromSnapshot(snap)) {
        lastPackage = pkg;
        lastScreenHash = screenHash;
        lastScreenAnchors = screenAnchors;
        return;
      }
      const step = {
        seq: 0,
        timestamp: ts,
        eventType: kind === "VIEW_LONG_CLICKED" ? "long_tap" : "tap",
        packageName: pkg,
        screenHash: screenHash,
        screenAnchors: screenAnchors,
        targetSnapshot: snap,
        value: null,
        direction: null,
        nextScreenHash: "",
        nextScreenAnchors: []
      };
      pushStep(step);
      lastActionStepAt = ts;
      lastPackage = pkg;
      lastScreenHash = screenHash;
      lastScreenAnchors = screenAnchors;
      return;
    }

    if (kind === "VIEW_FOCUSED") {
      const rawSnap = extractTargetSnapshot(source, rawEvent, { maskPii: maskPii });
      let snap = enrichSnapshotFromDump(rawSnap, dump);
      if ((!snap || !buildSelectorFromSnapshot(snap)) && lastTouchEvent && lastTouchEvent.candidateSnap) {
        snap = lastTouchEvent.candidateSnap;
      }
      if (!snap || snap.editable || !snap.clickable || !buildSelectorFromSnapshot(snap)) {
        return;
      }
      const focusStep = {
        seq: 0,
        timestamp: ts,
        eventType: "tap",
        packageName: pkg,
        screenHash: screenHash,
        screenAnchors: screenAnchors,
        targetSnapshot: snap,
        value: null,
        direction: null,
        nextScreenHash: "",
        nextScreenAnchors: []
      };
      pushStep(focusStep);
      lastTouchEvent.handled = true;
      lastActionStepAt = ts;
      lastPackage = pkg;
      lastScreenHash = screenHash;
      lastScreenAnchors = screenAnchors;
      return;
    }

    if (kind === "VIEW_TEXT_CHANGED") {
      const pwd = isPasswordField(source, rawEvent);
      const rawTextVal = firstNonEmptyString([
        readEventProp(rawEvent, "getText", "text"),
        readEventProp(source, "text", "text"),
        readEventProp(source, "getText", "text")
      ]);
      const safeVal = maskValue(rawTextVal, pwd, maskPii);
      const rawSnap = extractTargetSnapshot(source, rawEvent, { maskPii: maskPii });
      const snap = enrichSnapshotFromDump(rawSnap, dump);
      if (lastTouchEvent && ts >= lastTouchEvent.at && ts - lastTouchEvent.at <= touchFallbackWindowMs) {
        lastTouchEvent.handled = true;
      }
      if (!pwd && (!snap || !buildSelectorFromSnapshot(snap))) {
        lastPackage = pkg;
        lastScreenHash = screenHash;
        lastScreenAnchors = screenAnchors;
        return;
      }
      const targetKey = buildTargetKey(snap);

      let imeVisible = false;
      if (adapter && typeof adapter.getInputMethodWindowRoots === "function") {
        try {
          const imeRoots = adapter.getInputMethodWindowRoots();
          imeVisible = Array.isArray(imeRoots) && imeRoots.length > 0;
        } catch (imeErr) {
          imeVisible = false;
        }
      }
      const rawAdded = readEventProp(rawEvent, "getAddedCount", "addedCount");
      const addedCount = typeof rawAdded === "number" ? rawAdded : null;
      const detectedInputMethod =
        imeVisible ||
        (addedCount !== null && addedCount > 0 && addedCount <= 2) ||
        safeVal.length <= 2
          ? "keyboard"
          : "inject";

      // Coalesce consecutive typing into the same field
      const prev = steps.length > 0 ? steps[steps.length - 1] : null;
      if (
        prev &&
        prev.eventType === "input" &&
        prev.packageName === pkg &&
        buildTargetKey(prev.targetSnapshot) === targetKey
      ) {
        prev.value = safeVal;
        prev.timestamp = ts;
        prev.inputMethod = "keyboard";
        if (snap && hasStableSelectorAttr(snap)) {
          prev.targetSnapshot = snap;
        }
        lastActionStepAt = ts;
        lastPackage = pkg;
        lastScreenHash = screenHash;
        lastScreenAnchors = screenAnchors;
        return;
      }

      const step = {
        seq: 0,
        timestamp: ts,
        eventType: "input",
        packageName: pkg,
        screenHash: screenHash,
        screenAnchors: screenAnchors,
        targetSnapshot: snap,
        value: safeVal,
        inputMethod: detectedInputMethod,
        direction: null,
        nextScreenHash: "",
        nextScreenAnchors: []
      };
      pushStep(step);
      lastActionStepAt = ts;
      lastPackage = pkg;
      lastScreenHash = screenHash;
      lastScreenAnchors = screenAnchors;
      return;
    }

    if (kind === "VIEW_SCROLLED") {
      if (lastTouchEvent && ts >= lastTouchEvent.at && ts - lastTouchEvent.at <= touchFallbackWindowMs) {
        lastTouchEvent.handled = true;
      }
      const dir = inferScrollDirection(rawEvent, lastScrollState);
      const scrollY = readEventProp(rawEvent, "getScrollY", "scrollY");
      const scrollX = readEventProp(rawEvent, "getScrollX", "scrollX");
      const fromIndex = readEventProp(rawEvent, "getFromIndex", "fromIndex");
      lastScrollState = {
        scrollX: typeof scrollX === "number" ? scrollX : undefined,
        scrollY: typeof scrollY === "number" ? scrollY : undefined,
        fromIndex: typeof fromIndex === "number" ? fromIndex : undefined
      };

      const prev = steps.length > 0 ? steps[steps.length - 1] : null;
      if (
        prev &&
        prev.eventType === "swipe" &&
        prev.packageName === pkg &&
        ts - prev.timestamp <= scrollCoalesceWindowMs
      ) {
        prev.direction = dir;
        prev.timestamp = ts;
        prev.nextScreenHash = screenHash;
        prev.nextScreenAnchors = screenAnchors;
        lastActionStepAt = ts;
        lastPackage = pkg;
        lastScreenHash = screenHash;
        lastScreenAnchors = screenAnchors;
        return;
      }

      const snap = extractTargetSnapshot(source, rawEvent, { maskPii: maskPii });
      const step = {
        seq: 0,
        timestamp: ts,
        eventType: "swipe",
        packageName: pkg,
        screenHash: screenHash,
        screenAnchors: screenAnchors,
        targetSnapshot: snap,
        value: null,
        direction: dir,
        nextScreenHash: screenHash,
        nextScreenAnchors: screenAnchors
      };
      pushStep(step);
      lastActionStepAt = ts;
      lastPackage = pkg;
      lastScreenHash = screenHash;
      lastScreenAnchors = screenAnchors;
      return;
    }

    if (kind === "BACK") {
      pushStep({
        seq: 0,
        timestamp: ts,
        eventType: "back",
        packageName: pkg,
        screenHash: screenHash,
        screenAnchors: screenAnchors,
        targetSnapshot: null,
        value: null,
        direction: null,
        nextScreenHash: "",
        nextScreenAnchors: []
      });
      lastActionStepAt = ts;
      lastPackage = pkg;
      lastScreenHash = screenHash;
      lastScreenAnchors = screenAnchors;
      return;
    }

    if (kind === "WINDOW_CONTENT_CHANGED") {
      const hashChanged = Boolean(screenHash && lastScreenHash && screenHash !== lastScreenHash);
      const pkgChanged = Boolean(pkg && lastPackage && pkg !== lastPackage);
      if (!hashChanged && !pkgChanged) {
        return;
      }

      if (lastTouchEvent && lastTouchEvent.candidateSnap && buildSelectorFromSnapshot(lastTouchEvent.candidateSnap)) {
        pushStep({
          seq: 0,
          timestamp: ts,
          eventType: "tap",
          packageName: lastTouchEvent.candidatePackage || pkg,
          screenHash: lastTouchEvent.candidateHash || lastScreenHash,
          screenAnchors:
            lastTouchEvent.candidateAnchors && lastTouchEvent.candidateAnchors.length > 0
              ? lastTouchEvent.candidateAnchors.slice()
              : lastScreenAnchors.slice(),
          targetSnapshot: lastTouchEvent.candidateSnap,
          value: null,
          direction: null,
          nextScreenHash: screenHash,
          nextScreenAnchors: screenAnchors
        });
        lastTouchEvent.handled = true;
        lastActionStepAt = ts;
      } else if (screenAnchors.length > 0) {
        pushStep({
          seq: 0,
          timestamp: ts,
          eventType: "screen_transition",
          packageName: pkg,
          screenHash: lastScreenHash,
          screenAnchors: lastScreenAnchors.slice(),
          targetSnapshot: null,
          value: null,
          direction: null,
          nextScreenHash: screenHash,
          nextScreenAnchors: screenAnchors
        });
        lastTouchEvent.handled = true;
        lastActionStepAt = ts;
      }

      lastPackage = pkg || lastPackage;
      lastScreenHash = screenHash || lastScreenHash;
      if (screenAnchors.length > 0) {
        lastScreenAnchors = screenAnchors;
      }
      return;
    }

    if (kind === "WINDOW_STATE_CHANGED") {
      const prev = steps.length > 0 ? steps[steps.length - 1] : null;
      const hashChanged = Boolean(screenHash && screenHash !== lastScreenHash);
      const pkgChanged = Boolean(pkg && lastPackage && pkg !== lastPackage);

      // Attach post-action screen transition info to recent user action
      if (
        prev &&
        prev.eventType !== "screen_transition" &&
        !prev.nextScreenHash &&
        ts - prev.timestamp <= transitionLinkWindowMs &&
        (hashChanged || pkgChanged)
      ) {
        prev.nextScreenHash = screenHash;
        prev.nextScreenAnchors = screenAnchors;
      } else if ((hashChanged || pkgChanged) && hasActiveTouchWindow(ts) && lastTouchEvent.candidateSnap && buildSelectorFromSnapshot(lastTouchEvent.candidateSnap)) {
        pushStep({
          seq: 0,
          timestamp: ts,
          eventType: "tap",
          packageName: lastTouchEvent.candidatePackage || pkg,
          screenHash: lastTouchEvent.candidateHash || lastScreenHash,
          screenAnchors:
            lastTouchEvent.candidateAnchors && lastTouchEvent.candidateAnchors.length > 0
              ? lastTouchEvent.candidateAnchors.slice()
              : lastScreenAnchors.slice(),
          targetSnapshot: lastTouchEvent.candidateSnap,
          value: null,
          direction: null,
          nextScreenHash: screenHash,
          nextScreenAnchors: screenAnchors
        });
        lastTouchEvent.handled = true;
        lastActionStepAt = ts;
      } else if ((hashChanged || pkgChanged) && screenAnchors.length > 0) {
        // Diff fallback when a click event was missed (e.g., WebView or custom canvas)
        pushStep({
          seq: 0,
          timestamp: ts,
          eventType: "screen_transition",
          packageName: pkg,
          screenHash: lastScreenHash,
          screenAnchors: lastScreenAnchors.slice(),
          targetSnapshot: null,
          value: null,
          direction: null,
          nextScreenHash: screenHash,
          nextScreenAnchors: screenAnchors
        });
        if (lastTouchEvent && ts >= lastTouchEvent.at && ts - lastTouchEvent.at <= touchFallbackWindowMs) {
          lastTouchEvent.handled = true;
        }
      }

      lastPackage = pkg || lastPackage;
      lastScreenHash = screenHash || lastScreenHash;
      if (screenAnchors.length > 0) {
        lastScreenAnchors = screenAnchors;
      }
    }
  }

  function start() {
    if (recording) {
      return { ok: false, reason: "already_recording" };
    }

    recording = true;
    startedAt = getNow();
    steps = [];
    packagesSeen = [];
    packagesMap = {};
    lastScrollState = null;
    lastTouchEvent = null;
    lastActionStepAt = 0;
    lastContentCheckAt = 0;

    const initialDump = safeDumpScreen();
    lastPackage = (initialDump && initialDump.packageName) || "";
    lastScreenHash = (initialDump && initialDump.screenHash) || "";
    lastScreenAnchors = initialDump ? extractScreenAnchors(initialDump, { maskPii: maskPii }) : [];
    if (lastPackage) {
      recordPackage(lastPackage);
    }

    if (adapter && typeof adapter.startAccessibilityEventListener === "function") {
      subscription = adapter.startAccessibilityEventListener(handleAccessibilityEvent);
    }
    if (adapter && typeof adapter.startOutsideTouchWatcher === "function") {
      try {
        touchWatcher = adapter.startOutsideTouchWatcher(handleOutsideTouch);
      } catch (touchErr) {
        touchWatcher = null;
      }
    }

    return {
      ok: true,
      startedAt: startedAt,
      initialPackage: lastPackage,
      listenerAttached: Boolean(subscription),
      touchWatcherAttached: Boolean(touchWatcher)
    };
  }

  function stop(meta) {
    const wasRecording = recording;
    recording = false;

    if (subscription && adapter && typeof adapter.stopAccessibilityEventListener === "function") {
      adapter.stopAccessibilityEventListener(subscription);
    }
    subscription = null;

    if (touchWatcher && adapter && typeof adapter.stopOutsideTouchWatcher === "function") {
      try {
        adapter.stopOutsideTouchWatcher(touchWatcher);
      } catch (stopTouchErr) {
        // Ignore stop errors
      }
    }
    touchWatcher = null;
    lastTouchEvent = null;

    const info = meta || {};
    const finishedAt = getNow();
    const targetPackage =
      (info.targetPackage && String(info.targetPackage).trim()) ||
      (packagesSeen.length > 0 ? packagesSeen[0] : lastPackage) ||
      "";
    const defaultTitle = targetPackage
      ? `${targetPackage} 녹화 (${new Date(finishedAt).toISOString().slice(11, 19)})`
      : `녹화 (${new Date(finishedAt).toISOString().slice(11, 19)})`;

    const demo = {
      demoSchemaVersion: demoSchema.DEMO_SCHEMA_VERSION,
      id: info.id ? String(info.id).trim() : `demo_${finishedAt}`,
      title: info.title && String(info.title).trim() ? String(info.title).trim() : defaultTitle,
      userNote: info.userNote ? String(info.userNote).trim() : "",
      targetPackage: targetPackage,
      packages: packagesSeen.slice(),
      createdAt: new Date(finishedAt).toISOString(),
      steps: steps.slice()
    };

    return {
      ok: wasRecording && demo.steps.length > 0,
      wasRecording: wasRecording,
      stepCount: demo.steps.length,
      demonstration: demo
    };
  }

  function isRecording() {
    return recording;
  }

  function getStepCount() {
    return steps.length;
  }

  return {
    start: start,
    stop: stop,
    isRecording: isRecording,
    getStepCount: getStepCount,
    handleAccessibilityEvent: handleAccessibilityEvent,
    handleOutsideTouch: handleOutsideTouch
  };
}

module.exports = {
  ACCESSIBILITY_EVENT_TYPES: ACCESSIBILITY_EVENT_TYPES,
  MASKED_PASSWORD_TOKEN: MASKED_PASSWORD_TOKEN,
  normalizeEventType: normalizeEventType,
  extractScreenAnchors: extractScreenAnchors,
  findNodeSnapshotAtPoint: findNodeSnapshotAtPoint,
  isStepCompilable: isStepCompilable,
  demoToCompilerTrace: demoToCompilerTrace,
  createDemoRecorder: createDemoRecorder
};
