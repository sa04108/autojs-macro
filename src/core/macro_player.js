"use strict";

/**
 * Fast Local Macro Player with Self-Healing Fallback
 * - Validates schemaVersion & macro definition before execution
 * - Replays steps locally with ZERO Gemini API calls on the happy path
 * - Strictly honors Stop-before-pay & blockedPackages (NEVER retried or bypassed via ai_heal)
 * - Supports step-level onFailure policies: "retry" | "ai_heal" | "abort"
 */

const uiDumper = require("../perception/ui_dumper");
const guardrails = require("../safety/guardrails");
const schemas = require("../ai/schemas");
const agentRunner = require("./agent_runner");

function checkToken(token) {
  if (token && typeof token.throwIfCancelled === "function") {
    token.throwIfCancelled();
  }
}

function sleepWithCancelCheck(adapter, ms, token) {
  checkToken(token);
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
  checkToken(token);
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

  for (let i = 0; i < macro.steps.length; i += 1) {
    checkToken(token);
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

    let execRes = agentRunner.executeDslAction(step, {
      adapter: adapter,
      vars: vars,
      config: config,
      confirmDialog: confirmDialog,
      token: token,
      currentDump: currentDump,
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
            settleOptions: settleOptions,
            logger: logger
          });
          if (execRes.stopExecution) {
            stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: execRes.reason });
            return buildSafetyStopResponse(execRes, i, healedCount, vars, stepResults);
          }
        }
      } else if (policy === "ai_heal" && geminiClient) {
        checkToken(token);
        emitProgress({
          source: "macro",
          phase: "ai_heal",
          step: i + 1,
          totalSteps: macro.steps.length,
          macroName: macro.name || macro.id,
          action: step
        });
        const healRes = agentRunner.healStep({
          goal: macro.name || macro.id,
          failedStep: step,
          failureReason: execRes.reason || "step_failed",
          adapter: adapter,
          geminiClient: geminiClient,
          confirmDialog: confirmDialog,
          config: config,
          vars: vars,
          token: token,
          settleOptions: settleOptions
        });

        if (healRes.blocked || (healRes.execResult && healRes.execResult.stopExecution)) {
          const stopObj = healRes.execResult || healRes;
          stepResults.push({ stepIndex: i, type: step.type, ok: false, reason: stopObj.reason });
          return buildSafetyStopResponse(stopObj, i, healedCount, vars, stepResults);
        }

        if (healRes.ok) {
          healedCount += 1;
          currentDump = uiDumper.dumpCurrentScreen(adapter, { maskPii: false });
          execRes = agentRunner.executeDslAction(step, {
            adapter: adapter,
            vars: vars,
            config: config,
            confirmDialog: confirmDialog,
            token: token,
            currentDump: currentDump,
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
  bindMacroParams: bindMacroParams,
  playMacro: playMacro
};
