"use strict";

/**
 * Real-time AI Agent Runner (Observe -> Settle -> Think -> Act)
 * - Reusable 13-type Action DSL executor (also used by Phase 4 macro_player)
 * - Enforces maxSteps, maxApiCalls budget, and Stuck Loop Detector
 * - Records resolvedNodeSnapshot in execution trace for Phase 4 macro compilation
 * - Supports single-shot healStep() for macro replay self-healing
 */

const uiDumper = require("../perception/ui_dumper");
const visionCaptureModule = require("../perception/vision_capture");
const waiter = require("../primitives/waiter");
const actions = require("../primitives/actions");
const scrollEngine = require("../primitives/scroll_engine");
const computeSandbox = require("../primitives/compute_sandbox");
const guardrails = require("../safety/guardrails");
const schemas = require("../ai/schemas");
const prompts = require("../ai/prompts");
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

function buildActionSignature(action) {
  if (!action || typeof action !== "object") {
    return "null";
  }
  const keyParts = {
    type: action.type || "",
    selector: action.selector || null,
    value: action.value !== undefined ? action.value : null,
    direction: action.direction || null,
    packageName: action.packageName || null,
    appName: action.appName || null
  };
  return JSON.stringify(keyParts);
}

function createStuckDetector(options) {
  const opts = options || {};
  const threshold = typeof opts.threshold === "number" && opts.threshold >= 2 ? Math.floor(opts.threshold) : 3;
  const maxRecoveryFailures =
    typeof opts.maxRecoveryFailures === "number" && opts.maxRecoveryFailures >= 1
      ? Math.floor(opts.maxRecoveryFailures)
      : 2;

  let lastSignature = null;
  let streak = 0;
  let lastScreenHash = null;
  let recoveryFailures = 0;

  function record(screenHash, action) {
    const hash = String(screenHash || "");
    const sig = `${hash}|${buildActionSignature(action)}`;

    if (lastScreenHash !== null && hash !== lastScreenHash) {
      recoveryFailures = 0;
    }
    lastScreenHash = hash;

    if (sig === lastSignature) {
      streak += 1;
    } else {
      lastSignature = sig;
      streak = 1;
    }

    if (streak >= threshold) {
      recoveryFailures += 1;
      streak = 0;
      const shouldAbort = recoveryFailures >= maxRecoveryFailures;
      return {
        isStuck: true,
        shouldAbort: shouldAbort,
        recoveryFailures: recoveryFailures,
        feedback:
          `Previous action (${action && action.type ? action.type : "unknown"}) repeated on identical screen hash (${hash}) ` +
          `without progress. Try a completely different strategy (e.g., scroll, back, alternate selector, or ask_user).`
      };
    }

    return {
      isStuck: false,
      shouldAbort: false,
      recoveryFailures: recoveryFailures,
      feedback: null
    };
  }

  return {
    record: record
  };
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

function runAgentTask(params) {
  const opts = params || {};
  const goal = String(opts.goal || "").trim();
  const adapter = opts.adapter;
  const geminiClient = opts.geminiClient;
  const visionCapture = opts.visionCapture || null;
  const confirmDialog = opts.confirmDialog || null;
  const config = opts.config || {};
  const logger = opts.logger || null;
  const token = opts.token || opts.cancellationToken || null;
  const settleOptions = opts.settleOptions || null;
  const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;

  function emitProgress(evt) {
    if (!onProgress) {
      return;
    }
    try {
      onProgress(evt);
    } catch (err) {
      // Never allow progress listener error to interrupt execution
    }
  }

  const maxSteps = typeof config.maxSteps === "number" && config.maxSteps > 0 ? Math.floor(config.maxSteps) : 25;
  const maxApiCalls =
    typeof config.maxApiCalls === "number" && config.maxApiCalls > 0 ? Math.floor(config.maxApiCalls) : 25;
  const piiMaskingEnabled = config.piiMaskingEnabled !== undefined ? Boolean(config.piiMaskingEnabled) : true;
  const blockedPackages = Array.isArray(config.blockedPackages) ? config.blockedPackages : [];

  const vars = {};
  if (opts.initialVars && typeof opts.initialVars === "object") {
    const initKeys = Object.keys(opts.initialVars);
    for (let i = 0; i < initKeys.length; i += 1) {
      vars[initKeys[i]] = opts.initialVars[initKeys[i]];
    }
  }

  const history = [];
  const trace = [];
  const stuckDetector = createStuckDetector({
    threshold: opts.stuckThreshold || 3,
    maxRecoveryFailures: opts.maxRecoveryFailures || 2
  });
  const responseSchema = schemas.buildAgentStepResponseSchema();

  const demoRepo = opts.demoRepo || null;
  const explicitDemo = opts.demonstration || null;
  let activeDemo = explicitDemo;
  let lastDemoLookupPkg = "";

  function isTransientSystemPackage(pkg) {
    const lower = String(pkg || "").trim().toLowerCase();
    return (
      lower === "android" ||
      lower === "com.android.permissioncontroller" ||
      lower === "com.google.android.permissioncontroller" ||
      lower === "com.android.documentsui" ||
      lower === "com.google.android.documentsui" ||
      lower === "com.google.android.packageinstaller" ||
      lower === "com.android.packageinstaller"
    );
  }

  let apiCalls = 0;
  let stepsExecuted = 0;
  let stuckFeedback = null;
  let requestVisionNext = false;

  for (let step = 1; step <= maxSteps; step += 1) {
    guardrails.waitIfTokenPaused(token, adapter);

    const stepStart = adapter && typeof adapter.now === "function" ? adapter.now() : Date.now();
    const pauseEpochAtObserve = guardrails.getTokenPauseEpoch(token);
    stepsExecuted = step;

    // 1. Observe: dump current screen (with PII masking for LLM)
    const llmScreenDump = uiDumper.dumpCurrentScreen(adapter, {
      maskPii: piiMaskingEnabled
    });

    if (guardrails.isBlockedPackage(llmScreenDump.packageName, blockedPackages)) {
      return {
        ok: false,
        status: "blocked",
        reason: "blocked_package",
        packageName: llmScreenDump.packageName,
        vars: vars,
        trace: trace,
        history: history,
        steps: stepsExecuted,
        apiCalls: apiCalls
      };
    }

    // Dynamically match/hot-swap a relevant recorded demonstration for the active app package
    if (!explicitDemo && demoRepo && typeof demoRepo.findRelevant === "function") {
      const observedPkg = String(llmScreenDump.packageName || "").trim();
      if (observedPkg && observedPkg !== lastDemoLookupPkg && !isTransientSystemPackage(observedPkg)) {
        lastDemoLookupPkg = observedPkg;
        try {
          const matchedDemos = demoRepo.findRelevant(observedPkg, goal, 1);
          activeDemo = Array.isArray(matchedDemos) && matchedDemos.length > 0 ? matchedDemos[0] : null;
        } catch (demoLookupErr) {
          activeDemo = null;
        }
      }
    }

    emitProgress({
      source: "agent",
      phase: "observe",
      step: step,
      maxSteps: maxSteps,
      packageName: llmScreenDump.packageName || "",
      nodeCount: Array.isArray(llmScreenDump.nodes) ? llmScreenDump.nodes.length : 0,
      hasLoadingIndicator: Boolean(llmScreenDump.hasLoadingIndicator),
      activeDemoId: activeDemo && activeDemo.id ? activeDemo.id : "",
      activeDemoTitle: activeDemo && activeDemo.title ? activeDemo.title : ""
    });

    // 2. API call budget guard
    if (apiCalls >= maxApiCalls) {
      return {
        ok: false,
        status: "budget_exceeded",
        reason: "max_api_calls_reached",
        vars: vars,
        trace: trace,
        history: history,
        steps: stepsExecuted,
        apiCalls: apiCalls
      };
    }

    // 3. Optional on-demand Vision capture
    let imageBase64 = null;
    let imageMimeType = null;
    if (
      visionCapture &&
      typeof visionCapture.captureScreenBase64 === "function" &&
      (requestVisionNext || visionCaptureModule.shouldUseVisionFallback(llmScreenDump))
    ) {
      emitProgress({
        source: "agent",
        phase: "vision",
        step: step,
        maxSteps: maxSteps
      });
      const cap = visionCapture.captureScreenBase64({ token: token });
      if (cap && cap.ok && cap.base64) {
        imageBase64 = cap.base64;
        imageMimeType = cap.mimeType || "image/jpeg";
      }
      emitProgress({
        source: "agent",
        phase: "vision_done",
        step: step,
        maxSteps: maxSteps,
        ok: Boolean(cap && cap.ok && cap.base64),
        reason: (cap && cap.reason) || (cap && cap.ok ? "ok" : "capture_failed")
      });
      requestVisionNext = false;
    }

    // 4. Think: Hybrid routing (Gemini Decision 1 fast path -> Generative Gemini fallback)
    const thinkStart = adapter && typeof adapter.now === "function" ? adapter.now() : Date.now();
    const canTryDecision =
      config.useDecisionRouter !== false &&
      typeof geminiClient.decide === "function" &&
      !stuckFeedback &&
      !activeDemo;
    const decisionModelName = config.decisionModel || "gemini-decision-1";

    emitProgress({
      source: "agent",
      phase: "think",
      step: step,
      maxSteps: maxSteps,
      model: canTryDecision ? decisionModelName : config.model || "",
      route: canTryDecision ? "decision" : "generative",
      hasImage: Boolean(imageBase64),
      nodeCount: Array.isArray(llmScreenDump.nodes) ? llmScreenDump.nodes.length : 0
    });

    let agentOutput = null;
    let thinkAttempts = 1;
    let thinkRoute = "generative";
    let decisionConfidence = null;
    let decisionFallbackReason = null;

    if (canTryDecision) {
      try {
        const decRes = decisionRouter.decideNextStep({
          geminiClient: geminiClient,
          decisionModel: decisionModelName,
          confidenceThreshold: config.decisionConfidenceThreshold,
          goal: goal,
          screenDump: llmScreenDump,
          history: history,
          vars: vars,
          stepNumber: step,
          maxSteps: maxSteps,
          imageBase64: imageBase64,
          imageMimeType: imageMimeType,
          token: token,
          onStatus: function (apiEvt) {
            emitProgress({
              source: "agent",
              phase: "think_status",
              step: step,
              maxSteps: maxSteps,
              apiEvent: apiEvt
            });
          }
        });
        if (decRes && decRes.reason !== "loading_indicator_active" && decRes.reason !== "insufficient_candidates") {
          apiCalls += 1;
        }
        if (decRes && !decRes.useFallback && decRes.agentOutput) {
          agentOutput = decRes.agentOutput;
          thinkAttempts = decRes.attempts || 1;
          thinkRoute = "decision";
          decisionConfidence = typeof decRes.confidence === "number" ? decRes.confidence : null;
        } else {
          decisionFallbackReason = (decRes && decRes.reason) || "fallback_requested";
          decisionConfidence = decRes && typeof decRes.confidence === "number" ? decRes.confidence : null;
          emitProgress({
            source: "agent",
            phase: "decision_fallback",
            step: step,
            maxSteps: maxSteps,
            reason: decisionFallbackReason,
            confidence: decisionConfidence,
            rawChoice: decRes && decRes.rawChoice ? decRes.rawChoice : ""
          });
        }
      } catch (decErr) {
        if (decErr && decErr.isCancelledError) {
          throw decErr;
        }
        decisionFallbackReason = `decision_error:${(decErr && decErr.code) || "unknown"}`;
        if (logger && typeof logger.warn === "function") {
          logger.warn("Decision router failed; falling back to generative Gemini", {
            step: step,
            error: (decErr && decErr.message) || String(decErr)
          });
        }
        emitProgress({
          source: "agent",
          phase: "decision_fallback",
          step: step,
          maxSteps: maxSteps,
          reason: decisionFallbackReason
        });
      }
    }

    if (!agentOutput) {
      if (apiCalls >= maxApiCalls) {
        return {
          ok: false,
          status: "budget_exceeded",
          reason: "max_api_calls_reached",
          vars: vars,
          trace: trace,
          history: history,
          steps: stepsExecuted,
          apiCalls: apiCalls
        };
      }

      const promptObj = prompts.buildAgentStepPrompt({
        goal: goal,
        screenDump: llmScreenDump,
        history: history,
        vars: vars,
        demonstration: activeDemo,
        stuckFeedback: stuckFeedback,
        stepNumber: step,
        maxSteps: maxSteps
      });
      stuckFeedback = null;

      const apiRes = geminiClient.generateJson({
        systemInstruction: promptObj.systemInstruction,
        userPrompt: promptObj.userPrompt,
        imageBase64: imageBase64,
        imageMimeType: imageMimeType,
        responseSchema: responseSchema,
        model: config.model,
        thinkingLevel: config.thinkingLevel,
        thinkingBudget: config.thinkingBudget,
        token: token,
        onStatus: function (apiEvt) {
          emitProgress({
            source: "agent",
            phase: "think_status",
            step: step,
            maxSteps: maxSteps,
            apiEvent: apiEvt
          });
        }
      });
      apiCalls += 1;
      agentOutput = apiRes.data;
      thinkAttempts = apiRes.attempts || 1;
      thinkRoute = decisionFallbackReason ? "fallback_llm" : "generative";
    } else {
      stuckFeedback = null;
    }

    if (token && typeof token.throwIfCancelled === "function") {
      token.throwIfCancelled();
    }

    const thinkDurationMs = Math.max(
      0,
      (adapter && typeof adapter.now === "function" ? adapter.now() : Date.now()) - thinkStart
    );

    const validation = schemas.validateAgentResponse(agentOutput);
    emitProgress({
      source: "agent",
      phase: "think_done",
      step: step,
      maxSteps: maxSteps,
      durationMs: thinkDurationMs,
      attempts: thinkAttempts,
      route: thinkRoute,
      confidence: decisionConfidence,
      fallbackReason: decisionFallbackReason,
      valid: validation.valid,
      errors: validation.valid ? [] : validation.errors,
      thought: agentOutput && agentOutput.thought ? String(agentOutput.thought) : "",
      action: agentOutput && agentOutput.action ? agentOutput.action : null
    });

    if (!validation.valid) {
      history.push({
        step: step,
        action: agentOutput && agentOutput.action,
        ok: false,
        error: validation.errors.join("; "),
        screenHash: llmScreenDump.screenHash
      });
      stuckFeedback = `Invalid action JSON: ${validation.errors.join("; ")}. Return a valid Action DSL object.`;
      continue;
    }

    if (agentOutput.needVision) {
      requestVisionNext = true;
    }

    // 5. Stuck Loop Detection
    const stuckCheck = stuckDetector.record(llmScreenDump.screenHash, agentOutput.action);
    if (stuckCheck.isStuck) {
      emitProgress({
        source: "agent",
        phase: "stuck",
        step: step,
        maxSteps: maxSteps,
        shouldAbort: Boolean(stuckCheck.shouldAbort),
        action: agentOutput.action
      });
      if (stuckCheck.shouldAbort) {
        return {
          ok: false,
          status: "stuck_aborted",
          reason: "stuck_loop_detected",
          vars: vars,
          trace: trace,
          history: history,
          steps: stepsExecuted,
          apiCalls: apiCalls
        };
      }
      requestVisionNext = true;
      stuckFeedback = activeDemo
        ? `${stuckCheck.feedback} If the Reference Demonstration selector failed or the app UI changed, ignore the demonstration selector and rely on the CURRENT screen UI tree.`
        : stuckCheck.feedback;
      history.push({
        step: step,
        action: agentOutput.action,
        ok: false,
        error: "stuck_detected",
        screenHash: llmScreenDump.screenHash
      });
      continue;
    }

    // 6. Act: check if user paused during Think before executing a potentially stale action
    const waitedBeforeAct = guardrails.waitIfTokenPaused(token, adapter);
    if (waitedBeforeAct || guardrails.getTokenPauseEpoch(token) !== pauseEpochAtObserve) {
      continue;
    }

    emitProgress({
      source: "agent",
      phase: "act",
      step: step,
      maxSteps: maxSteps,
      thought: agentOutput.thought || "",
      action: agentOutput.action
    });

    const execDump = piiMaskingEnabled
      ? uiDumper.dumpCurrentScreen(adapter, { maskPii: false })
      : llmScreenDump;

    if (token && typeof token.throwIfCancelled === "function") {
      token.throwIfCancelled();
    }

    const execRes = executeDslAction(agentOutput.action, {
      adapter: adapter,
      vars: vars,
      config: config,
      confirmDialog: confirmDialog,
      token: token,
      currentDump: execDump,
      settleOptions: settleOptions,
      logger: logger
    });

    if (
      !execRes.ok &&
      !execRes.stopExecution &&
      (execRes.reason === "node_not_found" ||
        execRes.reason === "click_failed" ||
        execRes.reason === "input_failed" ||
        execRes.reason === "tap_failed")
    ) {
      requestVisionNext = true;
    }

    const durationMs =
      (adapter && typeof adapter.now === "function" ? adapter.now() : Date.now()) - stepStart;

    emitProgress({
      source: "agent",
      phase: "step_done",
      step: step,
      maxSteps: maxSteps,
      action: agentOutput.action,
      ok: Boolean(execRes.ok),
      reason: execRes.reason,
      durationMs: durationMs
    });

    history.push({
      step: step,
      thought: agentOutput.thought,
      action: agentOutput.action,
      ok: Boolean(execRes.ok),
      reason: execRes.reason,
      screenHash: llmScreenDump.screenHash
    });

    trace.push({
      step: step,
      packageName: execDump.packageName || llmScreenDump.packageName || "",
      screenHash: llmScreenDump.screenHash,
      action: agentOutput.action,
      ok: Boolean(execRes.ok),
      reason: execRes.reason,
      durationMs: durationMs,
      resolvedNodeSnapshot: execRes.resolvedNodeSnapshot || null
    });

    if (logger && typeof logger.traceStep === "function") {
      logger.traceStep({
        step: step,
        screenHash: llmScreenDump.screenHash,
        action: agentOutput.action.type,
        durationMs: durationMs,
        status: execRes.ok ? "ok" : execRes.reason || "failed"
      });
    }

    if (execRes.finished) {
      return {
        ok: true,
        status: "finished",
        resultMessage: execRes.resultMessage,
        vars: vars,
        trace: trace,
        history: history,
        steps: stepsExecuted,
        apiCalls: apiCalls
      };
    }

    if (execRes.stopExecution) {
      return {
        ok: false,
        status: execRes.stoppedBeforePay
          ? "stopped_before_pay"
          : execRes.blocked
            ? "blocked"
            : "stopped",
        reason: execRes.reason,
        vars: vars,
        trace: trace,
        history: history,
        steps: stepsExecuted,
        apiCalls: apiCalls
      };
    }
  }

  return {
    ok: false,
    status: "max_steps_reached",
    reason: "max_steps_reached",
    vars: vars,
    trace: trace,
    history: history,
    steps: stepsExecuted,
    apiCalls: apiCalls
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

  const failureReasonStr = String(opts.failureReason || "");
  const shouldForceVisionForHeal =
    failureReasonStr === "node_not_found" ||
    failureReasonStr === "screen_mismatch" ||
    failureReasonStr === "transition_mismatch" ||
    failureReasonStr === "click_failed" ||
    failureReasonStr === "input_failed" ||
    failureReasonStr === "tap_failed" ||
    failureReasonStr === "step_failed";

  let imageBase64 = null;
  let imageMimeType = null;
  if (
    visionCapture &&
    typeof visionCapture.captureScreenBase64 === "function" &&
    (shouldForceVisionForHeal || visionCaptureModule.shouldUseVisionFallback(screenDump))
  ) {
    const cap = visionCapture.captureScreenBase64({ token: token });
    if (cap && cap.ok && cap.base64) {
      imageBase64 = cap.base64;
      imageMimeType = cap.mimeType || "image/jpeg";
    }
  }

  const promptObj = prompts.buildHealStepPrompt({
    goal: opts.goal || "",
    failedStep: opts.failedStep,
    failureReason: opts.failureReason,
    screenDump: screenDump,
    vars: vars,
    demonstration: opts.demonstration || null,
    aiGuidance: opts.aiGuidance || "",
    remainingSteps: opts.remainingSteps || null,
    healAttempt: opts.healAttempt,
    maxHealAttempts: opts.maxHealAttempts
  });

  const apiRes = geminiClient.generateJson({
    systemInstruction: promptObj.systemInstruction,
    userPrompt: promptObj.userPrompt,
    imageBase64: imageBase64,
    imageMimeType: imageMimeType,
    responseSchema: schemas.buildHealStepResponseSchema(),
    model: config.model,
    thinkingLevel: config.thinkingLevel,
    thinkingBudget: config.thinkingBudget,
    token: token
  });

  const agentOutput = apiRes.data;
  const validation = schemas.validateAgentResponse(agentOutput);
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

  const execRes = executeDslAction(agentOutput.action, {
    adapter: adapter,
    vars: vars,
    config: config,
    confirmDialog: opts.confirmDialog || null,
    token: token,
    currentDump: execDump,
    settleOptions: opts.settleOptions || null
  });

  return {
    ok: Boolean(execRes.ok),
    thought: agentOutput.thought,
    action: agentOutput.action,
    replacesFailedStep: Boolean(agentOutput.replacesFailedStep),
    continueHealing: Boolean(agentOutput.continueHealing),
    execResult: execRes
  };
}

module.exports = {
  resolveTemplateString: resolveTemplateString,
  resolveTemplateDeep: resolveTemplateDeep,
  createStuckDetector: createStuckDetector,
  executeDslAction: executeDslAction,
  runAgentTask: runAgentTask,
  healStep: healStep
};
