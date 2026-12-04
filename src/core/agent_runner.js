"use strict";

/**
 * Action DSL Executor & Decision-1 Macro Step Recovery
 * - Reusable Action DSL executor used by macro_player
 * - Single-shot healStep() powered exclusively by Gemini Decision 1 (classification-only)
 */

const uiDumper = require("../perception/ui_dumper");
const visionCaptureModule = require("../perception/vision_capture");
const waiter = require("../primitives/waiter");
const actions = require("../primitives/actions");
const scrollEngine = require("../primitives/scroll_engine");
const computeSandbox = require("../primitives/compute_sandbox");
const guardrails = require("../safety/guardrails");
const schemas = require("../ai/schemas");
const decisionRouter = require("../ai/decision_router");

function lookupVarPath(vars, pathStr) {
  if (!vars || typeof vars !== "object") {
    return undefined;
  }
  const parts = String(pathStr || "").trim().split(".");
  let current = vars;
  for (let i = 0; i < parts.length; i += 1) {
    if (current === null || current === undefined || typeof current !== "object") {
      return undefined;
    }
    current = current[parts[i]];
  }
  return current;
}

function resolveTemplateString(input, vars) {
  if (typeof input !== "string") {
    return input;
  }
  return input.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, function (full, keyPath) {
    const val = lookupVarPath(vars, keyPath);
    if (val === undefined || val === null) {
      return full;
    }
    if (typeof val === "object") {
      return JSON.stringify(val);
    }
    return String(val);
  });
}

function resolveTemplateDeep(value, vars) {
  if (typeof value === "string") {
    const exactMatch = value.match(/^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}$/);
    if (exactMatch) {
      const exactVal = lookupVarPath(vars, exactMatch[1]);
      if (exactVal !== undefined) {
        return exactVal;
      }
    }
    return resolveTemplateString(value, vars);
  }
  if (Array.isArray(value)) {
    const arr = [];
    for (let i = 0; i < value.length; i += 1) {
      arr.push(resolveTemplateDeep(value[i], vars));
    }
    return arr;
  }
  if (value && typeof value === "object") {
    const out = {};
    const keys = Object.keys(value);
    for (let j = 0; j < keys.length; j += 1) {
      out[keys[j]] = resolveTemplateDeep(value[keys[j]], vars);
    }
    return out;
  }
  return value;
}

function snapshotNode(node) {
  if (!node || typeof node !== "object") {
    return null;
  }
  return {
    id: node.id || "",
    text: node.text || "",
    desc: node.desc || "",
    className: node.className || "",
    bounds: Array.isArray(node.bounds) ? node.bounds.slice() : null,
    clickable: Boolean(node.clickable),
    editable: Boolean(node.editable),
    scrollable: Boolean(node.scrollable)
  };
}

function unwrapBalancesSource(source) {
  if (!source || typeof source !== "object") {
    return source;
  }
  // Auto-unwrap scanScrollList output: { items: { key: { value } }, orderedKeys: [...] }
  if (source.items && typeof source.items === "object" && !Array.isArray(source.items)) {
    const map = {};
    const keys = Array.isArray(source.orderedKeys) ? source.orderedKeys : Object.keys(source.items);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const entry = source.items[k];
      if (entry && typeof entry === "object" && typeof entry.value === "number") {
        map[k] = entry.value;
      } else if (typeof entry === "number") {
        map[k] = entry;
      }
    }
    return map;
  }
  return source;
}

function coerceIntegerIfNumericString(val) {
  if (typeof val === "string" && /^-?\d[\d,]*$/.test(val.trim())) {
    return Number(val.trim().replace(/,/g, ""));
  }
  return val;
}

function resolveComputeInputs(action, vars) {
  const inputVars = {};
  if (action.inputVars && typeof action.inputVars === "object") {
    const keys = Object.keys(action.inputVars);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const rawRef = action.inputVars[k];
      if (typeof rawRef === "string" && vars && Object.prototype.hasOwnProperty.call(vars, rawRef)) {
        inputVars[k] = vars[rawRef];
      } else {
        inputVars[k] = resolveTemplateDeep(rawRef, vars);
      }
    }
  }

  const params = resolveTemplateDeep(action.params || {}, vars);

  if (inputVars.balances !== undefined) {
    inputVars.balances = unwrapBalancesSource(inputVars.balances);
  }
  if (params.balances !== undefined) {
    params.balances = unwrapBalancesSource(params.balances);
  }
  if (inputVars.totalAmount !== undefined) {
    inputVars.totalAmount = coerceIntegerIfNumericString(inputVars.totalAmount);
  }
  if (params.totalAmount !== undefined) {
    params.totalAmount = coerceIntegerIfNumericString(params.totalAmount);
  }
  if (params.unit !== undefined) {
    params.unit = coerceIntegerIfNumericString(params.unit);
  }
  if (params.minPay !== undefined) {
    params.minPay = coerceIntegerIfNumericString(params.minPay);
  }
  if (params.maxPayPerUser !== undefined && params.maxPayPerUser !== null) {
    params.maxPayPerUser = coerceIntegerIfNumericString(params.maxPayPerUser);
  }

  return { inputVars: inputVars, params: params };
}

function executeDslAction(rawAction, runtime) {
  const rt = runtime || {};
  const adapter = rt.adapter;
  const vars = rt.vars || {};
  const config = rt.config || {};
  const confirmDialog = rt.confirmDialog || null;
  const token = rt.token || null;
  const currentDump = rt.currentDump || null;

  if (token && typeof token.throwIfCancelled === "function") {
    token.throwIfCancelled();
  }

  const action = resolveTemplateDeep(rawAction, vars);
  schemas.normalizeActionJsonFields(action);
  const blockedPackages = Array.isArray(config.blockedPackages) ? config.blockedPackages : [];
  const customSensitiveKeywords = Array.isArray(config.customSensitiveKeywords)
    ? config.customSensitiveKeywords
    : [];
  const stopBeforePay = config.stopBeforePay !== undefined ? Boolean(config.stopBeforePay) : true;
  const skipPermissions = Boolean(config.skipPermissions) && !stopBeforePay;

  const currentPackage =
    (currentDump && currentDump.packageName) ||
    (adapter && typeof adapter.getCurrentPackage === "function" ? adapter.getCurrentPackage() : "");

  // Enforce blocked package check before any non-meta action
  if (
    action.type !== "launch_app" &&
    action.type !== "ask_user" &&
    action.type !== "finish" &&
    guardrails.isBlockedPackage(currentPackage, blockedPackages)
  ) {
    return {
      ok: false,
      blocked: true,
      stopExecution: true,
      reason: "blocked_package",
      packageName: currentPackage
    };
  }

  if (action.type === "launch_app") {
    const res = actions.launchApp(
      adapter,
      { packageName: action.packageName, appName: action.appName },
      {
        currentPackage: currentPackage,
        dump: currentDump,
        blockedPackages: blockedPackages,
        token: token,
        waitForSettle: rt.settleOptions || false
      }
    );
    return {
      ok: Boolean(res.ok),
      blocked: Boolean(res.blocked),
      stopExecution: Boolean(res.blocked),
      reason: res.reason || (res.ok ? "ok" : "launch_failed"),
      detail: res
    };
  }

  if (action.type === "tap") {
    const guardContext = {
      currentPackage: currentPackage,
      blockedPackages: blockedPackages,
      customSensitiveKeywords: customSensitiveKeywords,
      stopBeforePay: stopBeforePay,
      skipPermissions: skipPermissions
    };

    const tapRes = actions.tap(adapter, action.selector, {
      dump: currentDump,
      guardContext: guardContext,
      longClick: Boolean(action.longClick),
      allowBoundsFallback: rt.allowBoundsFallback,
      token: token,
      waitForSettle: rt.settleOptions || false
    });

    const nodeSnap = snapshotNode(tapRes.node);

    if (tapRes.blocked && tapRes.guard) {
      if (tapRes.guard.decision === "block") {
        return {
          ok: false,
          blocked: true,
          stopExecution: true,
          reason: tapRes.guard.reason,
          guard: tapRes.guard,
          resolvedNodeSnapshot: nodeSnap
        };
      }

      const isStopMode = tapRes.guard.decision === "stop_before_pay";
      const approval =
        confirmDialog && typeof confirmDialog.requestSensitiveApproval === "function"
          ? confirmDialog.requestSensitiveApproval({
              summaryMessage:
                `민감한 버튼(${(tapRes.node && (tapRes.node.text || tapRes.node.desc || tapRes.node.id)) || "대상"}) 클릭이 감지되었습니다.`,
              matchedKeyword: tapRes.guard.matchedKeyword,
              stopBeforePay: isStopMode,
              allowOneTimeOverride: true,
              token: token
            })
          : { approved: false, stoppedBeforePay: isStopMode, reason: isStopMode ? "stop_before_pay" : "approval_required" };

      if (!approval || !approval.approved) {
        return {
          ok: false,
          stoppedBeforePay: Boolean(isStopMode || (approval && approval.stoppedBeforePay)),
          stopExecution: true,
          reason: (approval && approval.reason) || (isStopMode ? "stop_before_pay" : "user_rejected"),
          guard: tapRes.guard,
          resolvedNodeSnapshot: nodeSnap
        };
      }

      // Allow approval dialog to dismiss and target app window to regain focus before executing tap
      if (adapter && typeof adapter.sleep === "function") {
        try {
          adapter.sleep(200);
        } catch (sleepErr) {
          if (token && typeof token.isCancelled === "function" && token.isCancelled()) {
            token.throwIfCancelled();
          }
        }
        if (token && typeof token.throwIfCancelled === "function") {
          token.throwIfCancelled();
        }
      }

      // User explicitly approved this single sensitive tap
      const approvedTap = actions.tap(adapter, action.selector, {
        dump: currentDump,
        longClick: Boolean(action.longClick),
        allowBoundsFallback: rt.allowBoundsFallback,
        token: token,
        waitForSettle: rt.settleOptions || false
      });
      return {
        ok: Boolean(approvedTap.ok),
        approved: true,
        method: approvedTap.method,
        reason: approvedTap.reason || (approvedTap.ok ? "ok" : "tap_failed"),
        resolvedNodeSnapshot: snapshotNode(approvedTap.node) || nodeSnap
      };
    }

    return {
      ok: Boolean(tapRes.ok),
      method: tapRes.method,
      reason: tapRes.reason || (tapRes.ok ? "ok" : "tap_failed"),
      resolvedNodeSnapshot: nodeSnap
    };
  }

  if (action.type === "input") {
    const inputRes = actions.inputText(adapter, action.selector, action.value, {
      dump: currentDump,
      inputMethod: action.inputMethod,
      keyboardFallback: action.keyboardFallback,
      allowBoundsFallback: rt.allowBoundsFallback,
      keyDelayMs: action.keyDelayMs,
      clearFirst: action.clearFirst,
      dismissKeyboard: action.dismissKeyboard,
      numericCompare: action.numericCompare,
      token: token
    });
    return {
      ok: Boolean(inputRes.ok),
      method: inputRes.method,
      reason: inputRes.reason || (inputRes.ok ? "ok" : "input_failed"),
      resolvedNodeSnapshot: snapshotNode(inputRes.node)
    };
  }

  if (action.type === "back") {
    const backRes = actions.pressBack(adapter, {
      count: action.count || 1,
      token: token,
      waitForSettle: rt.settleOptions || false
    });
    return {
      ok: Boolean(backRes.ok),
      reason: backRes.ok ? "ok" : "back_failed"
    };
  }

  if (action.type === "swipe") {
    const swipeRes = actions.swipeScreen(adapter, {
      direction: action.direction,
      from: action.from,
      to: action.to,
      containerSelector: action.containerSelector,
      dump: currentDump,
      token: token,
      waitForSettle: rt.settleOptions || false
    });
    return {
      ok: Boolean(swipeRes.ok),
      reason: swipeRes.reason || (swipeRes.ok ? "ok" : "swipe_failed")
    };
  }

  if (action.type === "wait_for") {
    const waitRes = waiter.waitForScreenSettle(adapter, {
      expectedSelector: action.selector,
      timeoutMs: action.timeoutMs || 8000,
      intervalMs: rt.settleOptions && rt.settleOptions.intervalMs,
      token: token,
      dumpOptions: { maskPii: false }
    });
    return {
      ok: Boolean(waitRes.settled),
      reason: waitRes.reason,
      resolvedNodeSnapshot: snapshotNode(waitRes.matchedNode)
    };
  }

  if (action.type === "assert") {
    const condRes = waiter.verifyPreCondition(
      adapter,
      {
        selector: action.selector,
        expectedText: action.expectedText,
        textContains: action.textContains,
        operator: action.operator,
        exists: action.exists,
        enabled: action.enabled
      },
      { dump: currentDump }
    );
    return {
      ok: Boolean(condRes.passed),
      reason: condRes.reason,
      resolvedNodeSnapshot: snapshotNode(condRes.matchedNode)
    };
  }

  if (action.type === "scan_scroll_list") {
    const scanRes = scrollEngine.scanScrollList(adapter, {
      containerSelector: action.containerSelector,
      itemRule: action.itemRule,
      scrollToTop: action.scrollToTop,
      maxScrolls: action.maxScrolls,
      targetKeys: action.targetKeys,
      onKeyCollision: action.onKeyCollision,
      token: token,
      settleOptions: rt.settleOptions
    });
    vars[action.saveAs] = scanRes;
    return {
      ok: true,
      reason: "ok",
      detail: {
        count: scanRes.orderedKeys.length,
        totalScrolls: scanRes.totalScrolls
      }
    };
  }

  if (action.type === "compute") {
    const prepared = resolveComputeInputs(action, vars);
    const compRes = computeSandbox.executeCompute({
      expressionType: action.expressionType,
      inputVars: prepared.inputVars,
      params: prepared.params
    });
    vars[action.saveAs] = compRes;
    return {
      ok: true,
      reason: "ok",
      detail: compRes
    };
  }

  if (action.type === "apply_scroll_inputs") {
    let rawData = action.dataMap || (action.dataVar ? vars[action.dataVar] : null);
    if (rawData && typeof rawData === "object" && rawData.paymentMap && typeof rawData.paymentMap === "object") {
      rawData = rawData.paymentMap;
    }
    const expectedTotal =
      action.expectedTotal !== undefined
        ? coerceIntegerIfNumericString(action.expectedTotal)
        : undefined;

    const applyRes = scrollEngine.applyScrollInputs(adapter, {
      containerSelector: action.containerSelector,
      itemRule: action.itemRule,
      dataMap: rawData || {},
      dismissKeyboard: action.dismissKeyboard,
      initialDirection: action.initialDirection,
      maxScrolls: action.maxScrolls,
      totalSummarySelector: action.totalSummarySelector,
      expectedTotal: expectedTotal,
      numericCompare: action.numericCompare,
      token: token,
      settleOptions: rt.settleOptions
    });
    return {
      ok: Boolean(applyRes.ok),
      reason: applyRes.ok ? "ok" : "apply_scroll_inputs_failed",
      detail: applyRes
    };
  }

  if (action.type === "ask_user") {
    if (!confirmDialog || typeof confirmDialog.requestUserInput !== "function") {
      return {
        ok: false,
        stopExecution: true,
        reason: "no_input_dialog"
      };
    }
    const inputRes = confirmDialog.requestUserInput({
      promptMessage: action.promptMessage,
      fields: action.fields,
      token: token
    });
    if (!inputRes || !inputRes.submitted) {
      return {
        ok: false,
        stopExecution: true,
        reason: (inputRes && inputRes.reason) || "user_cancelled_input"
      };
    }
    const values = inputRes.values || {};
    const vKeys = Object.keys(values);
    for (let i = 0; i < vKeys.length; i += 1) {
      vars[vKeys[i]] = values[vKeys[i]];
    }
    if (action.saveAs) {
      vars[action.saveAs] = values;
    }
    return {
      ok: true,
      reason: "ok",
      detail: values
    };
  }

  if (action.type === "confirm_user") {
    if (skipPermissions) {
      return {
        ok: true,
        approved: true,
        skippedPermission: true,
        reason: "skip_permissions"
      };
    }

    const isStopMode = Boolean(stopBeforePay || action.stopBeforeFinalTap);
    const approval =
      confirmDialog && typeof confirmDialog.requestSensitiveApproval === "function"
        ? confirmDialog.requestSensitiveApproval({
            summaryMessage: action.summaryMessage,
            stopBeforePay: isStopMode,
            allowOneTimeOverride: true,
            token: token
          })
        : { approved: false, stoppedBeforePay: isStopMode, reason: isStopMode ? "stop_before_pay" : "user_rejected" };

    if (!approval || !approval.approved) {
      return {
        ok: false,
        stoppedBeforePay: Boolean(isStopMode || (approval && approval.stoppedBeforePay)),
        stopExecution: true,
        reason: (approval && approval.reason) || (isStopMode ? "stop_before_pay" : "user_rejected")
      };
    }
    return {
      ok: true,
      approved: true,
      reason: "user_approved"
    };
  }

  if (action.type === "finish") {
    return {
      ok: true,
      finished: true,
      resultMessage: String(action.resultMessage || "완료"),
      reason: "finished"
    };
  }

  return {
    ok: false,
    reason: `unsupported_action:${action.type}`
  };
}

function healStep(params) {
  const opts = params || {};
  const adapter = opts.adapter;
  const geminiClient = opts.geminiClient;
  const visionCapture = opts.visionCapture || null;
  const config = opts.config || {};
  const vars = opts.vars || {};
  const token = opts.token || null;

  if (token && typeof token.throwIfCancelled === "function") {
    token.throwIfCancelled();
  }

  if (!geminiClient || typeof geminiClient.decide !== "function") {
    return {
      ok: false,
      reason: "decision_client_unavailable"
    };
  }

  const piiMaskingEnabled = config.piiMaskingEnabled !== undefined ? Boolean(config.piiMaskingEnabled) : true;
  const blockedPackages = Array.isArray(config.blockedPackages) ? config.blockedPackages : [];
  const screenDump = uiDumper.dumpCurrentScreen(adapter, { maskPii: piiMaskingEnabled });

  if (guardrails.isBlockedPackage(screenDump.packageName, blockedPackages)) {
    return {
      ok: false,
      blocked: true,
      reason: "blocked_package",
      packageName: screenDump.packageName
    };
  }

  // Attach screenshot ONLY when the UI tree lacks sufficient labels/nodes
  let imageBase64 = null;
  let imageMimeType = null;
  if (
    visionCapture &&
    typeof visionCapture.captureScreenBase64 === "function" &&
    visionCaptureModule.shouldUseVisionFallback(screenDump)
  ) {
    const cap = visionCapture.captureScreenBase64({ token: token });
    if (cap && cap.ok && cap.base64) {
      imageBase64 = cap.base64;
      imageMimeType = cap.mimeType || "image/jpeg";
    }
  }

  const routed = decisionRouter.decideRecoveryStep({
    goal: opts.goal || "",
    failedStep: opts.failedStep,
    failureReason: opts.failureReason,
    screenDump: screenDump,
    remainingSteps: opts.remainingSteps || null,
    healAttempt: opts.healAttempt,
    maxHealAttempts: opts.maxHealAttempts,
    geminiClient: geminiClient,
    decisionModel: config.decisionModel || "gemini-decision-1",
    confidenceThreshold: config.decisionConfidenceThreshold,
    imageBase64: imageBase64,
    imageMimeType: imageMimeType,
    token: token
  });

  if (!routed || !routed.ok || !routed.action) {
    return {
      ok: false,
      reason: (routed && routed.reason) || "decision_recovery_failed",
      confidence: routed && typeof routed.confidence === "number" ? routed.confidence : 0,
      rawChoice: routed && routed.rawChoice ? routed.rawChoice : ""
    };
  }

  const validation = schemas.validateAction(routed.action, { forbidNodeIndex: false });
  if (!validation.valid) {
    return {
      ok: false,
      reason: "invalid_heal_response",
      errors: validation.errors
    };
  }

  const execDump = piiMaskingEnabled
    ? uiDumper.dumpCurrentScreen(adapter, { maskPii: false })
    : screenDump;

  const execRes = executeDslAction(routed.action, {
    adapter: adapter,
    vars: vars,
    config: config,
    confirmDialog: opts.confirmDialog || null,
    token: token,
    currentDump: execDump,
    allowBoundsFallback: true,
    settleOptions: opts.settleOptions || null
  });

  return {
    ok: Boolean(execRes.ok),
    thought: routed.thought || "",
    action: routed.action,
    routedChoice: routed.routedChoice || "",
    confidence: routed.confidence,
    replacesFailedStep: Boolean(routed.replacesFailedStep),
    continueHealing: Boolean(routed.continueHealing),
    execResult: execRes
  };
}

module.exports = {
  resolveTemplateString: resolveTemplateString,
  resolveTemplateDeep: resolveTemplateDeep,
  executeDslAction: executeDslAction,
  healStep: healStep
};
