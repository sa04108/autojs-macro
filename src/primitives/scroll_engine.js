"use strict";

/**
 * Inner Scroll Collection & Input Engine
 * - Fresh UI dump per scroll step to prevent stale RecyclerView node references
 * - Composite key (keyFields) support to prevent same-name collisions
 * - Full visible row snapshot comparison (2 consecutive matches) for end detection
 * - Native scrollForward/scrollBackward with 70%->30% / 30%->70% overlap swipe fallback
 * - Bidirectional fallback scan & post-input total summary verification
 */

const uiDumper = require("../perception/ui_dumper");
const waiter = require("./waiter");
const actions = require("./actions");

function parseNumericValue(text) {
  if (typeof text === "number") {
    return isFinite(text) ? text : null;
  }
  if (typeof text !== "string" || !text.trim()) {
    return null;
  }
  const match = text.match(/-?\d[\d,]*(?:\.\d+)?/);
  if (!match) {
    return null;
  }
  const cleaned = match[0].replace(/,/g, "");
  const parsed = Number(cleaned);
  return isNaN(parsed) || !isFinite(parsed) ? null : parsed;
}

function computeOverlapSwipeCoords(bounds, direction) {
  if (!Array.isArray(bounds) || bounds.length < 4) {
    return null;
  }
  const left = Number(bounds[0]);
  const top = Number(bounds[1]);
  const right = Number(bounds[2]);
  const bottom = Number(bounds[3]);
  const height = bottom - top;
  const midX = Math.round((left + right) / 2);

  if (height <= 0 || right <= left) {
    return null;
  }

  const dir = String(direction || "forward").toLowerCase();
  if (dir === "backward" || dir === "down") {
    return {
      x1: midX,
      y1: Math.round(top + height * 0.3),
      x2: midX,
      y2: Math.round(top + height * 0.7)
    };
  }

  // Default: forward / up (70% -> 30%, 40% travel keeps generous overlap)
  return {
    x1: midX,
    y1: Math.round(top + height * 0.7),
    x2: midX,
    y2: Math.round(top + height * 0.3)
  };
}

function collectSubtreeNodes(node, acc) {
  if (!node || typeof node !== "object") {
    return;
  }
  if (!node.group) {
    acc.push(node);
  }
  if (Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i += 1) {
      collectSubtreeNodes(node.children[i], acc);
    }
  }
}

function findTreeNodeBySelector(treeNodes, selector) {
  if (!Array.isArray(treeNodes)) {
    return null;
  }
  for (let i = 0; i < treeNodes.length; i += 1) {
    const node = treeNodes[i];
    if (!node || typeof node !== "object") {
      continue;
    }
    if (!node.group && waiter.matchesSelector(node, selector)) {
      return node;
    }
    if (Array.isArray(node.children)) {
      const found = findTreeNodeBySelector(node.children, selector);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

function findRowCandidates(containerChildren, rowSelector) {
  if (!Array.isArray(containerChildren)) {
    return [];
  }
  if (!rowSelector) {
    return containerChildren;
  }
  const matched = [];
  function walk(list) {
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (!item || typeof item !== "object") {
        continue;
      }
      if (!item.group && waiter.matchesSelector(item, rowSelector)) {
        matched.push(item);
      } else if (Array.isArray(item.children)) {
        walk(item.children);
      }
    }
  }
  walk(containerChildren);
  return matched;
}

function findFieldInRow(rowDescNodes, fieldSpec) {
  if (!fieldSpec) {
    return null;
  }
  if (typeof fieldSpec === "number") {
    return rowDescNodes[fieldSpec] || null;
  }
  if (typeof fieldSpec === "object") {
    for (let i = 0; i < rowDescNodes.length; i += 1) {
      if (waiter.matchesSelector(rowDescNodes[i], fieldSpec)) {
        return rowDescNodes[i];
      }
    }
  }
  return null;
}

function extractVisibleRows(dump, containerSelector, itemRule) {
  if (!dump || typeof dump !== "object") {
    return [];
  }
  const rule = itemRule || {};
  const tree = Array.isArray(dump.tree) ? dump.tree : [];

  let containerChildren = tree;
  if (containerSelector) {
    const containerNode = findTreeNodeBySelector(tree, containerSelector);
    if (!containerNode || !Array.isArray(containerNode.children)) {
      return [];
    }
    containerChildren = containerNode.children;
  }

  const rowCandidates = findRowCandidates(containerChildren, rule.rowSelector);
  const fieldsSpec = rule.fields || {};
  const keyFields = Array.isArray(rule.keyFields) && rule.keyFields.length > 0 ? rule.keyFields : null;
  const valueField = rule.valueField || null;
  const inputSelector = rule.inputSelector || (rule.inputField ? fieldsSpec[rule.inputField] : fieldsSpec.input) || null;
  const keySeparator = rule.keySeparator || "::";
  const parseNum = rule.parseNumeric !== undefined ? Boolean(rule.parseNumeric) : true;

  const rows = [];

  for (let i = 0; i < rowCandidates.length; i += 1) {
    const rowNode = rowCandidates[i];
    const descNodes = [];
    collectSubtreeNodes(rowNode, descNodes);

    if (descNodes.length === 0) {
      continue;
    }

    const extractedFields = {};
    const fieldNames = Object.keys(fieldsSpec);
    for (let f = 0; f < fieldNames.length; f += 1) {
      const fName = fieldNames[f];
      const matched = findFieldInRow(descNodes, fieldsSpec[fName]);
      extractedFields[fName] = matched ? String(matched.text || matched.desc || "").trim() : "";
    }

    // Build composite key
    let key = "";
    if (keyFields) {
      const keyParts = [];
      let hasAnyKeyPart = false;
      for (let k = 0; k < keyFields.length; k += 1) {
        const kf = keyFields[k];
        const val = extractedFields[kf] !== undefined ? extractedFields[kf] : "";
        if (val) {
          hasAnyKeyPart = true;
        }
        keyParts.push(val);
      }
      key = hasAnyKeyPart ? keyParts.join(keySeparator) : "";
    } else if (extractedFields.key) {
      key = extractedFields.key;
    } else if (extractedFields.name) {
      key = extractedFields.name;
    } else {
      // Fallback: first non-empty text in row
      for (let t = 0; t < descNodes.length; t += 1) {
        if (descNodes[t].text && descNodes[t].text.trim()) {
          key = descNodes[t].text.trim();
          break;
        }
      }
    }

    if (!key) {
      continue;
    }

    // Extract value
    let rawTextValue = "";
    if (valueField && extractedFields[valueField] !== undefined) {
      rawTextValue = extractedFields[valueField];
    } else if (rule.valueSelector) {
      const valNode = findFieldInRow(descNodes, rule.valueSelector);
      rawTextValue = valNode ? String(valNode.text || "").trim() : "";
    }

    const parsedValue = parseNum ? parseNumericValue(rawTextValue) : rawTextValue;

    // Locate editable input node inside this row if present
    let inputNode = null;
    if (inputSelector) {
      inputNode = findFieldInRow(descNodes, inputSelector);
    } else {
      for (let e = 0; e < descNodes.length; e += 1) {
        if (descNodes[e].editable) {
          inputNode = descNodes[e];
          break;
        }
      }
    }

    rows.push({
      key: key,
      fields: extractedFields,
      value: parsedValue,
      rawTextValue: rawTextValue,
      rowNode: rowNode,
      inputNode: inputNode,
      bounds: rowNode.bounds || null
    });
  }

  return rows;
}

function buildRowSnapshot(rows) {
  const keys = [];
  for (let i = 0; i < rows.length; i += 1) {
    keys.push(rows[i].key);
  }
  return keys.join("|");
}

function checkToken(token) {
  if (token && typeof token.throwIfCancelled === "function") {
    token.throwIfCancelled();
  }
}

function tryNativeScroll(rawNode, direction) {
  if (!rawNode || typeof rawNode !== "object") {
    return false;
  }
  const isBackward = direction === "backward" || direction === "down";
  const methodName = isBackward ? "scrollBackward" : "scrollForward";
  const actionId = isBackward
    ? actions.ACCESSIBILITY_ACTIONS.ACTION_SCROLL_BACKWARD
    : actions.ACCESSIBILITY_ACTIONS.ACTION_SCROLL_FORWARD;

  if (typeof rawNode[methodName] === "function") {
    try {
      if (rawNode[methodName]()) {
        return true;
      }
    } catch (err) {
      // Fall through to performAction
    }
  }
  if (typeof rawNode.performAction === "function") {
    try {
      if (rawNode.performAction(actionId)) {
        return true;
      }
    } catch (err2) {
      return false;
    }
  }
  return false;
}

function scrollContainerOnce(adapter, containerSelector, direction, options) {
  if (!adapter) {
    throw new Error("scrollContainerOnce requires an adapter");
  }
  const opts = options || {};
  const token = opts.token || opts.cancellationToken || null;
  checkToken(token);

  const dir = String(direction || "forward").toLowerCase();
  const resolved = actions.resolveNode(adapter, containerSelector, {
    dump: opts.dump,
    dumpOptions: { maskPii: false }
  });

  let scrolled = false;
  let method = "none";

  // 1st attempt: native accessibility scrollForward / scrollBackward
  if (resolved.found && resolved.rawNode) {
    if (tryNativeScroll(resolved.rawNode, dir)) {
      scrolled = true;
      method = dir === "backward" || dir === "down" ? "native_scroll_backward" : "native_scroll_forward";
    }
  }

  // 2nd fallback: 70%->30% (forward) or 30%->70% (backward) overlap swipe
  if (!scrolled) {
    let bounds = resolved.found && resolved.node ? resolved.node.bounds : null;
    if (!bounds) {
      const metrics =
        typeof adapter.getScreenMetrics === "function"
          ? adapter.getScreenMetrics()
          : { width: 1080, height: 2400 };
      bounds = [0, 0, metrics.width, metrics.height];
    }
    const coords = computeOverlapSwipeCoords(bounds, dir);
    if (coords && typeof adapter.swipe === "function") {
      const durationMs = typeof opts.swipeDurationMs === "number" ? opts.swipeDurationMs : 350;
      scrolled = Boolean(adapter.swipe(coords.x1, coords.y1, coords.x2, coords.y2, durationMs));
      if (scrolled) {
        method = "swipe_fallback";
      }
    }
  }

  let settleResult = null;
  if (scrolled && opts.waitForSettle !== false) {
    const settleOpts = opts.settleOptions || {};
    settleResult = waiter.waitForScreenSettle(adapter, {
      intervalMs: settleOpts.intervalMs !== undefined ? settleOpts.intervalMs : 200,
      timeoutMs: settleOpts.timeoutMs !== undefined ? settleOpts.timeoutMs : 4000,
      minSettleMs: settleOpts.minSettleMs,
      requiredStableCount: settleOpts.requiredStableCount,
      token: token,
      throwOnCancel: settleOpts.throwOnCancel,
      dumpOptions: { maskPii: false }
    });
  }

  return {
    scrolled: scrolled,
    method: method,
    settleResult: settleResult
  };
}

function scrollToTop(adapter, containerSelector, itemRule, options) {
  const opts = options || {};
  const token = opts.token || opts.cancellationToken || null;
  const maxScrolls = typeof opts.maxScrolls === "number" && opts.maxScrolls >= 0 ? opts.maxScrolls : 20;

  let prevSnapshot = null;
  let sameCount = 0;
  let scrolls = 0;

  while (scrolls <= maxScrolls) {
    checkToken(token);
    const dump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });
    const rows = extractVisibleRows(dump, containerSelector, itemRule);
    const snapshot = buildRowSnapshot(rows);

    if (prevSnapshot !== null && snapshot === prevSnapshot) {
      sameCount += 1;
      if (sameCount >= 2) {
        return { reachedTop: true, scrolls: scrolls, snapshot: snapshot };
      }
    } else {
      sameCount = 1;
      prevSnapshot = snapshot;
    }

    if (scrolls >= maxScrolls) {
      break;
    }

    scrollContainerOnce(adapter, containerSelector, "backward", {
      dump: dump,
      token: token,
      settleOptions: opts.settleOptions,
      swipeDurationMs: opts.swipeDurationMs
    });
    scrolls += 1;
  }

  return { reachedTop: false, scrolls: scrolls, snapshot: prevSnapshot || "" };
}

function scanScrollList(adapter, options) {
  if (!adapter) {
    throw new Error("scanScrollList requires an adapter");
  }
  const opts = options || {};
  const token = opts.token || opts.cancellationToken || null;
  const containerSelector = opts.containerSelector;
  const itemRule = opts.itemRule || {};
  const maxScrolls = typeof opts.maxScrolls === "number" && opts.maxScrolls >= 0 ? opts.maxScrolls : 20;
  const onKeyCollision = opts.onKeyCollision || "error";
  const targetKeys = Array.isArray(opts.targetKeys) ? opts.targetKeys : null;
  const shouldScrollToTop = opts.scrollToTop !== undefined ? Boolean(opts.scrollToTop) : false;

  checkToken(token);

  let totalScrolls = 0;
  if (shouldScrollToTop) {
    const topRes = scrollToTop(adapter, containerSelector, itemRule, {
      maxScrolls: maxScrolls,
      token: token,
      settleOptions: opts.settleOptions,
      swipeDurationMs: opts.swipeDurationMs
    });
    totalScrolls += topRes.scrolls;
  }

  const items = {};
  const orderedKeys = [];
  const collisions = [];

  function allTargetsCollected() {
    if (!targetKeys || targetKeys.length === 0) {
      return false;
    }
    for (let i = 0; i < targetKeys.length; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(items, targetKeys[i])) {
        return false;
      }
    }
    return true;
  }

  function runDirectionScan(direction) {
    let prevSnapshot = null;
    let sameSnapshotCount = 0;
    let dirScrolls = 0;
    let reachedEnd = false;

    while (dirScrolls <= maxScrolls) {
      checkToken(token);
      const dump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });
      const rows = extractVisibleRows(dump, containerSelector, itemRule);

      // Detect same-screen duplicate composite keys
      const seenInScreen = {};
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        if (seenInScreen[row.key]) {
          collisions.push(row.key);
          if (onKeyCollision === "error") {
            const err = new Error(`Duplicate composite key detected on same screen: ${row.key}`);
            err.code = "KEY_COLLISION";
            err.key = row.key;
            throw err;
          }
          continue;
        }
        seenInScreen[row.key] = true;

        if (!Object.prototype.hasOwnProperty.call(items, row.key)) {
          orderedKeys.push(row.key);
        }
        items[row.key] = {
          key: row.key,
          value: row.value,
          rawTextValue: row.rawTextValue,
          fields: row.fields
        };
      }

      if (allTargetsCollected()) {
        reachedEnd = true;
        break;
      }

      const snapshot = buildRowSnapshot(rows);
      if (prevSnapshot !== null && snapshot === prevSnapshot) {
        sameSnapshotCount += 1;
        if (sameSnapshotCount >= 2) {
          reachedEnd = true;
          break;
        }
      } else {
        sameSnapshotCount = 1;
        prevSnapshot = snapshot;
      }

      if (dirScrolls >= maxScrolls) {
        break;
      }

      scrollContainerOnce(adapter, containerSelector, direction, {
        dump: dump,
        token: token,
        settleOptions: opts.settleOptions,
        swipeDurationMs: opts.swipeDurationMs
      });
      dirScrolls += 1;
      totalScrolls += 1;
    }

    return reachedEnd;
  }

  const reachedEnd = runDirectionScan("forward");

  // Reverse complementary scan if targetKeys were specified and some are still missing
  if (targetKeys && targetKeys.length > 0 && !allTargetsCollected()) {
    runDirectionScan("backward");
  }

  const missingKeys = [];
  if (targetKeys) {
    for (let m = 0; m < targetKeys.length; m += 1) {
      if (!Object.prototype.hasOwnProperty.call(items, targetKeys[m])) {
        missingKeys.push(targetKeys[m]);
      }
    }
  }

  return {
    items: items,
    orderedKeys: orderedKeys,
    totalScrolls: totalScrolls,
    reachedEnd: reachedEnd,
    missingKeys: missingKeys,
    collisions: collisions
  };
}

function applyScrollInputs(adapter, options) {
  if (!adapter) {
    throw new Error("applyScrollInputs requires an adapter");
  }
  const opts = options || {};
  const token = opts.token || opts.cancellationToken || null;
  const containerSelector = opts.containerSelector;
  const itemRule = opts.itemRule || {};
  const dataMap = opts.dataMap || {};
  const maxScrolls = typeof opts.maxScrolls === "number" && opts.maxScrolls >= 0 ? opts.maxScrolls : 20;
  const dismissKeyboard = opts.dismissKeyboard || false;
  const numericCompare = opts.numericCompare !== undefined ? Boolean(opts.numericCompare) : true;

  const targetKeys = Object.keys(dataMap);
  const remainingMap = {};
  for (let i = 0; i < targetKeys.length; i += 1) {
    remainingMap[targetKeys[i]] = true;
  }

  const appliedKeys = [];
  const failedKeys = [];
  let direction = opts.initialDirection === "backward" ? "backward" : "forward";
  let reversedOnce = false;
  let totalScrolls = 0;
  let dirScrolls = 0;
  let prevSnapshot = null;
  let sameSnapshotCount = 0;

  function remainingCount() {
    return Object.keys(remainingMap).length;
  }

  while (remainingCount() > 0 && dirScrolls <= maxScrolls) {
    checkToken(token);
    let dump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });
    let rows = extractVisibleRows(dump, containerSelector, itemRule);

    // Find keys currently visible that still need input
    const visibleTargetKeys = [];
    for (let r = 0; r < rows.length; r += 1) {
      if (remainingMap[rows[r].key]) {
        visibleTargetKeys.push(rows[r].key);
      }
    }

    for (let k = 0; k < visibleTargetKeys.length; k += 1) {
      checkToken(token);
      const key = visibleTargetKeys[k];
      if (!remainingMap[key]) {
        continue;
      }

      // Re-dump after previous input/keyboard dismissal to avoid stale node references
      if (k > 0) {
        dump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });
        rows = extractVisibleRows(dump, containerSelector, itemRule);
      }

      let targetRow = null;
      for (let j = 0; j < rows.length; j += 1) {
        if (rows[j].key === key) {
          targetRow = rows[j];
          break;
        }
      }

      if (!targetRow || !targetRow.inputNode) {
        continue;
      }

      const inputRes = actions.inputText(
        adapter,
        { nodeIndex: targetRow.inputNode.nodeIndex },
        String(dataMap[key]),
        {
          dump: dump,
          numericCompare: numericCompare,
          dismissKeyboard: dismissKeyboard,
          token: token
        }
      );

      if (inputRes.ok) {
        delete remainingMap[key];
        appliedKeys.push(key);
      } else {
        delete remainingMap[key];
        failedKeys.push({ key: key, reason: inputRes.reason || "input_failed" });
      }
    }

    if (remainingCount() === 0) {
      break;
    }

    const snapshot = buildRowSnapshot(rows);
    if (prevSnapshot !== null && snapshot === prevSnapshot) {
      sameSnapshotCount += 1;
      if (sameSnapshotCount >= 2) {
        if (!reversedOnce) {
          reversedOnce = true;
          direction = direction === "forward" ? "backward" : "forward";
          prevSnapshot = null;
          sameSnapshotCount = 0;
          dirScrolls = 0;
          continue;
        }
        break;
      }
    } else {
      sameSnapshotCount = 1;
      prevSnapshot = snapshot;
    }

    if (dirScrolls >= maxScrolls) {
      if (!reversedOnce) {
        reversedOnce = true;
        direction = direction === "forward" ? "backward" : "forward";
        prevSnapshot = null;
        sameSnapshotCount = 0;
        dirScrolls = 0;
        continue;
      }
      break;
    }

    scrollContainerOnce(adapter, containerSelector, direction, {
      dump: visibleTargetKeys.length > 0 ? undefined : dump,
      token: token,
      settleOptions: opts.settleOptions,
      swipeDurationMs: opts.swipeDurationMs
    });
    dirScrolls += 1;
    totalScrolls += 1;
  }

  const missingKeys = Object.keys(remainingMap);

  // Optional total summary verification
  let totalVerified = null;
  let actualTotal = null;
  const expectedTotal = opts.expectedTotal !== undefined ? opts.expectedTotal : null;

  if (opts.totalSummarySelector && expectedTotal !== null) {
    const finalDump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });
    const matches = waiter.findMatchingNodes(finalDump, opts.totalSummarySelector);
    if (matches.length > 0) {
      actualTotal = parseNumericValue(matches[0].text);
      totalVerified = actualTotal !== null && actualTotal === Number(expectedTotal);
    } else {
      totalVerified = false;
    }
  }

  const ok =
    missingKeys.length === 0 &&
    failedKeys.length === 0 &&
    (totalVerified === null || totalVerified === true);

  return {
    ok: ok,
    appliedKeys: appliedKeys,
    failedKeys: failedKeys,
    missingKeys: missingKeys,
    totalVerified: totalVerified,
    actualTotal: actualTotal,
    expectedTotal: expectedTotal,
    totalScrolls: totalScrolls
  };
}

module.exports = {
  parseNumericValue: parseNumericValue,
  computeOverlapSwipeCoords: computeOverlapSwipeCoords,
  extractVisibleRows: extractVisibleRows,
  scrollContainerOnce: scrollContainerOnce,
  scrollToTop: scrollToTop,
  scanScrollList: scanScrollList,
  applyScrollInputs: applyScrollInputs
};
