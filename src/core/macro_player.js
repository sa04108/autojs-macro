"use strict";

/**
 * Fast Local Macro Player with Self-Healing Fallback
 * - Validates schemaVersion & macro definition before execution
 * - Replays steps locally with ZERO Gemini API calls on the happy path
 * - Strictly honors Stop-before-pay & blockedPackages (NEVER retried or bypassed via ai_heal)
 * - Supports step-level onFailure policies: "retry" | "ai_heal" | "abort"
 */

const uiDumper = require("../perception/ui_dumper");
const waiter = require("../primitives/waiter");
const guardrails = require("../safety/guardrails");
const schemas = require("../ai/schemas");
const agentRunner = require("./agent_runner");
const demoRecorder = require("../recorder/demo_recorder");

function checkToken(token) {
  if (token && typeof token.throwIfCancelled === "function") {
    token.throwIfCancelled();
  }
}

function sleepWithCancelCheck(adapter, ms, token) {
  guardrails.waitIfTokenPaused(token, adapter);
  if (!adapter || typeof adapter.sleep !== "function" || ms <= 0) {
    return;
  }
  try {
    adapter.sleep(ms);
  } catch (err) {
    if (token && typeof token.isCancelled === "function" && token.isCancelled()) {
      token.throwIfCancelled();
    }
    throw err;
  }
  guardrails.waitIfTokenPaused(token, adapter);
}

function bindMacroParams(macro, paramValues, options) {
  const opts = options || {};
  const token = opts.token || opts.cancellationToken || null;
  const confirmDialog = opts.confirmDialog || null;
  const declared = Array.isArray(macro && macro.params) ? macro.params : [];
  const provided = paramValues && typeof paramValues === "object" ? paramValues : {};

  checkToken(token);

  const vars = {};

  // 1. Apply declared defaults
  for (let i = 0; i < declared.length; i += 1) {
    const p = declared[i];
    if (p && p.name && p.default !== undefined) {
      vars[p.name] = p.default;
    }
  }

  // 2. Apply provided values
  const providedKeys = Object.keys(provided);
  for (let j = 0; j < providedKeys.length; j += 1) {
    const k = providedKeys[j];
    if (provided[k] !== undefined && provided[k] !== null && provided[k] !== "") {
      vars[k] = provided[k];
    }
  }

  // 3. Collect missing required parameters
  const missingFields = [];
  for (let m = 0; m < declared.length; m += 1) {
    const param = declared[m];
    if (!param || !param.name) {
      continue;
    }
    const isRequired = param.required !== undefined ? Boolean(param.required) : true;
    const val = vars[param.name];
    if (isRequired && (val === undefined || val === null || val === "")) {
      missingFields.push({
        name: param.name,
        label: param.label || param.name,
        type: param.type || "string"
      });
    }
  }

  if (missingFields.length > 0) {
    if (confirmDialog && typeof confirmDialog.requestUserInput === "function") {
      const inputRes = confirmDialog.requestUserInput({
        promptMessage: `"${macro.name || macro.id}" 실행에 필요한 값을 입력해 주세요.`,
        fields: missingFields,
        token: token
      });
      if (!inputRes || !inputRes.submitted) {
        return {
          ok: false,
          cancelled: true,
          reason: (inputRes && inputRes.reason) || "user_cancelled_input",
          missingParams: missingFields.map(function (f) {
            return f.name;
          }),
          vars: vars
        };
      }
      const entered = inputRes.values || {};
      const eKeys = Object.keys(entered);
      for (let e = 0; e < eKeys.length; e += 1) {
        vars[eKeys[e]] = entered[eKeys[e]];
      }
    } else {
      return {
        ok: false,
        cancelled: false,
        reason: "missing_required_params",
        missingParams: missingFields.map(function (f) {
          return f.name;
        }),
        vars: vars
      };
    }
  }

  return {
    ok: true,
    vars: vars
  };
}

function extractDumpAnchorTexts(dump) {
  if (!dump || !Array.isArray(dump.nodes)) {
    return [];
  }
  const seen = {};
  const texts = [];
  for (let i = 0; i < dump.nodes.length; i += 1) {
    const n = dump.nodes[i];
    if (!n) {
      continue;
    }
    const candidates = [n.text, n.desc];
    for (let c = 0; c < candidates.length; c += 1) {
      const val = candidates[c] ? String(candidates[c]).trim() : "";
      if (val && !seen[val]) {
        seen[val] = true;
        texts.push(val);
      }
    }
  }
  return texts;
}

function matchScreenAnchors(dump, expectedAnchors) {
  if (!Array.isArray(expectedAnchors) || expectedAnchors.length === 0) {
    return { checked: false, matched: true, matchedCount: 0 };
  }
  const dumpTexts = extractDumpAnchorTexts(dump);
  if (dumpTexts.length === 0) {
    return { checked: true, matched: false, matchedCount: 0 };
  }
  let matchedCount = 0;
  for (let i = 0; i < expectedAnchors.length; i += 1) {
    const raw = typeof expectedAnchors[i] === "string" ? expectedAnchors[i].trim() : "";
    if (!raw) {
      continue;
    }
    const clean = raw.slice(-3) === "..." ? raw.slice(0, -3).trim() : raw;
    if (!clean) {
      continue;
    }
    for (let j = 0; j < dumpTexts.length; j += 1) {
      if (dumpTexts[j].indexOf(clean) !== -1 || clean.indexOf(dumpTexts[j]) !== -1) {
        matchedCount += 1;
        break;
      }
    }
  }
  return {
    checked: true,
    matched: matchedCount > 0,
    matchedCount: matchedCount
  };
}

function anchorsDiffer(beforeAnchors, afterAnchors) {
  if (!Array.isArray(afterAnchors) || afterAnchors.length === 0) {
    return false;
  }
  if (!Array.isArray(beforeAnchors) || beforeAnchors.length === 0) {
    return true;
  }
  for (let i = 0; i < afterAnchors.length; i += 1) {
    if (beforeAnchors.indexOf(afterAnchors[i]) === -1) {
      return true;
    }
  }
  return false;
}

function hasStrongSelector(selector) {
  if (!selector || typeof selector !== "object") {
    return false;
  }
  return Boolean(
    (typeof selector.id === "string" && selector.id.trim()) ||
      (typeof selector.text === "string" && selector.text.trim()) ||
      (typeof selector.textContains === "string" && selector.textContains.trim()) ||
      (typeof selector.desc === "string" && selector.desc.trim()) ||
      (typeof selector.descContains === "string" && selector.descContains.trim())
  );
}

function isTransientUiFailureReason(reason) {
  return (
    reason === "node_not_found" ||
    reason === "screen_mismatch" ||
    reason === "transition_mismatch" ||
    reason === "click_failed"
  );
}

function runSingleStepWithChecks(step, ctx) {
  const dump = ctx.currentDump;
  const allowBoundsFallback = ctx.allowBoundsFallback;

  // Only flag pre-step screen_mismatch if strong selector is NOT present on screen
  // (or if selector has no strong identifier like className+bounds icon buttons).
  if (
    (step.type === "tap" || step.type === "input" || step.type === "swipe") &&
    Array.isArray(step.expectedScreenAnchors) &&
    step.expectedScreenAnchors.length > 0
  ) {
    const strongFound =
      hasStrongSelector(step.selector) && waiter.findMatchingNodes(dump, step.selector).length > 0;
    if (!strongFound) {
      const anchorCheck = matchScreenAnchors(dump, step.expectedScreenAnchors);
      if (anchorCheck.checked && !anchorCheck.matched) {
        return {
          ok: false,
          reason: "screen_mismatch"
        };
      }
    }
  }

  let execRes = agentRunner.executeDslAction(step, {
    adapter: ctx.adapter,
    vars: ctx.vars,
    config: ctx.config,
    confirmDialog: ctx.confirmDialog,
    token: ctx.token,
    currentDump: dump,
    allowBoundsFallback: allowBoundsFallback,
    settleOptions: ctx.settleOptions,
    logger: ctx.logger
  });

  if (execRes.stopExecution) {
    return execRes;
  }

  if (
    execRes.ok &&
    !execRes.finished &&
    (step.type === "tap" || step.type === "swipe") &&
    Array.isArray(step.expectedNextScreenAnchors) &&
    step.expectedNextScreenAnchors.length > 0 &&
    anchorsDiffer(step.expectedScreenAnchors, step.expectedNextScreenAnchors)
  ) {
    let afterDump = uiDumper.dumpCurrentScreen(ctx.adapter, { maskPii: false });
    let nextMatch = matchScreenAnchors(afterDump, step.expectedNextScreenAnchors);
    for (
      let waitTry = 0;
      waitTry < 3 && afterDump.screenHash === dump.screenHash && !nextMatch.matched;
      waitTry += 1
    ) {
      sleepWithCancelCheck(ctx.adapter, 350, ctx.token);
      afterDump = uiDumper.dumpCurrentScreen(ctx.adapter, { maskPii: false });
      nextMatch = matchScreenAnchors(afterDump, step.expectedNextScreenAnchors);
    }
    if (afterDump.screenHash === dump.screenHash && !nextMatch.matched) {
      return {
        ok: false,
        reason: "transition_mismatch"
      };
    }
  }

  return execRes;
}

function isRawBoundsOnlySelector(selector) {
  if (!selector || typeof selector !== "object") {
    return false;
  }
  return Boolean(
    Array.isArray(selector.bounds) &&
      selector.bounds.length >= 4 &&
      !hasStrongSelector(selector) &&
      !(typeof selector.className === "string" && selector.className.trim())
  );
}

function shouldAttemptRawUiUpgrade(step) {
  if (!step || typeof step !== "object" || step.type !== "tap") {
    return false;
  }
  return step.needsUiUpgrade === true || isRawBoundsOnlySelector(step.selector);
}

function getRawStepPoint(step) {
  if (!step || typeof step !== "object") {
    return null;
  }
  if (Array.isArray(step.recordedPoint) && step.recordedPoint.length >= 2) {
    const rx = Number(step.recordedPoint[0]);
    const ry = Number(step.recordedPoint[1]);
    if (!isNaN(rx) && !isNaN(ry) && isFinite(rx) && isFinite(ry)) {
      return [Math.round(rx), Math.round(ry)];
    }
  }
  if (step.selector && Array.isArray(step.selector.bounds) && step.selector.bounds.length >= 4) {
    const b = step.selector.bounds;
    const l = Number(b[0]);
    const t = Number(b[1]);
    const r = Number(b[2]);
    const bt = Number(b[3]);
    if (!isNaN(l) && !isNaN(t) && !isNaN(r) && !isNaN(bt) && r > l && bt > t) {
      return [Math.round((l + r) / 2), Math.round((t + bt) / 2)];
    }
  }
  return null;
}

function boundsEqual(a, b) {
  if (!Array.isArray(a) || a.length < 4 || !Array.isArray(b) || b.length < 4) {
    return false;
  }
  return (
    Math.round(Number(a[0])) === Math.round(Number(b[0])) &&
    Math.round(Number(a[1])) === Math.round(Number(b[1])) &&
    Math.round(Number(a[2])) === Math.round(Number(b[2])) &&
    Math.round(Number(a[3])) === Math.round(Number(b[3]))
  );
}

function tryLocalUpgradeRawTapStep(step, currentDump, adapter) {
  if (!step || !currentDump || !Array.isArray(currentDump.nodes) || currentDump.nodes.length === 0) {
    return null;
  }
  const pt = getRawStepPoint(step);
  if (!pt) {
    return null;
  }
  const screenMetrics =
    adapter && typeof adapter.getScreenMetrics === "function"
      ? adapter.getScreenMetrics()
      : { width: 1080, height: 2400 };
  const matched = demoRecorder.findNodeSnapshotAtPoint(currentDump, pt[0], pt[1], {
    screenMetrics: screenMetrics
  });
  if (!matched || !matched.snapshot) {
    return null;
  }
  const candidateSelector = demoRecorder.buildSelectorFromSnapshot(matched.snapshot);
  if (!candidateSelector) {
    return null;
  }

  const isStrong = Boolean(matched.hasStrongIdentity);
  const existingSel = step.selector && typeof step.selector === "object" ? step.selector : {};
  const replacesRawBox =
    isRawBoundsOnlySelector(existingSel) &&
    Array.isArray(candidateSelector.bounds) &&
    !boundsEqual(candidateSelector.bounds, existingSel.bounds);
  const improvesWeakSelector =
    !hasStrongSelector(existingSel) &&
    Boolean(candidateSelector.className) &&
    Array.isArray(candidateSelector.bounds) &&
    (!existingSel.className || !boundsEqual(candidateSelector.bounds, existingSel.bounds));

  if (!isStrong && !replacesRawBox && !improvesWeakSelector) {
    return null;
  }

  const action = {
    type: "tap",
    selector: candidateSelector
  };
  if (step.longClick) {
    action.longClick = true;
  }
  return {
    action: action,
    source: isStrong ? "local_ui_match" : "local_boundary_match"
  };
}

function buildSafetyStopResponse(
  execRes,
  stepIndex,
  healedCount,
  vars,
  stepResults,
  autoUpgradePatches,
  healPatches
) {
  return {
    ok: false,
    status: execRes.stoppedBeforePay
      ? "stopped_before_pay"
      : execRes.blocked
        ? "blocked"
        : "stopped",
    reason: execRes.reason || "stopped",
    failedStepIndex: stepIndex,
    healedCount: healedCount,
    healPatches: Array.isArray(healPatches) ? healPatches : [],
    autoUpgradePatches: Array.isArray(autoUpgradePatches) ? autoUpgradePatches : [],
    vars: vars,
    stepResults: stepResults
  };
}

function playMacro(params) {
  const opts = params || {};
  const macro = opts.macro;
  const adapter = opts.adapter;
  const geminiClient = opts.geminiClient || null;
  const confirmDialog = opts.confirmDialog || null;
  const config = opts.config || {};
  const logger = opts.logger || null;
  const token = opts.token || opts.cancellationToken || null;
  const settleOptions = opts.settleOptions || null;
  const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
  const onAutoUpgradePatch =
    typeof opts.onAutoUpgradePatch === "function" ? opts.onAutoUpgradePatch : null;

  function emitProgress(evt) {
    if (!onProgress) {
      return;
    }
    try {
      onProgress(evt);
    } catch (err) {
      // Never allow progress listener error to interrupt macro replay
    }
  }

  checkToken(token);

  // 1. Strict schemaVersion & macro validation
  const validation = schemas.validateMacroDefinition(macro);
  if (!validation.valid) {
    return {
      ok: false,
      status: "invalid_macro",
      reason: "invalid_macro",
      errors: validation.errors
    };
  }

  const blockedPackages = Array.isArray(config.blockedPackages) ? config.blockedPackages : [];

  // 2. Check targetPackage against blocklist
  if (macro.targetPackage && guardrails.isBlockedPackage(macro.targetPackage, blockedPackages)) {
    return {
      ok: false,
      status: "blocked",
      reason: "blocked_package",
      packageName: macro.targetPackage
    };
  }

  // 3. Bind parameters (with optional user prompt for missing required params)
  const bound = bindMacroParams(macro, opts.paramValues, {
    confirmDialog: confirmDialog,
    token: token
  });
  if (!bound.ok) {
    return {
      ok: false,
      status: bound.cancelled ? "cancelled" : "missing_params",
      reason: bound.reason,
      missingParams: bound.missingParams,
      vars: bound.vars
    };
  }

  const vars = bound.vars;
  const stepResults = [];
  const healPatches = [];
  const autoUpgradePatches = [];
  let healedCount = 0;

  function recordAutoUpgradePatch(patch) {
    autoUpgradePatches.push(patch);
    if (onAutoUpgradePatch) {
      try {
        onAutoUpgradePatch(patch);
      } catch (cbErr) {
        // Isolate callback errors from macro playback
      }
    }
  }

  for (let i = 0; i < macro.steps.length; i += 1) {
    guardrails.waitIfTokenPaused(token, adapter);
    const step = macro.steps[i];
    const stepStart = adapter && typeof adapter.now === "function" ? adapter.now() : Date.now();

    // Check current screen package before running step
    let currentDump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });
    if (
      step.type !== "launch_app" &&
      step.type !== "ask_user" &&
      step.type !== "finish" &&
      guardrails.isBlockedPackage(currentDump.packageName, blockedPackages)
    ) {
      return {
        ok: false,
        status: "blocked",
        reason: "blocked_package",
        packageName: currentDump.packageName,
        failedStepIndex: i,
        healedCount: healedCount,
        healPatches: healPatches,
        autoUpgradePatches: autoUpgradePatches,
        vars: vars,
        stepResults: stepResults
      };
    }

    emitProgress({
      source: "macro",
      phase: "step",
      step: i + 1,
      totalSteps: macro.steps.length,
      macroName: macro.name || macro.id,
      action: step
    });

    // Allow coordinate bounds fallback on the expected screen (screen_mismatch is checked
    // before execution in runSingleStepWithChecks, so mismatched screens still go to Decision-1)
    const allowBoundsFallback = true;

    let execRes = null;
    let stepHealAttempts = 0;

    // Raw user touch step recorded without a strong UI selector:
    // Stage 1: Decision-1 identifies the corresponding UI boundary (if API available)
    // Stage 2: Local deterministic point-to-UI match on the live screen tree
    // Stage 3: Raw bounds tap fallback if neither finds a UI element
    if (shouldAttemptRawUiUpgrade(step)) {
      if (
        settleOptions &&
        (currentDump.nodes.length === 0 || currentDump.hasLoadingIndicator)
      ) {
        waiter.waitForScreenSettle(
          adapter,
          Object.assign({}, settleOptions, { token: token, dumpOptions: { maskPii: false } })
        );
        currentDump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });
      }

      if (geminiClient && typeof geminiClient.decide === "function") {
        stepHealAttempts = 1;
        emitProgress({
          source: "macro",
          phase: "ai_heal",
          step: i + 1,
          totalSteps: macro.steps.length,
          attempt: 1,
          maxAttempts: 1,
          macroName: macro.name || macro.id,
          action: step
        });
        let upgradeRes = null;
        try {
          upgradeRes = agentRunner.healStep({
            goal: macro.name || macro.id,
            failedStep: step,
            failureReason: "raw_gesture_upgrade",
            adapter: adapter,
            geminiClient: geminiClient,
            visionCapture: opts.visionCapture || null,
            confirmDialog: confirmDialog,
            config: config,
            vars: vars,
            remainingSteps: macro.steps.slice(i + 1, i + 4),
            healAttempt: 1,
            maxHealAttempts: 1,
            token: token,
            settleOptions: settleOptions
          });
        } catch (aiUpgradeErr) {
          if (
            (aiUpgradeErr && aiUpgradeErr.isCancelledError) ||
            (token && typeof token.isCancelled === "function" && token.isCancelled())
          ) {
            throw aiUpgradeErr;
          }
          upgradeRes = {
            ok: false,
            reason: (aiUpgradeErr && aiUpgradeErr.message) || "decision_upgrade_error"
          };
        }

        if (
          upgradeRes &&
          (upgradeRes.blocked || (upgradeRes.execResult && upgradeRes.execResult.stopExecution))
        ) {
          const stopObj = upgradeRes.execResult || upgradeRes;
          stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: stopObj.reason });
          return buildSafetyStopResponse(
            stopObj,
            i,
            healedCount,
            vars,
            stepResults,
            autoUpgradePatches,
            healPatches
          );
        }

        if (upgradeRes && upgradeRes.ok && upgradeRes.action && upgradeRes.action.type === "tap") {
          healedCount += 1;
          const upgradedStep = sanitizeHealedActionForMacro(upgradeRes.action, step);
          if (upgradedStep) {
            recordAutoUpgradePatch({
              stepIndex: i,
              mode: "replace",
              step: upgradedStep,
              routedChoice: upgradeRes.routedChoice || "",
              confidence: typeof upgradeRes.confidence === "number" ? upgradeRes.confidence : 0,
              autoUpgrade: true,
              upgradeSource: "decision_1"
            });
          }
          execRes = {
            ok: true,
            reason: "ai_upgraded_raw_touch",
            detail: upgradeRes.execResult
          };
        }
      }

      // Stage 2: Local deterministic point-to-UI upgrade when Decision-1 is absent or did not match
      if (!execRes) {
        const localUpgrade = tryLocalUpgradeRawTapStep(step, currentDump, adapter);
        if (localUpgrade && localUpgrade.action) {
          const localExec = agentRunner.executeDslAction(localUpgrade.action, {
            adapter: adapter,
            vars: vars,
            config: config,
            confirmDialog: confirmDialog,
            token: token,
            currentDump: currentDump,
            allowBoundsFallback: true,
            settleOptions: settleOptions,
            logger: logger
          });
          if (localExec.stopExecution) {
            stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: localExec.reason });
            return buildSafetyStopResponse(
              localExec,
              i,
              healedCount,
              vars,
              stepResults,
              autoUpgradePatches,
              healPatches
            );
          }
          if (localExec.ok) {
            healedCount += 1;
            const upgradedLocalStep = sanitizeHealedActionForMacro(localUpgrade.action, step);
            if (upgradedLocalStep) {
              recordAutoUpgradePatch({
                stepIndex: i,
                mode: "replace",
                step: upgradedLocalStep,
                routedChoice: localUpgrade.source || "local_ui_match",
                confidence: 1,
                autoUpgrade: true,
                upgradeSource: localUpgrade.source || "local_ui_match"
              });
            }
            execRes = {
              ok: true,
              reason: "local_upgraded_raw_touch",
              detail: localExec
            };
          }
        }
      }
    }

    if (!execRes) {
      execRes = runSingleStepWithChecks(step, {
        adapter: adapter,
        vars: vars,
        config: config,
        confirmDialog: confirmDialog,
        token: token,
        currentDump: currentDump,
        allowBoundsFallback: allowBoundsFallback,
        settleOptions: settleOptions,
        logger: logger
      });
    }

    // SAFETY FIRST: never retry or ai_heal past a safety stop (stop_before_pay / blocked / rejected)
    if (execRes.stopExecution) {
      stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: execRes.reason });
      return buildSafetyStopResponse(
        execRes,
        i,
        healedCount,
        vars,
        stepResults,
        autoUpgradePatches,
        healPatches
      );
    }

    // Handle normal execution failure according to step.onFailure policy
    if (!execRes.ok) {
      const policy = step.onFailure || "abort";

      if (policy === "retry") {
        const retryPolicy = step.retryPolicy || {};
        const maxRetries =
          typeof retryPolicy.maxRetries === "number" && retryPolicy.maxRetries >= 0
            ? Math.floor(retryPolicy.maxRetries)
            : 2;
        const delayMs =
          typeof retryPolicy.delayMs === "number" && retryPolicy.delayMs >= 0
            ? retryPolicy.delayMs
            : 500;

        for (let r = 0; r < maxRetries && !execRes.ok; r += 1) {
          emitProgress({
            source: "macro",
            phase: "retry",
            step: i + 1,
            totalSteps: macro.steps.length,
            attempt: r + 1,
            macroName: macro.name || macro.id,
            action: step
          });
          sleepWithCancelCheck(adapter, delayMs, token);
          currentDump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });
          execRes = agentRunner.executeDslAction(step, {
            adapter: adapter,
            vars: vars,
            config: config,
            confirmDialog: confirmDialog,
            token: token,
            currentDump: currentDump,
            allowBoundsFallback: allowBoundsFallback,
            settleOptions: settleOptions,
            logger: logger
          });
          if (execRes.stopExecution) {
            stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: execRes.reason });
            return buildSafetyStopResponse(
              execRes,
              i,
              healedCount,
              vars,
              stepResults,
              autoUpgradePatches,
              healPatches
            );
          }
        }
      } else if (policy === "ai_heal" && geminiClient) {
        const retryPolicy = step.retryPolicy || {};
        const preHealRetries =
          typeof retryPolicy.maxRetries === "number" && retryPolicy.maxRetries >= 0
            ? Math.min(2, Math.floor(retryPolicy.maxRetries))
            : 1;
        const preHealDelayMs =
          typeof retryPolicy.delayMs === "number" && retryPolicy.delayMs >= 0
            ? retryPolicy.delayMs
            : 400;

        for (
          let pr = 0;
          pr < preHealRetries && !execRes.ok && isTransientUiFailureReason(execRes.reason);
          pr += 1
        ) {
          emitProgress({
            source: "macro",
            phase: "retry",
            step: i + 1,
            totalSteps: macro.steps.length,
            attempt: pr + 1,
            macroName: macro.name || macro.id,
            action: step
          });
          sleepWithCancelCheck(adapter, preHealDelayMs, token);
          currentDump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });
          execRes = runSingleStepWithChecks(step, {
            adapter: adapter,
            vars: vars,
            config: config,
            confirmDialog: confirmDialog,
            token: token,
            currentDump: currentDump,
            allowBoundsFallback: allowBoundsFallback,
            settleOptions: settleOptions,
            logger: logger
          });
          if (execRes.stopExecution) {
            stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: execRes.reason });
            return buildSafetyStopResponse(
              execRes,
              i,
              healedCount,
              vars,
              stepResults,
              autoUpgradePatches,
              healPatches
            );
          }
        }

        const maxHealAttempts =
          typeof config.maxHealAttempts === "number" && config.maxHealAttempts >= 1
            ? Math.floor(config.maxHealAttempts)
            : 3;
        const remainingSteps = macro.steps.slice(i + 1, i + 4);
        const pendingStepPatches = [];

        for (let attempt = 1; attempt <= maxHealAttempts && !execRes.ok; attempt += 1) {
          guardrails.waitIfTokenPaused(token, adapter);
          stepHealAttempts = attempt;
          emitProgress({
            source: "macro",
            phase: "ai_heal",
            step: i + 1,
            totalSteps: macro.steps.length,
            attempt: attempt,
            maxAttempts: maxHealAttempts,
            macroName: macro.name || macro.id,
            action: step
          });
          const healRes = agentRunner.healStep({
            goal: macro.name || macro.id,
            failedStep: step,
            failureReason: execRes.reason || "step_failed",
            adapter: adapter,
            geminiClient: geminiClient,
            visionCapture: opts.visionCapture || null,
            confirmDialog: confirmDialog,
            config: config,
            vars: vars,
            remainingSteps: remainingSteps,
            healAttempt: attempt,
            maxHealAttempts: maxHealAttempts,
            token: token,
            settleOptions: settleOptions
          });

          if (healRes.blocked || (healRes.execResult && healRes.execResult.stopExecution)) {
            const stopObj = healRes.execResult || healRes;
            stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: stopObj.reason });
            return buildSafetyStopResponse(
              stopObj,
              i,
              healedCount,
              vars,
              stepResults,
              autoUpgradePatches,
              healPatches
            );
          }

          if (!healRes.ok) {
            const terminalHealReason =
              healRes.reason === "decision_aborted" ||
              healRes.reason === "decision_client_unavailable";
            if (terminalHealReason || attempt >= maxHealAttempts) {
              break;
            }
            sleepWithCancelCheck(adapter, 350, token);
            continue;
          }

          healedCount += 1;

          const sanitizedPatchStep = sanitizeHealedActionForMacro(healRes.action, step);
          if (sanitizedPatchStep) {
            pendingStepPatches.push({
              stepIndex: i,
              mode: healRes.replacesFailedStep ? "replace" : "insert_before",
              step: sanitizedPatchStep,
              routedChoice: healRes.routedChoice || "",
              confidence: typeof healRes.confidence === "number" ? healRes.confidence : 0
            });
          }

          if (healRes.replacesFailedStep) {
            execRes = {
              ok: true,
              reason: "ai_healed_replaced",
              detail: healRes.execResult
            };
            break;
          }

          if (healRes.continueHealing && attempt < maxHealAttempts) {
            continue;
          }

          currentDump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });
          execRes = agentRunner.executeDslAction(step, {
            adapter: adapter,
            vars: vars,
            config: config,
            confirmDialog: confirmDialog,
            token: token,
            currentDump: currentDump,
            allowBoundsFallback: allowBoundsFallback,
            settleOptions: settleOptions,
            logger: logger
          });
          if (execRes.stopExecution) {
            stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: execRes.reason });
            return buildSafetyStopResponse(
              execRes,
              i,
              healedCount,
              vars,
              stepResults,
              autoUpgradePatches,
              healPatches
            );
          }
        }

        if (execRes.ok && pendingStepPatches.length > 0) {
          for (let hp = 0; hp < pendingStepPatches.length; hp += 1) {
            healPatches.push(pendingStepPatches[hp]);
          }
        }
      }
    }

    const durationMs =
      (adapter && typeof adapter.now === "function" ? adapter.now() : Date.now()) - stepStart;

    stepResults.push({
      stepIndex: i,
      type: step.type,
      ok: Boolean(execRes.ok),
      reason: execRes.reason,
      healAttempts: stepHealAttempts,
      durationMs: durationMs
    });

    emitProgress({
      source: "macro",
      phase: "step_done",
      step: i + 1,
      totalSteps: macro.steps.length,
      macroName: macro.name || macro.id,
      action: step,
      ok: Boolean(execRes.ok),
      reason: execRes.reason,
      durationMs: durationMs
    });

    if (logger && typeof logger.traceStep === "function") {
      logger.traceStep({
        step: i + 1,
        screenHash: currentDump.screenHash,
        action: `replay:${step.type}`,
        durationMs: durationMs,
        status: execRes.ok ? "ok" : execRes.reason || "failed"
      });
    }

    if (execRes.finished) {
      return {
        ok: true,
        status: "finished",
        resultMessage: execRes.resultMessage,
        healedCount: healedCount,
        healPatches: healPatches,
        autoUpgradePatches: autoUpgradePatches,
        vars: vars,
        stepResults: stepResults
      };
    }

    if (!execRes.ok) {
      return {
        ok: false,
        status: "failed",
        reason: execRes.reason || "step_failed",
        failedStepIndex: i,
        healedCount: healedCount,
        healPatches: healPatches,
        autoUpgradePatches: autoUpgradePatches,
        vars: vars,
        stepResults: stepResults
      };
    }
  }

  return {
    ok: true,
    status: "finished",
    resultMessage: `"${macro.name || macro.id}" 매크로 실행 완료`,
    healedCount: healedCount,
    healPatches: healPatches,
    autoUpgradePatches: autoUpgradePatches,
    vars: vars,
    stepResults: stepResults
  };
}

function deepCloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function sanitizeHealedActionForMacro(action, templateStep) {
  if (!action || typeof action !== "object") {
    return null;
  }
  const type = String(action.type || "");
  if (type !== "tap" && type !== "input") {
    return null;
  }
  const rawSel = action.selector && typeof action.selector === "object" ? action.selector : null;
  if (!rawSel) {
    return null;
  }

  const sel = {};
  if (typeof rawSel.id === "string" && rawSel.id.trim()) {
    sel.id = rawSel.id.trim();
  }
  if (typeof rawSel.text === "string" && rawSel.text.trim()) {
    sel.text = rawSel.text.trim();
  }
  if (typeof rawSel.desc === "string" && rawSel.desc.trim()) {
    sel.desc = rawSel.desc.trim();
  }
  if (typeof rawSel.className === "string" && rawSel.className.trim()) {
    sel.className = rawSel.className.trim();
  }
  if (!sel.id && !sel.text && !sel.desc) {
    if (rawSel.clickable === true) {
      sel.clickable = true;
    }
    if (rawSel.editable === true) {
      sel.editable = true;
    }
  }
  if (Array.isArray(rawSel.bounds) && rawSel.bounds.length >= 4) {
    const l = Number(rawSel.bounds[0]);
    const t = Number(rawSel.bounds[1]);
    const r = Number(rawSel.bounds[2]);
    const b = Number(rawSel.bounds[3]);
    if (!isNaN(l) && !isNaN(t) && !isNaN(r) && !isNaN(b) && r > l && b > t) {
      sel.bounds = [Math.round(l), Math.round(t), Math.round(r), Math.round(b)];
    }
  }
  // Require at least one stable identity (never volatile nodeIndex)
  if (!sel.id && !sel.text && !sel.desc && !sel.bounds) {
    return null;
  }

  const tpl = templateStep && typeof templateStep === "object" ? templateStep : {};
  const out = {
    type: type,
    selector: sel,
    timeoutMs: typeof tpl.timeoutMs === "number" && tpl.timeoutMs > 0 ? tpl.timeoutMs : 8000,
    retryPolicy:
      tpl.retryPolicy && typeof tpl.retryPolicy === "object"
        ? deepCloneJson(tpl.retryPolicy)
        : { maxRetries: 2, delayMs: 500 },
    onFailure: "ai_heal"
  };

  if (Array.isArray(tpl.expectedScreenAnchors) && tpl.expectedScreenAnchors.length > 0) {
    out.expectedScreenAnchors = tpl.expectedScreenAnchors.slice(0, 5);
  }
  if (Array.isArray(tpl.expectedNextScreenAnchors) && tpl.expectedNextScreenAnchors.length > 0) {
    out.expectedNextScreenAnchors = tpl.expectedNextScreenAnchors.slice(0, 5);
  }

  if (type === "tap" && (action.longClick || tpl.longClick)) {
    out.longClick = true;
  }
  if (type === "input") {
    out.value =
      action.value !== undefined && action.value !== null
        ? String(action.value)
        : tpl.value !== undefined && tpl.value !== null
          ? String(tpl.value)
          : "";
    if (action.inputMethod === "keyboard" || action.inputMethod === "inject") {
      out.inputMethod = action.inputMethod;
    } else if (tpl.inputMethod === "keyboard" || tpl.inputMethod === "inject") {
      out.inputMethod = tpl.inputMethod;
    }
  }
  return out;
}

function applyHealPatchesToMacro(macro, healPatches, nowMs) {
  if (!macro || typeof macro !== "object" || !Array.isArray(macro.steps)) {
    return { ok: false, macro: macro, appliedCount: 0, reason: "invalid_macro" };
  }
  if (!Array.isArray(healPatches) || healPatches.length === 0) {
    return { ok: false, macro: macro, appliedCount: 0, reason: "empty_patches" };
  }

  const updated = deepCloneJson(macro);
  const newSteps = [];
  let appliedCount = 0;

  for (let i = 0; i < updated.steps.length; i += 1) {
    const origStep = updated.steps[i];
    let replacementStep = null;

    for (let p = 0; p < healPatches.length; p += 1) {
      const patch = healPatches[p];
      if (!patch || patch.stepIndex !== i || !patch.step || typeof patch.step !== "object") {
        continue;
      }
      if (patch.mode === "insert_before") {
        newSteps.push(deepCloneJson(patch.step));
        appliedCount += 1;
      } else if (patch.mode === "replace") {
        replacementStep = deepCloneJson(patch.step);
        appliedCount += 1;
      }
    }

    newSteps.push(replacementStep || origStep);
  }

  if (appliedCount === 0) {
    return { ok: false, macro: macro, appliedCount: 0, reason: "no_matching_patches" };
  }

  updated.steps = newSteps;
  const ts = typeof nowMs === "number" && isFinite(nowMs) ? nowMs : Date.now();
  updated.updatedAt = new Date(ts).toISOString();

  const validation = schemas.validateMacroDefinition(updated);
  if (!validation.valid) {
    return {
      ok: false,
      macro: macro,
      appliedCount: 0,
      reason: "invalid_patched_macro",
      errors: validation.errors
    };
  }

  return {
    ok: true,
    macro: updated,
    appliedCount: appliedCount
  };
}

function describePatchStepShort(step) {
  if (!step || typeof step !== "object") {
    return "동작";
  }
  const sel = step.selector && typeof step.selector === "object" ? step.selector : {};
  let label = "";
  if (sel.text) {
    label = `"${String(sel.text).slice(0, 24)}"`;
  } else if (sel.desc) {
    label = `"${String(sel.desc).slice(0, 24)}"`;
  }
  let idPart = "";
  if (sel.id) {
    const rawId = String(sel.id);
    const slashIdx = rawId.lastIndexOf("/");
    const shortId = slashIdx !== -1 ? rawId.slice(slashIdx + 1) : rawId;
    idPart = `id=${shortId}`;
  }
  const target = [label, idPart].filter(Boolean).join(" ") || "요소";
  if (step.type === "input") {
    return `입력 ${target}`;
  }
  return `탭 ${target}`;
}

function formatHealPatchSummary(healPatches) {
  const list = Array.isArray(healPatches) ? healPatches : [];
  const lines = [`Decision-1이 ${list.length}개 동작을 복구했습니다.`, ""];
  for (let i = 0; i < list.length; i += 1) {
    const p = list[i];
    if (!p || !p.step) {
      continue;
    }
    const stepNo = (typeof p.stepIndex === "number" ? p.stepIndex : 0) + 1;
    const actionLabel = p.mode === "replace" ? `${stepNo}단계 교체` : `${stepNo}단계 앞 추가`;
    lines.push(`• ${actionLabel}: ${describePatchStepShort(p.step)}`);
  }
  lines.push("");
  lines.push("이 변경 사항을 매크로에 반영할까요?");
  lines.push("(일회성 팝업 닫기였다면 '이번만 사용'을 선택하세요.)");
  return lines.join("\n");
}

module.exports = {
  extractDumpAnchorTexts: extractDumpAnchorTexts,
  matchScreenAnchors: matchScreenAnchors,
  anchorsDiffer: anchorsDiffer,
  bindMacroParams: bindMacroParams,
  sanitizeHealedActionForMacro: sanitizeHealedActionForMacro,
  applyHealPatchesToMacro: applyHealPatchesToMacro,
  formatHealPatchSummary: formatHealPatchSummary,
  playMacro: playMacro
};
