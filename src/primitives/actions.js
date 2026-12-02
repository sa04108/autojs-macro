"use strict";

/**
 * Universal UI Actions (tap, inputText, pressBack, swipeScreen, launchApp)
 * - tap: guardrail check -> node click -> clickable parent walk -> coord fallback
 * - inputText: focus -> clearFirst -> setText + verify -> ACTION_PASTE (with clipboard restore) -> adapter.inputText -> dismissKeyboard
 *   (inputMethod "keyboard": tap field -> real soft-keyboard key taps -> verify, optional fallback to the chain above)
 * - swipeScreen & pressBack & launchApp with blocked-package protection
 */

const uiDumper = require("../perception/ui_dumper");
const waiter = require("./waiter");
const guardrails = require("../safety/guardrails");
const keyboardTyper = require("./keyboard_typer");

const ACCESSIBILITY_ACTIONS = {
  ACTION_FOCUS: 1,
  ACTION_CLEAR_FOCUS: 2,
  ACTION_CLICK: 16,
  ACTION_LONG_CLICK: 32,
  ACTION_SCROLL_FORWARD: 4096,
  ACTION_SCROLL_BACKWARD: 8192,
  ACTION_PASTE: 32768,
  ACTION_SET_TEXT: 2097152
};

function getBoundsCenter(bounds) {
  if (!bounds) {
    return null;
  }
  let left;
  let top;
  let right;
  let bottom;
  if (Array.isArray(bounds) && bounds.length >= 4) {
    left = Number(bounds[0]);
    top = Number(bounds[1]);
    right = Number(bounds[2]);
    bottom = Number(bounds[3]);
  } else if (typeof bounds === "object") {
    left = Number(bounds.left);
    top = Number(bounds.top);
    right = Number(bounds.right);
    bottom = Number(bounds.bottom);
  } else {
    return null;
  }

  if (isNaN(left) || isNaN(top) || isNaN(right) || isNaN(bottom)) {
    return null;
  }
  if (right <= left || bottom <= top) {
    return null;
  }
  return {
    x: Math.round((left + right) / 2),
    y: Math.round((top + bottom) / 2)
  };
}

function readBoolProp(obj, name) {
  if (!obj || typeof obj !== "object") {
    return false;
  }
  if (typeof obj[name] === "function") {
    try {
      return Boolean(obj[name]());
    } catch (err) {
      return false;
    }
  }
  if (obj[name] !== undefined) {
    return Boolean(obj[name]);
  }
  const getterName = "is" + name.charAt(0).toUpperCase() + name.slice(1);
  if (typeof obj[getterName] === "function") {
    try {
      return Boolean(obj[getterName]());
    } catch (err2) {
      return false;
    }
  }
  return false;
}

function readParentNode(rawNode) {
  if (!rawNode || typeof rawNode !== "object") {
    return null;
  }
  if (typeof rawNode.parent === "function") {
    try {
      return rawNode.parent();
    } catch (err) {
      return null;
    }
  }
  if (rawNode.parent && typeof rawNode.parent === "object") {
    return rawNode.parent;
  }
  if (typeof rawNode.getParent === "function") {
    try {
      return rawNode.getParent();
    } catch (err2) {
      return null;
    }
  }
  return null;
}

function tryLongClickRawNode(rawNode) {
  if (!rawNode || typeof rawNode !== "object") {
    return false;
  }
  if (typeof rawNode.longClick === "function") {
    try {
      if (rawNode.longClick()) {
        return true;
      }
    } catch (err) {
      // Fall through to performAction
    }
  }
  if (typeof rawNode.performAction === "function") {
    try {
      if (rawNode.performAction(ACCESSIBILITY_ACTIONS.ACTION_LONG_CLICK)) {
        return true;
      }
    } catch (err2) {
      return false;
    }
  }
  return false;
}

function tryClickRawNode(rawNode) {
  if (!rawNode || typeof rawNode !== "object") {
    return false;
  }
  if (typeof rawNode.click === "function") {
    try {
      if (rawNode.click()) {
        return true;
      }
    } catch (err) {
      // Fall through to performAction
    }
  }
  if (typeof rawNode.performAction === "function") {
    try {
      if (rawNode.performAction(ACCESSIBILITY_ACTIONS.ACTION_CLICK)) {
        return true;
      }
    } catch (err2) {
      return false;
    }
  }
  return false;
}

function tryFocusRawNode(rawNode) {
  if (!rawNode || typeof rawNode !== "object") {
    return false;
  }
  if (typeof rawNode.performAction === "function") {
    try {
      if (rawNode.performAction(ACCESSIBILITY_ACTIONS.ACTION_FOCUS)) {
        return true;
      }
    } catch (err) {
      // Fall through
    }
  }
  return tryClickRawNode(rawNode);
}

function trySetTextRawNode(rawNode, text) {
  if (!rawNode || typeof rawNode !== "object") {
    return false;
  }
  if (typeof rawNode.setText === "function") {
    try {
      const res = rawNode.setText(text);
      return res !== false;
    } catch (err) {
      // Fall through to ACTION_SET_TEXT
    }
  }
  if (typeof rawNode.performAction === "function") {
    try {
      if (
        typeof android !== "undefined" &&
        android.os &&
        android.os.Bundle &&
        android.view &&
        android.view.accessibility &&
        android.view.accessibility.AccessibilityNodeInfo
      ) {
        const bundle = new android.os.Bundle();
        bundle.putCharSequence(
          android.view.accessibility.AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE,
          String(text || "")
        );
        return Boolean(rawNode.performAction(ACCESSIBILITY_ACTIONS.ACTION_SET_TEXT, bundle));
      }
    } catch (err2) {
      return false;
    }
  }
  return false;
}

function tryPasteRawNode(rawNode) {
  if (!rawNode || typeof rawNode !== "object") {
    return false;
  }
  if (typeof rawNode.paste === "function") {
    try {
      if (rawNode.paste()) {
        return true;
      }
    } catch (err) {
      // Fall through to performAction
    }
  }
  if (typeof rawNode.performAction === "function") {
    try {
      if (rawNode.performAction(ACCESSIBILITY_ACTIONS.ACTION_PASTE)) {
        return true;
      }
    } catch (err2) {
      return false;
    }
  }
  return false;
}

function resolveNode(adapter, selector, options) {
  const opts = options || {};
  const dumpOpts = opts.dumpOptions || { maskPii: false };
  const dump = opts.dump || uiDumper.dumpCurrentScreen(adapter, dumpOpts);

  if (!selector || typeof selector !== "object") {
    return {
      found: false,
      node: null,
      rawNode: null,
      dump: dump
    };
  }

  const matches = waiter.findMatchingNodes(dump, selector);
  if (matches.length === 0) {
    return {
      found: false,
      node: null,
      rawNode: null,
      dump: dump
    };
  }

  const node = matches[0];
  const rawNode =
    dump.rawNodeMap && node.nodeIndex !== undefined ? dump.rawNodeMap[node.nodeIndex] || null : null;

  return {
    found: true,
    node: node,
    rawNode: rawNode,
    dump: dump
  };
}

function checkToken(token) {
  if (token && typeof token.throwIfCancelled === "function") {
    token.throwIfCancelled();
  }
}

function runOptionalSettle(adapter, options) {
  if (!options || !options.waitForSettle) {
    return null;
  }
  const settleOpts =
    typeof options.waitForSettle === "object" ? options.waitForSettle : {};
  const merged = {
    intervalMs: settleOpts.intervalMs,
    timeoutMs: settleOpts.timeoutMs,
    minSettleMs: settleOpts.minSettleMs,
    requiredStableCount: settleOpts.requiredStableCount,
    expectedSelector: settleOpts.expectedSelector,
    token: settleOpts.token || options.token,
    throwOnCancel: settleOpts.throwOnCancel,
    dumpOptions: settleOpts.dumpOptions || { maskPii: false }
  };
  return waiter.waitForScreenSettle(adapter, merged);
}

function tap(adapter, selector, options) {
  if (!adapter) {
    throw new Error("tap requires an adapter");
  }
  const opts = options || {};
  const token = opts.token || opts.cancellationToken || null;
  checkToken(token);

  const maxParentDepth =
    typeof opts.maxParentDepth === "number" && opts.maxParentDepth >= 0
      ? Math.floor(opts.maxParentDepth)
      : 6;

  const resolved = resolveNode(adapter, selector, {
    dump: opts.dump,
    dumpOptions: opts.dumpOptions || { maskPii: false }
  });

  // Guardrail enforcement before any click is executed
  if (opts.guardContext) {
    const gCtx = opts.guardContext;
    const guardResult = guardrails.evaluateActionGuard(
      { type: "tap", selector: selector },
      {
        currentPackage: gCtx.currentPackage || (resolved.dump && resolved.dump.packageName) || "",
        targetNode: resolved.node || selector,
        blockedPackages: gCtx.blockedPackages,
        customSensitiveKeywords: gCtx.customSensitiveKeywords,
        stopBeforePay: gCtx.stopBeforePay,
        skipPermissions: gCtx.skipPermissions
      }
    );
    if (guardResult.decision !== "allow") {
      return {
        ok: false,
        blocked: true,
        method: "guard_blocked",
        guard: guardResult,
        node: resolved.node
      };
    }
  }

  const isLongClick = Boolean(opts.longClick);

  function invokeCoordFallback(boundsVal, methodName) {
    const center = getBoundsCenter(boundsVal);
    if (!center) {
      return null;
    }
    if (isLongClick && typeof adapter.longClickCoord === "function") {
      const ok = Boolean(adapter.longClickCoord(center.x, center.y, opts.longClickDurationMs));
      if (ok) {
        const settle = runOptionalSettle(adapter, opts);
        return {
          ok: true,
          method: methodName + "_long_coord",
          coords: center,
          node: resolved.node || null,
          settleResult: settle
        };
      }
      return null;
    }
    if (typeof adapter.clickCoord === "function") {
      const ok2 = Boolean(adapter.clickCoord(center.x, center.y));
      if (ok2) {
        const settle2 = runOptionalSettle(adapter, opts);
        return {
          ok: true,
          method: methodName,
          coords: center,
          node: resolved.node || null,
          settleResult: settle2
        };
      }
    }
    return null;
  }

  const allowBoundsFallback = opts.allowBoundsFallback !== false;

  if (!resolved.found) {
    if (allowBoundsFallback && selector && selector.bounds) {
      const fb = invokeCoordFallback(selector.bounds, "bounds_fallback_coord");
      if (fb) {
        return fb;
      }
    }
    return {
      ok: false,
      reason: "node_not_found",
      method: "none",
      node: null
    };
  }

  checkToken(token);

  const node = resolved.node;
  const rawNode = resolved.rawNode;

  // 1. Direct node click / longClick
  if (rawNode && (node.clickable || readBoolProp(rawNode, "clickable") || isLongClick)) {
    const didDirect = isLongClick ? tryLongClickRawNode(rawNode) : tryClickRawNode(rawNode);
    if (didDirect) {
      const settle1 = runOptionalSettle(adapter, opts);
      return {
        ok: true,
        method: isLongClick ? "node_long_click" : "node_click",
        node: node,
        settleResult: settle1
      };
    }
  }

  // 2. Walk up clickable parent chain
  let parent = readParentNode(rawNode);
  let depth = 0;
  while (parent && depth < maxParentDepth) {
    depth += 1;
    const canAct = isLongClick
      ? readBoolProp(parent, "longClickable") || readBoolProp(parent, "clickable")
      : readBoolProp(parent, "clickable");
    if (canAct) {
      const didParent = isLongClick ? tryLongClickRawNode(parent) : tryClickRawNode(parent);
      if (didParent) {
        const settle2 = runOptionalSettle(adapter, opts);
        return {
          ok: true,
          method: isLongClick ? "parent_long_click" : "parent_click",
          parentDepth: depth,
          node: node,
          settleResult: settle2
        };
      }
    }
    parent = readParentNode(parent);
  }

  // 3. Coordinate center fallback
  const coordRes = invokeCoordFallback(node.bounds, "coord_fallback");
  if (coordRes) {
    return coordRes;
  }

  return {
    ok: false,
    reason: "click_failed",
    method: "none",
    node: node
  };
}

function normalizeNumericString(str) {
  return String(str || "").replace(/[^0-9-]/g, "");
}

function isTextReflected(actualText, expectedText, numericCompare) {
  const actual = String(actualText === undefined || actualText === null ? "" : actualText).trim();
  const expected = String(expectedText === undefined || expectedText === null ? "" : expectedText).trim();
  if (actual === expected) {
    return true;
  }
  if (numericCompare) {
    const aNum = normalizeNumericString(actual);
    const eNum = normalizeNumericString(expected);
    if (aNum.length > 0 && eNum.length > 0) {
      return Number(aNum) === Number(eNum);
    }
  }
  return false;
}

function verifyNodeText(adapter, selector, targetNode, expectedStr, numericCompare) {
  // Build a stable re-lookup selector if original selector was volatile
  const lookupSelector = {};
  if (selector && typeof selector === "object") {
    const keys = Object.keys(selector);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (k !== "text" && k !== "textContains") {
        lookupSelector[k] = selector[k];
      }
    }
  }

  const freshDump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });

  // Match by id/nodeIndex/selector first
  let firstActualText = "";
  if (Object.keys(lookupSelector).length > 0) {
    const matches = waiter.findMatchingNodes(freshDump, lookupSelector);
    for (let j = 0; j < matches.length; j += 1) {
      if (isTextReflected(matches[j].text, expectedStr, numericCompare)) {
        return { verified: true, actualText: matches[j].text || "", dump: freshDump };
      }
    }
    if (matches.length > 0) {
      firstActualText = matches[0].text || "";
    }
  }

  // Fallback: match by same bounds (handles nodeIndex shift after IME/DOM update)
  if (targetNode && Array.isArray(targetNode.bounds)) {
    for (let m = 0; m < freshDump.nodes.length; m += 1) {
      if (waiter.areBoundsEqual(freshDump.nodes[m].bounds, targetNode.bounds, 2)) {
        if (isTextReflected(freshDump.nodes[m].text, expectedStr, numericCompare)) {
          return {
            verified: true,
            actualText: freshDump.nodes[m].text || "",
            dump: freshDump
          };
        }
        if (!firstActualText) {
          firstActualText = freshDump.nodes[m].text || "";
        }
      }
    }
  }

  return { verified: false, actualText: firstActualText, dump: freshDump };
}

function dismissSoftKeyboard(adapter, rawNode, mode) {
  if (!mode) {
    return;
  }
  if (mode === "clear_focus") {
    if (rawNode && typeof rawNode.performAction === "function") {
      try {
        rawNode.performAction(ACCESSIBILITY_ACTIONS.ACTION_CLEAR_FOCUS);
      } catch (err) {
        // Ignore clear focus error
      }
    }
    return;
  }
  if (typeof adapter.back === "function") {
    adapter.back();
  }
}

const INPUT_METHODS = ["inject", "keyboard"];

function normalizeInputMethod(method) {
  const m = String(method || "").trim().toLowerCase();
  if (m === "keyboard" || m === "type" || m === "typing" || m === "ime") {
    return "keyboard";
  }
  return "inject";
}

/**
 * Real typing path: tap the field (shows IME) -> optional clear -> soft-keyboard key taps -> verify.
 * The target app receives genuine IME input instead of a direct setText().
 */
function inputTextWithKeyboard(adapter, selector, node, rawNode, strValue, options) {
  const opts = options || {};
  const token = opts.token || null;

  // A real tap is required: ACTION_FOCUS alone often does not bring up the soft keyboard.
  const center = getBoundsCenter(node && node.bounds);
  let focused = false;
  if (center && typeof adapter.clickCoord === "function") {
    focused = Boolean(adapter.clickCoord(center.x, center.y));
  }
  if (!focused) {
    focused = tryClickRawNode(rawNode) || tryFocusRawNode(rawNode);
  }
  checkToken(token);

  const layout = keyboardTyper.waitForKeyboard(adapter, {
    timeoutMs: typeof opts.keyboardWaitMs === "number" ? opts.keyboardWaitMs : 2500,
    token: token
  });
  if (!layout) {
    return { ok: false, reason: "keyboard_not_visible", method: "keyboard", node: node };
  }

  if (opts.clearFirst) {
    const currentText = String((node && node.text) || "");
    const clearedBySetText = rawNode ? trySetTextRawNode(rawNode, "") : false;
    if (!clearedBySetText && currentText && layout.specials.delete) {
      // Fall back to pressing the keyboard delete key (also counts as genuine key input)
      const deleteCount = Math.min(currentText.length + 2, 80);
      const delCenter = getBoundsCenter(layout.specials.delete.bounds);
      for (let d = 0; d < deleteCount && delCenter; d += 1) {
        checkToken(token);
        adapter.clickCoord(delCenter.x, delCenter.y);
        if (typeof adapter.sleep === "function") {
          adapter.sleep(30);
        }
      }
    }
  }

  const typeRes = keyboardTyper.typeTextWithKeyboard(adapter, strValue, {
    token: token,
    keyDelayMs: opts.keyDelayMs,
    waitTimeoutMs: 800
  });
  if (!typeRes.ok) {
    return {
      ok: false,
      reason: `keyboard_${typeRes.reason || "typing_failed"}`,
      method: "keyboard",
      typedCount: typeRes.typedCount,
      node: node
    };
  }

  if (!opts.verifyAfterInput) {
    dismissSoftKeyboard(adapter, rawNode, opts.dismissKeyboard);
    return { ok: true, method: "keyboard", verified: false, node: node };
  }

  if (typeof adapter.sleep === "function") {
    adapter.sleep(150);
  }
  const check = verifyNodeText(adapter, selector, node, strValue, opts.numericCompare);
  if (!check.verified) {
    return {
      ok: false,
      reason: "keyboard_verification_failed",
      method: "keyboard",
      actualText: check.actualText,
      node: node
    };
  }
  dismissSoftKeyboard(adapter, rawNode, opts.dismissKeyboard);
  return {
    ok: true,
    method: "keyboard",
    verified: true,
    actualText: check.actualText,
    node: node
  };
}

function inputText(adapter, selector, value, options) {
  if (!adapter) {
    throw new Error("inputText requires an adapter");
  }
  const opts = options || {};
  const token = opts.token || opts.cancellationToken || null;
  checkToken(token);

  const strValue = String(value === undefined || value === null ? "" : value);
  const clearFirst = opts.clearFirst !== undefined ? Boolean(opts.clearFirst) : true;
  const numericCompare = Boolean(opts.numericCompare);
  const verifyAfterInput = opts.verify !== undefined ? Boolean(opts.verify) : true;
  const dismissKeyboard = opts.dismissKeyboard || false;

  const resolved = resolveNode(adapter, selector, {
    dump: opts.dump,
    dumpOptions: opts.dumpOptions || { maskPii: false }
  });

  const allowBoundsFallback = opts.allowBoundsFallback !== false;
  const inputMethod = normalizeInputMethod(opts.inputMethod);

  if (!resolved.found) {
    if (
      inputMethod === "keyboard" &&
      allowBoundsFallback &&
      selector &&
      Array.isArray(selector.bounds) &&
      getBoundsCenter(selector.bounds)
    ) {
      const syntheticNode = { bounds: selector.bounds.slice(0, 4), text: "" };
      const kbBoundsRes = inputTextWithKeyboard(adapter, selector, syntheticNode, null, strValue, {
        token: token,
        clearFirst: clearFirst,
        numericCompare: numericCompare,
        verifyAfterInput: false,
        dismissKeyboard: dismissKeyboard,
        keyDelayMs: opts.keyDelayMs,
        keyboardWaitMs: opts.keyboardWaitMs
      });
      if (kbBoundsRes.ok) {
        kbBoundsRes.method = "keyboard_bounds_fallback";
        return kbBoundsRes;
      }
      return kbBoundsRes;
    }
    return {
      ok: false,
      reason: "node_not_found",
      method: "none"
    };
  }

  const node = resolved.node;
  const rawNode = resolved.rawNode;

  if (inputMethod === "keyboard") {
    const kbRes = inputTextWithKeyboard(adapter, selector, node, rawNode, strValue, {
      token: token,
      clearFirst: clearFirst,
      numericCompare: numericCompare,
      verifyAfterInput: verifyAfterInput,
      dismissKeyboard: dismissKeyboard,
      keyDelayMs: opts.keyDelayMs,
      keyboardWaitMs: opts.keyboardWaitMs
    });
    if (kbRes.ok || opts.keyboardFallback === false) {
      return kbRes;
    }
    checkToken(token);
    const fallbackOpts = {};
    const optKeys = Object.keys(opts);
    for (let k = 0; k < optKeys.length; k += 1) {
      fallbackOpts[optKeys[k]] = opts[optKeys[k]];
    }
    fallbackOpts.inputMethod = "inject";
    const fallbackRes = inputText(adapter, selector, value, fallbackOpts);
    fallbackRes.keyboardFallbackReason = kbRes.reason;
    return fallbackRes;
  }

  // Focus input field
  if (!tryFocusRawNode(rawNode)) {
    const center = getBoundsCenter(node.bounds);
    if (center && typeof adapter.clickCoord === "function") {
      adapter.clickCoord(center.x, center.y);
    }
  }

  if (clearFirst && rawNode) {
    trySetTextRawNode(rawNode, "");
  }

  checkToken(token);

  // 1st attempt: setText + reflection verify
  if (rawNode && trySetTextRawNode(rawNode, strValue)) {
    if (!verifyAfterInput) {
      dismissSoftKeyboard(adapter, rawNode, dismissKeyboard);
      return { ok: true, method: "set_text", verified: false, node: node };
    }
    const check1 = verifyNodeText(adapter, selector, node, strValue, numericCompare);
    if (check1.verified) {
      dismissSoftKeyboard(adapter, rawNode, dismissKeyboard);
      return {
        ok: true,
        method: "set_text",
        verified: true,
        actualText: check1.actualText,
        node: node
      };
    }
  }

  checkToken(token);

  // 2nd attempt: ACTION_PASTE fallback with guaranteed clipboard backup & restore
  if (rawNode && typeof adapter.setClip === "function") {
    let prevClip = "";
    if (typeof adapter.getClip === "function") {
      try {
        prevClip = adapter.getClip();
      } catch (readClipErr) {
        prevClip = "";
      }
    }
    let pasted = false;
    try {
      if (clearFirst) {
        trySetTextRawNode(rawNode, "");
      }
      adapter.setClip(strValue);
      pasted = tryPasteRawNode(rawNode);
    } finally {
      try {
        adapter.setClip(prevClip);
      } catch (restoreErr) {
        // Never mask primary error if clipboard restore fails
      }
    }

    if (pasted) {
      if (!verifyAfterInput) {
        dismissSoftKeyboard(adapter, rawNode, dismissKeyboard);
        return { ok: true, method: "paste_fallback", verified: false, node: node };
      }
      const check2 = verifyNodeText(adapter, selector, node, strValue, numericCompare);
      if (check2.verified) {
        dismissSoftKeyboard(adapter, rawNode, dismissKeyboard);
        return {
          ok: true,
          method: "paste_fallback",
          verified: true,
          actualText: check2.actualText,
          node: node
        };
      }
    }
  }

  checkToken(token);

  // 3rd attempt: adapter.inputText fallback
  if (typeof adapter.inputText === "function") {
    const adapterTyped = adapter.inputText(strValue);
    if (adapterTyped !== false) {
      if (!verifyAfterInput) {
        dismissSoftKeyboard(adapter, rawNode, dismissKeyboard);
        return { ok: true, method: "adapter_input", verified: false, node: node };
      }
      const check3 = verifyNodeText(adapter, selector, node, strValue, numericCompare);
      if (check3.verified) {
        dismissSoftKeyboard(adapter, rawNode, dismissKeyboard);
        return {
          ok: true,
          method: "adapter_input",
          verified: true,
          actualText: check3.actualText,
          node: node
        };
      }
    }
  }

  return {
    ok: false,
    reason: "input_verification_failed",
    method: "none",
    node: node
  };
}

function pressBack(adapter, options) {
  if (!adapter) {
    throw new Error("pressBack requires an adapter");
  }
  const opts = options || {};
  const token = opts.token || opts.cancellationToken || null;
  const count = typeof opts.count === "number" && opts.count >= 1 ? Math.floor(opts.count) : 1;
  const delayMs = typeof opts.delayMs === "number" && opts.delayMs > 0 ? opts.delayMs : 0;

  let pressed = 0;
  for (let i = 0; i < count; i += 1) {
    checkToken(token);
    if (typeof adapter.back === "function" && adapter.back()) {
      pressed += 1;
    }
    if (delayMs > 0 && i < count - 1 && typeof adapter.sleep === "function") {
      adapter.sleep(delayMs);
    }
  }

  const settleResult = runOptionalSettle(adapter, opts);
  return {
    ok: pressed === count,
    pressedCount: pressed,
    settleResult: settleResult
  };
}

function swipeScreen(adapter, options) {
  if (!adapter) {
    throw new Error("swipeScreen requires an adapter");
  }
  const opts = options || {};
  const token = opts.token || opts.cancellationToken || null;
  checkToken(token);

  const durationMs = typeof opts.durationMs === "number" && opts.durationMs > 0 ? opts.durationMs : 350;
  let x1;
  let y1;
  let x2;
  let y2;

  if (Array.isArray(opts.from) && Array.isArray(opts.to) && opts.from.length >= 2 && opts.to.length >= 2) {
    x1 = Number(opts.from[0]);
    y1 = Number(opts.from[1]);
    x2 = Number(opts.to[0]);
    y2 = Number(opts.to[1]);
  } else {
    let region = opts.bounds || null;
    if (!region && opts.containerSelector) {
      const resolved = resolveNode(adapter, opts.containerSelector, {
        dump: opts.dump,
        dumpOptions: { maskPii: false }
      });
      if (resolved.found) {
        region = resolved.node.bounds;
      }
    }
    if (!region) {
      const metrics =
        typeof adapter.getScreenMetrics === "function"
          ? adapter.getScreenMetrics()
          : { width: 1080, height: 2400 };
      region = [0, 0, metrics.width, metrics.height];
    }

    const left = region[0];
    const top = region[1];
    const right = region[2];
    const bottom = region[3];
    const width = right - left;
    const height = bottom - top;
    const midX = Math.round(left + width * 0.5);
    const midY = Math.round(top + height * 0.5);
    const direction = String(opts.direction || "up").toLowerCase();

    if (direction === "up") {
      x1 = midX;
      y1 = Math.round(top + height * 0.7);
      x2 = midX;
      y2 = Math.round(top + height * 0.3);
    } else if (direction === "down") {
      x1 = midX;
      y1 = Math.round(top + height * 0.3);
      x2 = midX;
      y2 = Math.round(top + height * 0.7);
    } else if (direction === "left") {
      x1 = Math.round(left + width * 0.8);
      y1 = midY;
      x2 = Math.round(left + width * 0.2);
      y2 = midY;
    } else if (direction === "right") {
      x1 = Math.round(left + width * 0.2);
      y1 = midY;
      x2 = Math.round(left + width * 0.8);
      y2 = midY;
    } else {
      return { ok: false, reason: `invalid_direction:${direction}` };
    }
  }

  const swiped = Boolean(adapter.swipe(x1, y1, x2, y2, durationMs));
  const settleResult = swiped ? runOptionalSettle(adapter, opts) : null;

  return {
    ok: swiped,
    coords: { x1: x1, y1: y1, x2: x2, y2: y2 },
    settleResult: settleResult
  };
}

function launchApp(adapter, target, options) {
  if (!adapter) {
    throw new Error("launchApp requires an adapter");
  }
  const opts = options || {};
  const token = opts.token || opts.cancellationToken || null;
  checkToken(token);

  let packageName = "";
  let appName = "";
  if (typeof target === "string") {
    if (target.indexOf(".") !== -1) {
      packageName = target.trim();
    } else {
      appName = target.trim();
    }
  } else if (target && typeof target === "object") {
    packageName = String(target.packageName || "").trim();
    appName = String(target.appName || "").trim();
  }

  if (packageName && guardrails.isBlockedPackage(packageName, opts.blockedPackages)) {
    return {
      ok: false,
      blocked: true,
      reason: "blocked_package",
      packageName: packageName
    };
  }

  const skipIfAlreadyActive = opts.skipIfAlreadyActive !== false;
  if (skipIfAlreadyActive && packageName) {
    const activePkg = String(
      opts.currentPackage ||
        (opts.dump && opts.dump.packageName) ||
        (typeof adapter.getCurrentPackage === "function" ? adapter.getCurrentPackage() : "") ||
        ""
    ).trim();
    if (activePkg && activePkg.toLowerCase() === packageName.toLowerCase()) {
      return {
        ok: true,
        alreadyActive: true,
        packageName: packageName,
        appName: appName,
        settleResult: null
      };
    }
  }

  let launched = false;
  if (packageName && typeof adapter.launchPackage === "function") {
    launched = Boolean(adapter.launchPackage(packageName));
  } else if (appName && typeof adapter.launchApp === "function") {
    launched = Boolean(adapter.launchApp(appName));
  }

  if (!launched) {
    return {
      ok: false,
      reason: "launch_failed",
      packageName: packageName,
      appName: appName
    };
  }

  const settleResult = runOptionalSettle(adapter, opts);
  return {
    ok: true,
    packageName: packageName,
    appName: appName,
    settleResult: settleResult
  };
}

module.exports = {
  ACCESSIBILITY_ACTIONS: ACCESSIBILITY_ACTIONS,
  INPUT_METHODS: INPUT_METHODS,
  normalizeInputMethod: normalizeInputMethod,
  getBoundsCenter: getBoundsCenter,
  resolveNode: resolveNode,
  tap: tap,
  inputText: inputText,
  pressBack: pressBack,
  swipeScreen: swipeScreen,
  launchApp: launchApp
};
