"use strict";

/**
 * Screen settle waiter & pre/post condition verifier.
 * - Detects screen readiness via structure hash stability (excluding System UI)
 * - Blocks settlement while loading indicators (ProgressBar etc.) are visible
 * - Supports early-exit when expectedSelector appears and its bounds stabilize
 * - Integrates with CancellationToken (throwOnCancel: true by default)
 */

const uiDumper = require("../perception/ui_dumper");

function matchesId(nodeId, selectorId) {
  if (!nodeId || !selectorId) {
    return false;
  }
  const actual = String(nodeId);
  const expected = String(selectorId);
  if (actual === expected) {
    return true;
  }
  // Allow matching short id against full "pkg:id/short_id"
  const suffix = ":id/" + expected;
  return actual.length >= suffix.length && actual.slice(-suffix.length) === suffix;
}

function matchesClassName(nodeClass, selectorClass) {
  if (!nodeClass || !selectorClass) {
    return false;
  }
  const actual = String(nodeClass);
  const expected = String(selectorClass);
  if (actual === expected) {
    return true;
  }
  const suffix = "." + expected;
  return actual.length >= suffix.length && actual.slice(-suffix.length) === suffix;
}

function boundsCenterDistance(a, b) {
  if (!Array.isArray(a) || a.length < 4 || !Array.isArray(b) || b.length < 4) {
    return Infinity;
  }
  const ax = (Number(a[0]) + Number(a[2])) / 2;
  const ay = (Number(a[1]) + Number(a[3])) / 2;
  const bx = (Number(b[0]) + Number(b[2])) / 2;
  const by = (Number(b[1]) + Number(b[3])) / 2;
  if (!isFinite(ax) || !isFinite(ay) || !isFinite(bx) || !isFinite(by)) {
    return Infinity;
  }
  const dx = ax - bx;
  const dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
}

function boundsOverlapOrNear(nodeBounds, targetBounds, tolerancePx) {
  if (
    !Array.isArray(nodeBounds) ||
    nodeBounds.length < 4 ||
    !Array.isArray(targetBounds) ||
    targetBounds.length < 4
  ) {
    return false;
  }
  const nl = Number(nodeBounds[0]);
  const nt = Number(nodeBounds[1]);
  const nr = Number(nodeBounds[2]);
  const nb = Number(nodeBounds[3]);
  const tl = Number(targetBounds[0]);
  const tt = Number(targetBounds[1]);
  const tr = Number(targetBounds[2]);
  const tb = Number(targetBounds[3]);
  if (nr <= nl || nb <= nt || tr <= tl || tb <= tt) {
    return false;
  }
  const tol = typeof tolerancePx === "number" && tolerancePx >= 0 ? tolerancePx : 60;
  const overlaps = nl <= tr + tol && nr >= tl - tol && nt <= tb + tol && nb >= tt - tol;
  if (overlaps) {
    return true;
  }
  return boundsCenterDistance(nodeBounds, targetBounds) <= tol;
}

function hasStrongSelectorAttr(selector) {
  if (!selector || typeof selector !== "object") {
    return false;
  }
  return Boolean(
    selector.nodeIndex !== undefined ||
      (typeof selector.id === "string" && selector.id.trim()) ||
      (typeof selector.text === "string" && selector.text.trim()) ||
      (typeof selector.textContains === "string" && selector.textContains.trim()) ||
      (typeof selector.desc === "string" && selector.desc.trim()) ||
      (typeof selector.descContains === "string" && selector.descContains.trim())
  );
}

function matchesSelector(node, selector) {
  if (!node || typeof node !== "object" || !selector || typeof selector !== "object") {
    return false;
  }

  let hasAnyCriterion = false;

  if (selector.nodeIndex !== undefined) {
    hasAnyCriterion = true;
    if (node.nodeIndex !== selector.nodeIndex) {
      return false;
    }
  }

  if (selector.id !== undefined) {
    hasAnyCriterion = true;
    if (!matchesId(node.id, selector.id)) {
      return false;
    }
  }

  if (selector.text !== undefined) {
    hasAnyCriterion = true;
    if (String(node.text || "") !== String(selector.text)) {
      return false;
    }
  }

  if (selector.textContains !== undefined) {
    hasAnyCriterion = true;
    if (String(node.text || "").indexOf(String(selector.textContains)) === -1) {
      return false;
    }
  }

  if (selector.desc !== undefined) {
    hasAnyCriterion = true;
    if (String(node.desc || "") !== String(selector.desc)) {
      return false;
    }
  }

  if (selector.descContains !== undefined) {
    hasAnyCriterion = true;
    if (String(node.desc || "").indexOf(String(selector.descContains)) === -1) {
      return false;
    }
  }

  if (selector.className !== undefined) {
    hasAnyCriterion = true;
    if (!matchesClassName(node.className, selector.className)) {
      return false;
    }
  }

  if (selector.clickable !== undefined) {
    hasAnyCriterion = true;
    if (Boolean(node.clickable) !== Boolean(selector.clickable)) {
      return false;
    }
  }

  if (selector.editable !== undefined) {
    hasAnyCriterion = true;
    if (Boolean(node.editable) !== Boolean(selector.editable)) {
      return false;
    }
  }

  if (selector.scrollable !== undefined) {
    hasAnyCriterion = true;
    if (Boolean(node.scrollable) !== Boolean(selector.scrollable)) {
      return false;
    }
  }

  if (selector.checked !== undefined) {
    hasAnyCriterion = true;
    if (Boolean(node.checked) !== Boolean(selector.checked)) {
      return false;
    }
  }

  if (selector.enabled !== undefined) {
    hasAnyCriterion = true;
    const nodeEnabled = node.enabled === undefined ? true : Boolean(node.enabled);
    if (nodeEnabled !== Boolean(selector.enabled)) {
      return false;
    }
  }

  if (Array.isArray(selector.bounds) && selector.bounds.length >= 4) {
    hasAnyCriterion = true;
    if (!hasStrongSelectorAttr(selector)) {
      if (!boundsOverlapOrNear(node.bounds, selector.bounds, 60)) {
        return false;
      }
    }
  }

  return hasAnyCriterion;
}

function collectNodesFromTree(tree, acc) {
  if (!Array.isArray(tree)) {
    return;
  }
  for (let i = 0; i < tree.length; i += 1) {
    const item = tree[i];
    if (!item || typeof item !== "object") {
      continue;
    }
    if (!item.group) {
      acc.push(item);
    }
    if (Array.isArray(item.children)) {
      collectNodesFromTree(item.children, acc);
    }
  }
}

function findMatchingNodes(dumpResult, selector) {
  if (!dumpResult || !selector) {
    return [];
  }

  let candidateNodes = [];
  if (Array.isArray(dumpResult.nodes)) {
    candidateNodes = dumpResult.nodes;
  } else if (Array.isArray(dumpResult.tree)) {
    collectNodesFromTree(dumpResult.tree, candidateNodes);
  }

  const matched = [];
  for (let i = 0; i < candidateNodes.length; i += 1) {
    if (matchesSelector(candidateNodes[i], selector)) {
      matched.push(candidateNodes[i]);
    }
  }
  if (Array.isArray(selector.bounds) && selector.bounds.length >= 4 && matched.length > 1) {
    matched.sort(function (a, b) {
      return boundsCenterDistance(a.bounds, selector.bounds) - boundsCenterDistance(b.bounds, selector.bounds);
    });
  }
  return matched;
}

function areBoundsEqual(b1, b2, tolerance) {
  if (!Array.isArray(b1) || !Array.isArray(b2) || b1.length < 4 || b2.length < 4) {
    return false;
  }
  const tol = typeof tolerance === "number" && tolerance >= 0 ? tolerance : 0;
  for (let i = 0; i < 4; i += 1) {
    if (Math.abs(Number(b1[i]) - Number(b2[i])) > tol) {
      return false;
    }
  }
  return true;
}

function waitForScreenSettle(adapter, options) {
  if (!adapter) {
    throw new Error("waitForScreenSettle requires an adapter");
  }

  const opts = options || {};
  const intervalMs = typeof opts.intervalMs === "number" && opts.intervalMs > 0 ? opts.intervalMs : 250;
  const timeoutMs = typeof opts.timeoutMs === "number" && opts.timeoutMs >= 0 ? opts.timeoutMs : 8000;
  const minSettleMs = typeof opts.minSettleMs === "number" && opts.minSettleMs >= 0 ? opts.minSettleMs : 0;
  const requiredStableCount =
    typeof opts.requiredStableCount === "number" && opts.requiredStableCount >= 1
      ? Math.floor(opts.requiredStableCount)
      : 2;
  const expectedSelector = opts.expectedSelector || null;
  const boundsTolerance = typeof opts.boundsTolerance === "number" ? opts.boundsTolerance : 0;
  const token = opts.token || opts.cancellationToken || null;
  const throwOnCancel = opts.throwOnCancel !== undefined ? Boolean(opts.throwOnCancel) : true;
  const dumpOptions = opts.dumpOptions || {};

  const nowFn = typeof adapter.now === "function" ? adapter.now : Date.now;
  const sleepFn = typeof adapter.sleep === "function" ? adapter.sleep : function () {};

  const startTime = nowFn();
  let attempts = 0;
  let lastDump = null;
  let prevHash = null;
  let stableHashCount = 0;
  let prevSelectorBounds = null;
  let stableSelectorCount = 0;

  function checkCancelled() {
    if (token && typeof token.isCancelled === "function" && token.isCancelled()) {
      if (throwOnCancel) {
        token.throwIfCancelled();
      }
      return {
        settled: false,
        reason: "cancelled",
        cancelReason: typeof token.getReason === "function" ? token.getReason() : "cancelled",
        dump: lastDump,
        elapsedMs: nowFn() - startTime,
        attempts: attempts
      };
    }
    return null;
  }

  while (true) {
    const cancelResult = checkCancelled();
    if (cancelResult) {
      return cancelResult;
    }

    attempts += 1;
    lastDump = uiDumper.dumpCurrentScreen(adapter, dumpOptions);
    const elapsedMs = nowFn() - startTime;

    if (lastDump.hasLoadingIndicator) {
      stableHashCount = 0;
      prevHash = null;
      stableSelectorCount = 0;
      prevSelectorBounds = null;
    } else {
      // 1. Expected selector early-exit path (tolerates dynamic timers/banners elsewhere)
      if (expectedSelector) {
        const matches = findMatchingNodes(lastDump, expectedSelector);
        if (matches.length > 0) {
          const targetNode = matches[0];
          const currentBounds = targetNode.bounds;
          if (prevSelectorBounds && areBoundsEqual(prevSelectorBounds, currentBounds, boundsTolerance)) {
            stableSelectorCount += 1;
          } else {
            stableSelectorCount = 1;
          }
          prevSelectorBounds = Array.isArray(currentBounds) ? currentBounds.slice() : null;

          if (stableSelectorCount >= requiredStableCount && elapsedMs >= minSettleMs) {
            return {
              settled: true,
              reason: "expected_selector_stable",
              dump: lastDump,
              matchedNode: targetNode,
              elapsedMs: elapsedMs,
              attempts: attempts
            };
          }
        } else {
          stableSelectorCount = 0;
          prevSelectorBounds = null;
        }
      } else {
        // 2. Full screen structure hash stability path
        if (prevHash !== null && prevHash === lastDump.screenHash) {
          stableHashCount += 1;
        } else {
          stableHashCount = 1;
        }
        prevHash = lastDump.screenHash;

        if (stableHashCount >= requiredStableCount && elapsedMs >= minSettleMs) {
          return {
            settled: true,
            reason: "screen_hash_stable",
            dump: lastDump,
            matchedNode: null,
            elapsedMs: elapsedMs,
            attempts: attempts
          };
        }
      }
    }

    if (elapsedMs >= timeoutMs) {
      return {
        settled: false,
        reason: lastDump.hasLoadingIndicator ? "loading_timeout" : "timeout",
        dump: lastDump,
        matchedNode: null,
        elapsedMs: elapsedMs,
        attempts: attempts
      };
    }

    const remainingMs = timeoutMs - elapsedMs;
    const sleepDuration = remainingMs < intervalMs ? remainingMs : intervalMs;
    if (sleepDuration > 0) {
      try {
        sleepFn(sleepDuration);
      } catch (sleepErr) {
        const cancelAfterSleep = checkCancelled();
        if (cancelAfterSleep) {
          return cancelAfterSleep;
        }
        throw sleepErr;
      }
    }
  }
}

function checkCondition(dumpResult, condition) {
  if (!condition || typeof condition !== "object") {
    return {
      passed: true,
      reason: "no_condition",
      matchedNode: null
    };
  }

  const expectExists = condition.exists !== undefined ? Boolean(condition.exists) : true;
  const matches = condition.selector ? findMatchingNodes(dumpResult, condition.selector) : [];
  const matchedNode = matches.length > 0 ? matches[0] : null;

  if (!expectExists) {
    if (!matchedNode) {
      return {
        passed: true,
        reason: "absent_as_expected",
        matchedNode: null
      };
    }
    return {
      passed: false,
      reason: "unexpected_element_present",
      matchedNode: matchedNode
    };
  }

  if (!matchedNode) {
    return {
      passed: false,
      reason: "element_not_found",
      matchedNode: null
    };
  }

  if (condition.enabled !== undefined) {
    const actualEnabled = matchedNode.enabled === undefined ? true : Boolean(matchedNode.enabled);
    if (actualEnabled !== Boolean(condition.enabled)) {
      return {
        passed: false,
        reason: "enabled_mismatch",
        matchedNode: matchedNode
      };
    }
  }

  if (condition.expectedText !== undefined) {
    const actualText = String(matchedNode.text || "");
    const expectedText = String(condition.expectedText);
    const operator = condition.operator || "equals";

    if (operator === "contains") {
      if (actualText.indexOf(expectedText) === -1) {
        return {
          passed: false,
          reason: "text_not_contained",
          matchedNode: matchedNode
        };
      }
    } else if (operator === "not_equals") {
      if (actualText === expectedText) {
        return {
          passed: false,
          reason: "text_should_differ",
          matchedNode: matchedNode
        };
      }
    } else {
      if (actualText !== expectedText) {
        return {
          passed: false,
          reason: "text_mismatch",
          matchedNode: matchedNode
        };
      }
    }
  }

  if (condition.textContains !== undefined) {
    const actualText2 = String(matchedNode.text || "");
    if (actualText2.indexOf(String(condition.textContains)) === -1) {
      return {
        passed: false,
        reason: "text_not_contained",
        matchedNode: matchedNode
      };
    }
  }

  return {
    passed: true,
    reason: "condition_met",
    matchedNode: matchedNode
  };
}

function verifyPreCondition(adapter, condition, options) {
  const opts = options || {};
  const dump = opts.dump || uiDumper.dumpCurrentScreen(adapter, opts.dumpOptions);
  const result = checkCondition(dump, condition);
  result.dump = dump;
  return result;
}

function verifyPostCondition(adapter, condition, options) {
  const opts = options || {};
  let settleResult = null;
  let dump = opts.dump || null;

  if (!dump) {
    if (opts.waitForSettle !== false) {
      const waitOpts = {
        intervalMs: opts.intervalMs,
        timeoutMs: opts.timeoutMs,
        minSettleMs: opts.minSettleMs,
        requiredStableCount: opts.requiredStableCount,
        expectedSelector:
          opts.expectedSelector || (condition && condition.exists !== false ? condition.selector : null),
        token: opts.token || opts.cancellationToken,
        throwOnCancel: opts.throwOnCancel,
        dumpOptions: opts.dumpOptions
      };
      settleResult = waitForScreenSettle(adapter, waitOpts);
      dump = settleResult.dump;
    } else {
      dump = uiDumper.dumpCurrentScreen(adapter, opts.dumpOptions);
    }
  }

  const result = checkCondition(dump, condition);
  result.dump = dump;
  result.settleResult = settleResult;
  return result;
}

module.exports = {
  boundsCenterDistance: boundsCenterDistance,
  boundsOverlapOrNear: boundsOverlapOrNear,
  matchesSelector: matchesSelector,
  findMatchingNodes: findMatchingNodes,
  areBoundsEqual: areBoundsEqual,
  waitForScreenSettle: waitForScreenSettle,
  checkCondition: checkCondition,
  verifyPreCondition: verifyPreCondition,
  verifyPostCondition: verifyPostCondition
};
