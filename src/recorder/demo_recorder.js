"use strict";

/**
 * Accessibility-based User Demonstration Recorder
 * - Captures raw AccessibilityEvents (CLICK, LONG_CLICK, TEXT_CHANGED, SCROLLED, WINDOW_STATE_CHANGED)
 * - Unwraps AutoJs6 AccessibilityEventWrapper.raw and extracts event.source before screen dumps
 * - Enriches label-less clickable View containers from child/contained dump nodes
 * - Coalesces rapid typing and scroll bursts into semantic steps
 * - Masks password fields ([MASKED_PASSWORD]) and PII before storing
 * - Bridges recorded demonstrations to macro_compiler.compileTraceToMacro()
 */

const uiDumper = require("../perception/ui_dumper");
const demoSchema = require("./demo_schema");

const ACCESSIBILITY_EVENT_TYPES = {
  VIEW_CLICKED: 1,
  VIEW_LONG_CLICKED: 2,
  VIEW_TEXT_CHANGED: 16,
  WINDOW_STATE_CHANGED: 32,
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

function getUnderlyingRawEvent(event) {
  if (!event || typeof event !== "object") {
    return null;
  }
  const inner = readEventProp(event, "getRaw", "raw");
  if (inner && typeof inner === "object" && inner !== event) {
    return inner;
  }
  return null;
}

function readRawOrEventProp(event, methodName, propName) {
  const direct = readEventProp(event, methodName, propName);
  if (direct !== undefined && direct !== null) {
    return direct;
  }
  const inner = getUnderlyingRawEvent(event);
  if (inner) {
    return readEventProp(inner, methodName, propName);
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
    if (numType === ACCESSIBILITY_EVENT_TYPES.VIEW_TEXT_CHANGED) {
      return "VIEW_TEXT_CHANGED";
    }
    if (numType === ACCESSIBILITY_EVENT_TYPES.WINDOW_STATE_CHANGED) {
      return "WINDOW_STATE_CHANGED";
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
  if (str === "TYPE_VIEW_TEXT_CHANGED" || str === "VIEW_TEXT_CHANGED" || str === "TEXT_CHANGED" || str === "INPUT") {
    return "VIEW_TEXT_CHANGED";
  }
  if (str === "TYPE_WINDOW_STATE_CHANGED" || str === "WINDOW_STATE_CHANGED" || str === "WINDOW") {
    return "WINDOW_STATE_CHANGED";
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
  const evtPwd = readRawOrEventProp(event, "isPassword", "password");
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

function readNodeChildCount(node) {
  if (!node || typeof node !== "object") {
    return 0;
  }
  try {
    if (typeof node.childCount === "function") {
      return Number(node.childCount()) || 0;
    }
    if (typeof node.getChildCount === "function") {
      return Number(node.getChildCount()) || 0;
    }
    if (Array.isArray(node.children)) {
      return node.children.length;
    }
  } catch (err) {
    return 0;
  }
  return 0;
}

function readNodeChildAt(node, idx) {
  if (!node || typeof node !== "object") {
    return null;
  }
  try {
    if (typeof node.child === "function") {
      return node.child(idx);
    }
    if (typeof node.getChild === "function") {
      return node.getChild(idx);
    }
    if (Array.isArray(node.children)) {
      return node.children[idx] || null;
    }
  } catch (err) {
    return null;
  }
  return null;
}

/**
 * Collects a representative text/desc label from direct descendants of a label-less
 * clickable container (common in Jetpack Compose / custom Views where a parent View(click)
 * wraps a TextView or View(desc=...)). Aborts if too many distinct labels exist (full-screen container).
 */
function collectSourceDescendantLabels(source) {
  if (!source || typeof source !== "object") {
    return { text: "", desc: "" };
  }
  const MAX_DEPTH = 4;
  const MAX_VISITED = 16;
  const MAX_DISTINCT_LABELS = 3;

  let visited = 0;
  let firstText = "";
  let firstDesc = "";
  let distinctCount = 0;
  const seenLabels = {};

  function walk(node, depth) {
    if (!node || depth > MAX_DEPTH || visited >= MAX_VISITED || distinctCount > MAX_DISTINCT_LABELS) {
      return;
    }
    const count = readNodeChildCount(node);
    for (let i = 0; i < count; i += 1) {
      if (visited >= MAX_VISITED || distinctCount > MAX_DISTINCT_LABELS) {
        return;
      }
      const child = readNodeChildAt(node, i);
      if (!child) {
        continue;
      }
      visited += 1;
      const t = firstNonEmptyString([
        readEventProp(child, "text", "text"),
        readEventProp(child, "getText", "text")
      ]);
      const d = firstNonEmptyString([
        readEventProp(child, "desc", "desc"),
        readEventProp(child, "getContentDescription", "contentDescription")
      ]);
      if (t) {
        if (!firstText) {
          firstText = t;
        }
        if (!seenLabels["t:" + t]) {
          seenLabels["t:" + t] = true;
          distinctCount += 1;
        }
      }
      if (d) {
        if (!firstDesc) {
          firstDesc = d;
        }
        if (!seenLabels["d:" + d]) {
          seenLabels["d:" + d] = true;
          distinctCount += 1;
        }
      }
      walk(child, depth + 1);
    }
  }

  walk(source, 1);
  if (distinctCount > MAX_DISTINCT_LABELS) {
    return { text: "", desc: "" };
  }
  return { text: firstText, desc: firstDesc };
}

function isBoundsContainedIn(inner, outer, tolerancePx) {
  if (!isValidBoundsRect(inner) || !isValidBoundsRect(outer)) {
    return false;
  }
  const tol = typeof tolerancePx === "number" && tolerancePx >= 0 ? tolerancePx : 8;
  return (
    inner[0] >= outer[0] - tol &&
    inner[1] >= outer[1] - tol &&
    inner[2] <= outer[2] + tol &&
    inner[3] <= outer[3] + tol
  );
}

function extractTargetSnapshot(source, event, options) {
  const opts = options || {};
  const maskPii = opts.maskPii !== undefined ? Boolean(opts.maskPii) : true;
  const pwd = isPasswordField(source, event);

  // Evaluate each candidate as a trimmed string so empty Rhino/Java CharSequence objects
  // (which are truthy in JS) do not block fallthrough to event.raw.getText()/getContentDescription().
  const rawId = firstNonEmptyString([
    readEventProp(source, "id", "id"),
    readEventProp(source, "getViewIdResourceName", "resourceId")
  ]);
  let rawText = firstNonEmptyString([
    readEventProp(source, "text", "text"),
    readEventProp(source, "getText", "text"),
    readRawOrEventProp(event, "getText", "text")
  ]);
  let rawDesc = firstNonEmptyString([
    readEventProp(source, "desc", "desc"),
    readEventProp(source, "getContentDescription", "contentDescription"),
    readRawOrEventProp(event, "getContentDescription", "contentDescription")
  ]);
  const rawClass = firstNonEmptyString([
    readEventProp(source, "className", "className"),
    readEventProp(source, "getClassName", "className"),
    readRawOrEventProp(event, "getClassName", "className")
  ]);

  if (!pwd && !rawText && !rawDesc && source) {
    const childLabels = collectSourceDescendantLabels(source);
    if (childLabels.text) {
      rawText = childLabels.text;
    }
    if (childLabels.desc) {
      rawDesc = childLabels.desc;
    }
  }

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
 * When event.getSource() is null or lacks id/bounds/labels (e.g., Compose View(click) wrappers
 * or transient popup buttons), enrich the snapshot against the screen dump nodes by:
 * 1) id/text/desc matching (to recover missing bounds/id), or
 * 2) bounds containment matching (to recover inner TextView/desc label for a label-less View(click)).
 */
function enrichSnapshotFromDump(snapshot, dump) {
  if (!snapshot || typeof snapshot !== "object" || !dump || !Array.isArray(dump.nodes) || dump.nodes.length === 0) {
    return snapshot;
  }
  const hasId = Boolean(snapshot.id);
  const hasLabel = Boolean((snapshot.text && snapshot.text !== MASKED_PASSWORD_TOKEN) || snapshot.desc);
  const hasBounds = isValidBoundsRect(snapshot.bounds);
  if (hasId && hasBounds) {
    return snapshot;
  }

  // Path 1: label-less container with valid bounds -> look up contained label node(s) in dump
  if (hasBounds && !hasId && !hasLabel && !snapshot.editable && !snapshot.password) {
    const containedLabeled = [];
    for (let k = 0; k < dump.nodes.length; k += 1) {
      const cand = dump.nodes[k];
      if (!cand || typeof cand !== "object" || !isValidBoundsRect(cand.bounds)) {
        continue;
      }
      const cText = cand.text ? String(cand.text).trim() : "";
      const cDesc = cand.desc ? String(cand.desc).trim() : "";
      if (!cText && !cDesc) {
        continue;
      }
      if (isBoundsContainedIn(cand.bounds, snapshot.bounds, 8)) {
        containedLabeled.push({ node: cand, text: cText, desc: cDesc });
        if (containedLabeled.length > 3) {
          break;
        }
      }
    }
    if (containedLabeled.length >= 1 && containedLabeled.length <= 3) {
      let pickedText = "";
      let pickedDesc = "";
      let pickedId = "";
      for (let m = 0; m < containedLabeled.length; m += 1) {
        if (!pickedText && containedLabeled[m].text) {
          pickedText = containedLabeled[m].text;
        }
        if (!pickedDesc && containedLabeled[m].desc) {
          pickedDesc = containedLabeled[m].desc;
        }
        if (!pickedId && containedLabeled[m].node.id) {
          pickedId = String(containedLabeled[m].node.id).trim();
        }
      }
      if (pickedText || pickedDesc || pickedId) {
        return {
          id: snapshot.id || pickedId,
          text: snapshot.text || pickedText,
          desc: snapshot.desc || pickedDesc,
          className: snapshot.className,
          bounds: snapshot.bounds.slice(0, 4),
          clickable: Boolean(snapshot.clickable),
          editable: Boolean(snapshot.editable),
          scrollable: Boolean(snapshot.scrollable),
          password: Boolean(snapshot.password)
        };
      }
    }
  }

  // Path 2: match by id/text/desc to recover missing bounds or id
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

function hasStrongSnapshotIdentity(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return false;
  }
  return Boolean(
    snapshot.id ||
      (snapshot.text && snapshot.text !== MASKED_PASSWORD_TOKEN) ||
      snapshot.desc
  );
}

/**
 * Matches a screen point (x, y) from the transparent capture plate against dump.nodes.
 * Prefers the smallest clickable/editable container enclosing (x, y), ignores full-screen
 * root layouts, and pulls child TextView/desc labels via enrichSnapshotFromDump().
 */
function findNodeSnapshotAtPoint(dump, x, y, options) {
  const opts = options || {};
  const px = Number(x);
  const py = Number(y);
  if (
    !dump ||
    !Array.isArray(dump.nodes) ||
    dump.nodes.length === 0 ||
    isNaN(px) ||
    isNaN(py)
  ) {
    return { snapshot: null, hasStrongIdentity: false };
  }

  const metrics = opts.screenMetrics || { width: 1080, height: 2400 };
  const screenW = Number(metrics.width) > 0 ? Number(metrics.width) : 1080;
  const screenH = Number(metrics.height) > 0 ? Number(metrics.height) : 2400;
  const screenArea = screenW * screenH;
  const tol = 4;

  let bestInteractive = null;
  let bestInteractiveArea = Infinity;
  let bestLabeled = null;
  let bestLabeledArea = Infinity;

  for (let i = 0; i < dump.nodes.length; i += 1) {
    const n = dump.nodes[i];
    if (!n || typeof n !== "object" || !isValidBoundsRect(n.bounds) || n.enabled === false) {
      continue;
    }
    const l = Number(n.bounds[0]);
    const t = Number(n.bounds[1]);
    const r = Number(n.bounds[2]);
    const b = Number(n.bounds[3]);
    if (px < l - tol || px > r + tol || py < t - tol || py > b + tol) {
      continue;
    }
    const w = r - l;
    const h = b - t;
    const area = w * h;
    // Skip full-screen / huge scroll containers
    if (area >= screenArea * 0.6 || (w >= screenW * 0.95 && h >= screenH * 0.6)) {
      continue;
    }
    if (n.clickable || n.editable) {
      if (area < bestInteractiveArea) {
        bestInteractiveArea = area;
        bestInteractive = n;
      }
    } else if (n.id || n.text || n.desc) {
      if (area < bestLabeledArea) {
        bestLabeledArea = area;
        bestLabeled = n;
      }
    }
  }

  const picked = bestInteractive || bestLabeled;
  if (!picked) {
    return { snapshot: null, hasStrongIdentity: false };
  }

  const rawSnap = {
    id: picked.id ? String(picked.id).trim() : "",
    text: picked.text ? String(picked.text).trim() : "",
    desc: picked.desc ? String(picked.desc).trim() : "",
    className: simplifyClassName(picked.className),
    bounds: picked.bounds.slice(0, 4),
    clickable: Boolean(picked.clickable),
    editable: Boolean(picked.editable),
    scrollable: Boolean(picked.scrollable),
    password: false
  };

  const enriched = enrichSnapshotFromDump(rawSnap, dump);
  return {
    snapshot: enriched,
    hasStrongIdentity: hasStrongSnapshotIdentity(enriched)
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
  const explicitDir = readRawOrEventProp(event, "direction", "direction");
  if (typeof explicitDir === "string") {
    const lower = explicitDir.trim().toLowerCase();
    if (demoSchema.VALID_SWIPE_DIRECTIONS.indexOf(lower) !== -1) {
      return lower;
    }
  }

  const scrollY = readRawOrEventProp(event, "getScrollY", "scrollY");
  const scrollX = readRawOrEventProp(event, "getScrollX", "scrollX");
  const fromIndex = readRawOrEventProp(event, "getFromIndex", "fromIndex");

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
      if (s.needsUiUpgrade === true) {
        tapAction.needsUiUpgrade = true;
      }
      if (Array.isArray(s.recordedPoint) && s.recordedPoint.length >= 2) {
        tapAction.recordedPoint = [
          Math.round(Number(s.recordedPoint[0]) || 0),
          Math.round(Number(s.recordedPoint[1]) || 0)
        ];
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
      const swipeAction = {
        type: "swipe",
        direction: s.direction || "up"
      };
      if (Array.isArray(s.from) && s.from.length >= 2 && Array.isArray(s.to) && s.to.length >= 2) {
        swipeAction.from = [Math.round(Number(s.from[0]) || 0), Math.round(Number(s.from[1]) || 0)];
        swipeAction.to = [Math.round(Number(s.to[0]) || 0), Math.round(Number(s.to[1]) || 0)];
      }
      if (typeof s.durationMs === "number" && s.durationMs > 0) {
        swipeAction.durationMs = Math.round(s.durationMs);
      }
      const swipeEntry = {
        step: trace.length + 1,
        packageName: s.packageName || "",
        screenHash: s.screenHash || "",
        ok: true,
        action: swipeAction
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
  const onStepRecorded = typeof opts.onStepRecorded === "function" ? opts.onStepRecorded : null;
  const onEventDiagnostic =
    typeof opts.onEventDiagnostic === "function" ? opts.onEventDiagnostic : null;
  const getPlateExcludeRects =
    typeof opts.getPlateExcludeRects === "function" ? opts.getPlateExcludeRects : null;
  const plateDedupeWindowMs =
    typeof opts.plateDedupeWindowMs === "number" && opts.plateDedupeWindowMs >= 0
      ? opts.plateDedupeWindowMs
      : 650;

  let recording = false;
  let subscription = null;
  let touchPlate = null;
  let startedAt = 0;
  let steps = [];
  let packagesSeen = [];
  let packagesMap = {};
  let lastDump = null;
  let lastScreenHash = "";
  let lastScreenAnchors = [];
  let lastPackage = "";
  let lastScrollState = null;
  let lastPlateGesture = null;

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

  function getCurrentPackageSafe() {
    if (adapter && typeof adapter.getCurrentPackage === "function") {
      try {
        return String(adapter.getCurrentPackage() || "").trim();
      } catch (err) {
        return "";
      }
    }
    return "";
  }

  function isExcludedHitWindow(hitWin) {
    if (!hitWin || typeof hitWin !== "object") {
      return false;
    }
    const winPkg = hitWin.packageName ? String(hitWin.packageName).trim() : "";
    if (winPkg && isExcludedPackage(winPkg)) {
      return true;
    }
    const winType = Number(hitWin.type) || 0;
    // TYPE_INPUT_METHOD (2) and TYPE_ACCESSIBILITY_OVERLAY (4) are never recorded as raw taps
    if (winType === 2 || winType === 4) {
      return true;
    }
    // TYPE_SYSTEM (3) without an explicit non-excluded app package (status bar, nav bar, overlays)
    if (winType === 3 && !winPkg) {
      return true;
    }
    return false;
  }

  function isPointInPlateExcludeRects(px, py) {
    if (!getPlateExcludeRects) {
      return false;
    }
    try {
      const rects = getPlateExcludeRects();
      if (!Array.isArray(rects)) {
        return false;
      }
      for (let i = 0; i < rects.length; i += 1) {
        const r = rects[i];
        if (
          Array.isArray(r) &&
          r.length >= 4 &&
          px >= Number(r[0]) &&
          py >= Number(r[1]) &&
          px <= Number(r[2]) &&
          py <= Number(r[3])
        ) {
          return true;
        }
      }
    } catch (err) {
      return false;
    }
    return false;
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

  function emitDiagnostic(info) {
    if (!onEventDiagnostic) {
      return;
    }
    try {
      onEventDiagnostic(info);
    } catch (err) {
      // Ignore diagnostic listener error
    }
  }

  function enrichWithFallbackDumps(rawSnap, currentDump, previousDump) {
    let snap = enrichSnapshotFromDump(rawSnap, currentDump);
    if (!snap || typeof snap !== "object") {
      return snap;
    }
    const hasBounds = isValidBoundsRect(snap.bounds);
    const hasLabelOrId = Boolean(
      snap.id || (snap.text && snap.text !== MASKED_PASSWORD_TOKEN) || snap.desc
    );
    if ((!hasBounds || !hasLabelOrId) && previousDump && previousDump !== currentDump) {
      snap = enrichSnapshotFromDump(snap, previousDump);
    }
    return snap;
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

    let kind = normalizeEventType(readRawOrEventProp(rawEvent, "getEventType", "eventType"));
    if (kind === "OTHER" && eventNameHint) {
      kind = normalizeEventType(eventNameHint);
    }
    if (kind === "OTHER") {
      return;
    }

    const rawPkg = readRawOrEventProp(rawEvent, "getPackageName", "packageName");
    const eventPkg = rawPkg ? String(rawPkg).trim() : "";
    if (eventPkg && isExcludedPackage(eventPkg)) {
      return;
    }

    const ts =
      typeof rawEvent.timestamp === "number" ? rawEvent.timestamp : getNow();

    // Extract source & target snapshot BEFORE safeDumpScreen():
    // AutoJs6's AccessibilityEventWrapper.source is lazily resolved and can turn null/stale
    // if the screen transitions while a full UI tree dump is running.
    const source = readRawOrEventProp(rawEvent, "getSource", "source");
    const rawSourcePkg = readEventProp(source, "getPackageName", "packageName");
    const sourcePkg = rawSourcePkg ? String(rawSourcePkg).trim() : "";
    if (sourcePkg && isExcludedPackage(sourcePkg)) {
      return;
    }
    let preExtractedSnap = null;
    let preExtractedPwd = false;
    let preExtractedTextVal = "";
    let preExtractedAddedCount = null;

    if (kind === "VIEW_CLICKED" || kind === "VIEW_LONG_CLICKED" || kind === "VIEW_SCROLLED") {
      preExtractedSnap = extractTargetSnapshot(source, rawEvent, { maskPii: maskPii });
    } else if (kind === "VIEW_TEXT_CHANGED") {
      preExtractedPwd = isPasswordField(source, rawEvent);
      preExtractedTextVal = firstNonEmptyString([
        readRawOrEventProp(rawEvent, "getText", "text"),
        readEventProp(source, "text", "text"),
        readEventProp(source, "getText", "text")
      ]);
      const rawAdded = readRawOrEventProp(rawEvent, "getAddedCount", "addedCount");
      preExtractedAddedCount = typeof rawAdded === "number" ? rawAdded : null;
      preExtractedSnap = extractTargetSnapshot(source, rawEvent, { maskPii: maskPii });
    }

    const prevDump = lastDump;
    const dump = safeDumpScreen();
    const dumpPkg = dump && dump.packageName ? String(dump.packageName).trim() : "";
    if (!eventPkg && !sourcePkg && !dumpPkg && isExcludedPackage(getCurrentPackageSafe())) {
      return;
    }
    const pkg = eventPkg || sourcePkg || dumpPkg || lastPackage || "";
    if (isExcludedPackage(pkg)) {
      return;
    }
    if (pkg) {
      recordPackage(pkg);
    }

    const screenHash = (dump && dump.screenHash) || lastScreenHash || "";
    const screenAnchors = dump ? extractScreenAnchors(dump, { maskPii: maskPii }) : lastScreenAnchors.slice();

    if (kind === "VIEW_CLICKED" || kind === "VIEW_LONG_CLICKED") {
      const snap = enrichWithFallbackDumps(preExtractedSnap, dump, prevDump);
      if (
        lastPlateGesture &&
        (lastPlateGesture.type === "tap" || lastPlateGesture.type === "long_tap") &&
        ts >= lastPlateGesture.at &&
        ts - lastPlateGesture.at <= plateDedupeWindowMs
      ) {
        const plateStep = steps[lastPlateGesture.stepIndex];
        if (plateStep && plateStep.needsUiUpgrade && hasStrongSnapshotIdentity(snap)) {
          plateStep.targetSnapshot = snap;
          plateStep.needsUiUpgrade = false;
        }
        if (dump) {
          lastDump = dump;
        }
        lastPackage = pkg;
        lastScreenHash = screenHash;
        lastScreenAnchors = screenAnchors;
        return;
      }
      if (!snap || !buildSelectorFromSnapshot(snap)) {
        emitDiagnostic({
          kind: kind,
          reason: "empty_selector",
          packageName: pkg,
          hasSource: Boolean(source),
          className: (snap && snap.className) || ""
        });
        if (dump) {
          lastDump = dump;
        }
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
      if (dump) {
        lastDump = dump;
      }
      lastPackage = pkg;
      lastScreenHash = screenHash;
      lastScreenAnchors = screenAnchors;
      return;
    }

    if (kind === "VIEW_TEXT_CHANGED") {
      const pwd = preExtractedPwd;
      const safeVal = maskValue(preExtractedTextVal, pwd, maskPii);
      const snap = enrichWithFallbackDumps(preExtractedSnap, dump, prevDump);
      if (!pwd && (!snap || !buildSelectorFromSnapshot(snap))) {
        emitDiagnostic({
          kind: kind,
          reason: "empty_selector",
          packageName: pkg,
          hasSource: Boolean(source),
          className: (snap && snap.className) || ""
        });
        if (dump) {
          lastDump = dump;
        }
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
      const addedCount = preExtractedAddedCount;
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
        if (dump) {
          lastDump = dump;
        }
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
      if (dump) {
        lastDump = dump;
      }
      lastPackage = pkg;
      lastScreenHash = screenHash;
      lastScreenAnchors = screenAnchors;
      return;
    }

    if (kind === "VIEW_SCROLLED") {
      if (
        lastPlateGesture &&
        lastPlateGesture.type === "swipe" &&
        ts >= lastPlateGesture.at &&
        ts - lastPlateGesture.at <= plateDedupeWindowMs
      ) {
        if (dump) {
          lastDump = dump;
        }
        lastPackage = pkg;
        lastScreenHash = screenHash;
        lastScreenAnchors = screenAnchors;
        return;
      }
      const dir = inferScrollDirection(rawEvent, lastScrollState);
      const scrollY = readRawOrEventProp(rawEvent, "getScrollY", "scrollY");
      const scrollX = readRawOrEventProp(rawEvent, "getScrollX", "scrollX");
      const fromIndex = readRawOrEventProp(rawEvent, "getFromIndex", "fromIndex");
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
        if (dump) {
          lastDump = dump;
        }
        lastPackage = pkg;
        lastScreenHash = screenHash;
        lastScreenAnchors = screenAnchors;
        return;
      }

      const step = {
        seq: 0,
        timestamp: ts,
        eventType: "swipe",
        packageName: pkg,
        screenHash: screenHash,
        screenAnchors: screenAnchors,
        targetSnapshot: preExtractedSnap,
        value: null,
        direction: dir,
        nextScreenHash: screenHash,
        nextScreenAnchors: screenAnchors
      };
      pushStep(step);
      if (dump) {
        lastDump = dump;
      }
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
      if (dump) {
        lastDump = dump;
      }
      lastPackage = pkg;
      lastScreenHash = screenHash;
      lastScreenAnchors = screenAnchors;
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
      } else if ((hashChanged || pkgChanged) && screenAnchors.length > 0) {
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
        emitDiagnostic({
          kind: "WINDOW_STATE_CHANGED",
          reason: "transition_without_click",
          packageName: pkg,
          nextAnchor: screenAnchors[0] || ""
        });
      }

      if (dump) {
        lastDump = dump;
      }
      lastPackage = pkg || lastPackage;
      lastScreenHash = screenHash || lastScreenHash;
      if (screenAnchors.length > 0) {
        lastScreenAnchors = screenAnchors;
      }
    }
  }

  function handlePlateGesture(gesture) {
    if (!recording || !gesture || typeof gesture !== "object") {
      return;
    }
    const ts = typeof gesture.timestamp === "number" ? gesture.timestamp : getNow();
    const isSwipe = gesture.type === "swipe";
    const primaryX = isSwipe
      ? Math.round(Number(Array.isArray(gesture.from) ? gesture.from[0] : 0) || 0)
      : Math.round(Number(gesture.x) || 0);
    const primaryY = isSwipe
      ? Math.round(Number(Array.isArray(gesture.from) ? gesture.from[1] : 0) || 0)
      : Math.round(Number(gesture.y) || 0);

    // Layer 1: explicit overlay exclude rects (floating dock, windowed panel, fullscreen panel)
    if (isPointInPlateExcludeRects(primaryX, primaryY)) {
      return;
    }
    if (
      isSwipe &&
      Array.isArray(gesture.to) &&
      gesture.to.length >= 2 &&
      isPointInPlateExcludeRects(
        Math.round(Number(gesture.to[0]) || 0),
        Math.round(Number(gesture.to[1]) || 0)
      )
    ) {
      return;
    }

    // Layer 2: Z-order AccessibilityWindow hit-test (covers floating dock, windowed panel,
    // fullscreen macro app, settings/dialogs, System UI, and software keyboard IME)
    let hitWin = null;
    if (gesture.hitWindow !== undefined) {
      hitWin = gesture.hitWindow;
    } else if (adapter && typeof adapter.hitTestWindowAtPoint === "function") {
      try {
        hitWin = adapter.hitTestWindowAtPoint(primaryX, primaryY);
      } catch (hitErr) {
        hitWin = null;
      }
    }
    let secondaryHitWin = gesture.secondaryHitWindow || null;
    if (
      !secondaryHitWin &&
      isSwipe &&
      Array.isArray(gesture.to) &&
      gesture.to.length >= 2 &&
      adapter &&
      typeof adapter.hitTestWindowAtPoint === "function"
    ) {
      try {
        secondaryHitWin = adapter.hitTestWindowAtPoint(
          Math.round(Number(gesture.to[0]) || 0),
          Math.round(Number(gesture.to[1]) || 0)
        );
      } catch (hitErr2) {
        secondaryHitWin = null;
      }
    }
    if (isExcludedHitWindow(hitWin) || isExcludedHitWindow(secondaryHitWin)) {
      return;
    }

    // Layer 3: foreground package guard when Z-order window metadata is unavailable
    if (!hitWin && isExcludedPackage(getCurrentPackageSafe())) {
      return;
    }

    const dump = safeDumpScreen();
    const hitPkg = hitWin && hitWin.packageName ? String(hitWin.packageName).trim() : "";
    const dumpPkg = dump && dump.packageName ? String(dump.packageName).trim() : "";
    if (!hitPkg && !dumpPkg && isExcludedPackage(getCurrentPackageSafe())) {
      return;
    }
    const pkg =
      (hitPkg && !isExcludedPackage(hitPkg) ? hitPkg : "") || dumpPkg || lastPackage || "";
    if (isExcludedPackage(pkg)) {
      return;
    }
    if (pkg) {
      recordPackage(pkg);
    }

    const screenHash = (dump && dump.screenHash) || lastScreenHash || "";
    const screenAnchors = dump
      ? extractScreenAnchors(dump, { maskPii: maskPii })
      : lastScreenAnchors.slice();
    const screenMetrics =
      adapter && typeof adapter.getScreenMetrics === "function"
        ? adapter.getScreenMetrics()
        : { width: 1080, height: 2400 };

    if (gesture.type === "tap" || gesture.type === "long_tap") {
      const px = Math.round(Number(gesture.x) || 0);
      const py = Math.round(Number(gesture.y) || 0);
      const matched = findNodeSnapshotAtPoint(dump || lastDump, px, py, {
        screenMetrics: screenMetrics
      });
      const halfBox = 24;
      const snap = matched.snapshot || {
        id: "",
        text: "",
        desc: "",
        className: "",
        bounds: [Math.max(0, px - halfBox), Math.max(0, py - halfBox), px + halfBox, py + halfBox],
        clickable: true,
        editable: false,
        scrollable: false,
        password: false
      };
      const needsUpgrade = !matched.hasStrongIdentity;
      const step = {
        seq: 0,
        timestamp: ts,
        eventType: gesture.type === "long_tap" ? "long_tap" : "tap",
        packageName: pkg,
        screenHash: screenHash,
        screenAnchors: screenAnchors,
        targetSnapshot: snap,
        recordedPoint: [px, py],
        needsUiUpgrade: needsUpgrade,
        value: null,
        direction: null,
        nextScreenHash: "",
        nextScreenAnchors: []
      };
      pushStep(step);
      lastPlateGesture = {
        type: gesture.type,
        at: ts,
        stepIndex: steps.length - 1
      };
      if (dump) {
        lastDump = dump;
      }
      lastPackage = pkg;
      lastScreenHash = screenHash;
      lastScreenAnchors = screenAnchors;
      return;
    }

    if (gesture.type === "swipe") {
      const dir =
        typeof gesture.direction === "string" &&
        demoSchema.VALID_SWIPE_DIRECTIONS.indexOf(gesture.direction.toLowerCase()) !== -1
          ? gesture.direction.toLowerCase()
          : "up";
      const step = {
        seq: 0,
        timestamp: ts,
        eventType: "swipe",
        packageName: pkg,
        screenHash: screenHash,
        screenAnchors: screenAnchors,
        targetSnapshot: null,
        value: null,
        direction: dir,
        from: Array.isArray(gesture.from) ? [Math.round(gesture.from[0]), Math.round(gesture.from[1])] : null,
        to: Array.isArray(gesture.to) ? [Math.round(gesture.to[0]), Math.round(gesture.to[1])] : null,
        durationMs: typeof gesture.durationMs === "number" && gesture.durationMs > 0 ? Math.round(gesture.durationMs) : 300,
        nextScreenHash: "",
        nextScreenAnchors: []
      };
      pushStep(step);
      lastPlateGesture = {
        type: "swipe",
        at: ts,
        stepIndex: steps.length - 1
      };
      if (dump) {
        lastDump = dump;
      }
      lastPackage = pkg;
      lastScreenHash = screenHash;
      lastScreenAnchors = screenAnchors;
    }
  }

  function setPlateActive(active) {
    if (!touchPlate || !adapter || typeof adapter.setTouchCapturePlateActive !== "function") {
      return false;
    }
    try {
      return Boolean(adapter.setTouchCapturePlateActive(touchPlate, Boolean(active)));
    } catch (err) {
      return false;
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
    lastPlateGesture = null;

    const initialDump = safeDumpScreen();
    lastDump = initialDump;
    lastPackage = (initialDump && initialDump.packageName) || "";
    lastScreenHash = (initialDump && initialDump.screenHash) || "";
    lastScreenAnchors = initialDump ? extractScreenAnchors(initialDump, { maskPii: maskPii }) : [];
    if (lastPackage) {
      recordPackage(lastPackage);
    }

    if (adapter && typeof adapter.startAccessibilityEventListener === "function") {
      subscription = adapter.startAccessibilityEventListener(handleAccessibilityEvent);
    }
    if (adapter && typeof adapter.startTouchCapturePlate === "function") {
      try {
        touchPlate = adapter.startTouchCapturePlate(handlePlateGesture, {
          getExcludeRects: getPlateExcludeRects
        });
      } catch (plateErr) {
        touchPlate = null;
      }
    }

    return {
      ok: true,
      startedAt: startedAt,
      initialPackage: lastPackage,
      listenerAttached: Boolean(subscription),
      plateAttached: Boolean(touchPlate)
    };
  }

  function stop(meta) {
    const wasRecording = recording;
    recording = false;

    if (subscription && adapter && typeof adapter.stopAccessibilityEventListener === "function") {
      adapter.stopAccessibilityEventListener(subscription);
    }
    subscription = null;

    if (touchPlate && adapter && typeof adapter.stopTouchCapturePlate === "function") {
      try {
        adapter.stopTouchCapturePlate(touchPlate);
      } catch (stopPlateErr) {
        // Ignore stop errors
      }
    }
    touchPlate = null;
    lastPlateGesture = null;
    lastDump = null;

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
    setPlateActive: setPlateActive,
    handleAccessibilityEvent: handleAccessibilityEvent,
    handlePlateGesture: handlePlateGesture
  };
}

module.exports = {
  ACCESSIBILITY_EVENT_TYPES: ACCESSIBILITY_EVENT_TYPES,
  MASKED_PASSWORD_TOKEN: MASKED_PASSWORD_TOKEN,
  normalizeEventType: normalizeEventType,
  extractScreenAnchors: extractScreenAnchors,
  findNodeSnapshotAtPoint: findNodeSnapshotAtPoint,
  buildSelectorFromSnapshot: buildSelectorFromSnapshot,
  hasStrongSnapshotIdentity: hasStrongSnapshotIdentity,
  isStepCompilable: isStepCompilable,
  demoToCompilerTrace: demoToCompilerTrace,
  createDemoRecorder: createDemoRecorder
};
