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

function buildSafetyStopResponse(execRes, stepIndex, healedCount, vars, stepResults) {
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
  let healedCount = 0;

  let linkedDemo = opts.demonstration || null;
  if (!linkedDemo && macro.sourceDemoId && opts.demoRepo && typeof opts.demoRepo.get === "function") {
    try {
      linkedDemo = opts.demoRepo.get(String(macro.sourceDemoId));
    } catch (demoErr) {
      linkedDemo = null;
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
      step.type !== "ai_step" &&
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
        vars: vars,
        stepResults: stepResults
      };
    }

    if (step.type === "ai_step") {
      emitProgress({
        source: "macro",
        phase: "ai_step",
        step: i + 1,
        totalSteps: macro.steps.length,
        macroName: macro.name || macro.id,
        action: step
      });

      let aiStepExecRes;
      if (!geminiClient) {
        aiStepExecRes = {
          ok: false,
          reason: "ai_step_requires_api_key"
        };
      } else {
        const resolvedInstruction = agentRunner.resolveTemplateString(step.instruction || "", vars);
        const resolvedStopCondition = step.stopCondition
          ? agentRunner.resolveTemplateString(step.stopCondition, vars)
          : "";
        const nextPreview = macro.steps
          .slice(i + 1, i + 3)
          .map(function (st) {
            return st && st.type ? st.type : "";
          })
          .filter(Boolean)
          .join(" -> ");
        const subGoalParts = [resolvedInstruction];
        if (resolvedStopCondition) {
          subGoalParts.push(`완료 조건: ${resolvedStopCondition}`);
        }
        if (nextPreview) {
          subGoalParts.push(`이 구간만 완료되면 다음 고정 매크로(${nextPreview})가 이어지도록 즉시 finish 하세요.`);
        }
        const subMaxSteps =
          typeof step.maxSteps === "number" && step.maxSteps >= 1 ? Math.floor(step.maxSteps) : 8;
        const subConfig = Object.assign({}, config, {
          maxSteps: subMaxSteps,
          maxApiCalls: Math.min(config.maxApiCalls || 25, subMaxSteps + 2)
        });

        const subRes = agentRunner.runAgentTask({
          goal: subGoalParts.join("\n"),
          adapter: adapter,
          geminiClient: geminiClient,
          visionCapture: opts.visionCapture || null,
          confirmDialog: confirmDialog,
          demonstration: linkedDemo,
          initialVars: vars,
          config: subConfig,
          logger: logger,
          token: token,
          settleOptions: settleOptions,
          onProgress: onProgress
        });

        if (subRes && subRes.vars && typeof subRes.vars === "object") {
          const vKeys = Object.keys(subRes.vars);
          for (let vk = 0; vk < vKeys.length; vk += 1) {
            vars[vKeys[vk]] = subRes.vars[vKeys[vk]];
          }
        }
        if (step.saveAs && subRes && subRes.ok) {
          vars[step.saveAs] = subRes.resultMessage || subRes.vars;
        }

        if (
          subRes &&
          (subRes.status === "stopped_before_pay" ||
            subRes.status === "blocked" ||
            subRes.status === "stopped")
        ) {
          stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: subRes.reason });
          return buildSafetyStopResponse(
            {
              stoppedBeforePay: subRes.status === "stopped_before_pay",
              blocked: subRes.status === "blocked",
              reason: subRes.reason
            },
            i,
            healedCount,
            vars,
            stepResults
          );
        }

        aiStepExecRes = subRes && subRes.ok
          ? { ok: true, reason: "ai_step_done", detail: subRes }
          : { ok: false, reason: (subRes && subRes.reason) || "ai_step_failed" };
      }

      const aiDurationMs =
        (adapter && typeof adapter.now === "function" ? adapter.now() : Date.now()) - stepStart;

      stepResults.push({
        stepIndex: i,
        type: step.type,
        ok: Boolean(aiStepExecRes.ok),
        reason: aiStepExecRes.reason,
        durationMs: aiDurationMs
      });

      emitProgress({
        source: "macro",
        phase: "step_done",
        step: i + 1,
        totalSteps: macro.steps.length,
        macroName: macro.name || macro.id,
        action: step,
        ok: Boolean(aiStepExecRes.ok),
        reason: aiStepExecRes.reason,
        durationMs: aiDurationMs
      });

      if (logger && typeof logger.traceStep === "function") {
        logger.traceStep({
          step: i + 1,
          screenHash: currentDump.screenHash,
          action: "replay:ai_step",
          durationMs: aiDurationMs,
          status: aiStepExecRes.ok ? "ok" : aiStepExecRes.reason || "failed"
        });
      }

      if (!aiStepExecRes.ok) {
        return {
          ok: false,
          status: "failed",
          reason: aiStepExecRes.reason || "ai_step_failed",
          failedStepIndex: i,
          healedCount: healedCount,
          vars: vars,
          stepResults: stepResults
        };
      }
      continue;
    }

    emitProgress({
      source: "macro",
      phase: "step",
      step: i + 1,
      totalSteps: macro.steps.length,
      macroName: macro.name || macro.id,
      action: step
    });

    const allowBoundsFallback = !(
      step.type === "tap" &&
      step.onFailure === "ai_heal" &&
      geminiClient &&
      hasStrongSelector(step.selector)
    );

    let execRes = runSingleStepWithChecks(step, {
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

    // SAFETY FIRST: never retry or ai_heal past a safety stop (stop_before_pay / blocked / rejected)
    if (execRes.stopExecution) {
      stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: execRes.reason });
      return buildSafetyStopResponse(execRes, i, healedCount, vars, stepResults);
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
            return buildSafetyStopResponse(execRes, i, healedCount, vars, stepResults);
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
            return buildSafetyStopResponse(execRes, i, healedCount, vars, stepResults);
          }
        }

        const maxHealAttempts =
          typeof config.maxHealAttempts === "number" && config.maxHealAttempts >= 1
            ? Math.floor(config.maxHealAttempts)
            : 3;
        const remainingSteps = macro.steps.slice(i + 1, i + 4);

        for (let attempt = 1; attempt <= maxHealAttempts && !execRes.ok; attempt += 1) {
          guardrails.waitIfTokenPaused(token, adapter);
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
            demonstration: linkedDemo,
            aiGuidance: macro.aiGuidance || "",
            remainingSteps: remainingSteps,
            healAttempt: attempt,
            maxHealAttempts: maxHealAttempts,
            token: token,
            settleOptions: settleOptions
          });

          if (healRes.blocked || (healRes.execResult && healRes.execResult.stopExecution)) {
            const stopObj = healRes.execResult || healRes;
            stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: stopObj.reason });
            return buildSafetyStopResponse(stopObj, i, healedCount, vars, stepResults);
          }

          if (!healRes.ok) {
            break;
          }

          healedCount += 1;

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
            return buildSafetyStopResponse(execRes, i, healedCount, vars, stepResults);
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
    vars: vars,
    stepResults: stepResults
  };
}

module.exports = {
  extractDumpAnchorTexts: extractDumpAnchorTexts,
  matchScreenAnchors: matchScreenAnchors,
  anchorsDiffer: anchorsDiffer,
  bindMacroParams: bindMacroParams,
  playMacro: playMacro
};
