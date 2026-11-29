"use strict";

/**
 * Standalone Background Floating Service Engine
 * - Launched separately from main.js via engines.execScriptFile()
 * - Prevents duplicate instances via running engine singleton check
 * - Stays alive via timers.keepAlive() and listens on events.broadcast
 * - Executes all screen dump / command jobs in worker threads with CancellationToken
 * - Safe Cancel: never shuts down all threads; only cancels token & interrupts worker
 */

function requireProjectModule(relFromUi, relFromRoot) {
  try {
    return require(relFromUi);
  } catch (primaryErr) {
    try {
      return require(relFromRoot);
    } catch (secondaryErr) {
      if (typeof files !== "undefined" && files && typeof files.path === "function") {
        const candidates = [relFromRoot, relFromRoot + ".js", relFromUi, relFromUi + ".js"];
        for (let i = 0; i < candidates.length; i += 1) {
          const resolved = files.path(candidates[i]);
          if (typeof java !== "undefined" && java && java.io && java.io.File) {
            const f = new java.io.File(resolved);
            if (f.exists()) {
              return require(String(f.getCanonicalPath()));
            }
          } else if (typeof files.exists === "function" && files.exists(resolved)) {
            return require(resolved);
          }
        }
      }
      throw primaryErr;
    }
  }
}

const autojsAdapterModule = requireProjectModule("../adapters/autojs_adapter", "./src/adapters/autojs_adapter");
const settingsModule = requireProjectModule("../config/settings", "./src/config/settings");
const loggerModule = requireProjectModule("../utils/logger", "./src/utils/logger");
const guardrailsModule = requireProjectModule("../safety/guardrails", "./src/safety/guardrails");
const uiDumperModule = requireProjectModule("../perception/ui_dumper", "./src/perception/ui_dumper");
const visionCaptureModule = requireProjectModule("../perception/vision_capture", "./src/perception/vision_capture");
const geminiClientModule = requireProjectModule("../ai/gemini_client", "./src/ai/gemini_client");
const promptsModule = requireProjectModule("../ai/prompts", "./src/ai/prompts");
const schemasModule = requireProjectModule("../ai/schemas", "./src/ai/schemas");
const agentRunnerModule = requireProjectModule("../core/agent_runner", "./src/core/agent_runner");
const macroCompilerModule = requireProjectModule("../core/macro_compiler", "./src/core/macro_compiler");
const macroPlayerModule = requireProjectModule("../core/macro_player", "./src/core/macro_player");
const macroRepoModule = requireProjectModule("../store/macro_repo", "./src/store/macro_repo");
const demoRepoModule = requireProjectModule("../store/demo_repo", "./src/store/demo_repo");
const demoRecorderModule = requireProjectModule("../recorder/demo_recorder", "./src/recorder/demo_recorder");
const confirmDialogModule = requireProjectModule("./confirm_dialog", "./src/ui/confirm_dialog");
const floatingDragModule = requireProjectModule("./floating_drag", "./src/ui/floating_drag");
const floatingPanelModule = requireProjectModule("./floating_panel", "./src/ui/floating_panel");

const SERVICE_SCRIPT_NAME = "floating_service.js";
const LEGACY_SERVICE_SCRIPT_NAME = "src/ui/floating_service.js";

const BROADCAST_EVENTS = {
  SHOW: "autojs_macro:service:show",
  HIDE: "autojs_macro:service:hide",
  STOP_SERVICE: "autojs_macro:service:stop",
  SERVICE_STARTED: "autojs_macro:service:started",
  SERVICE_STOPPED: "autojs_macro:service:stopped",
  STOP_TASK: "autojs_macro:task:stop",
  DUMP_SCREEN: "autojs_macro:task:dump",
  RUN_MACRO: "autojs_macro:task:run_macro",
  START_DEMO_RECORD: "autojs_macro:demo:start",
  STOP_DEMO_RECORD: "autojs_macro:demo:stop",
  COMPILE_HYBRID_MACRO: "autojs_macro:demo:compile_hybrid",
  RELOAD_CONFIG: "autojs_macro:config:reload",
  PING: "autojs_macro:service:ping",
  PONG: "autojs_macro:service:pong"
};

function getEngineSourcePath(engine) {
  if (!engine) {
    return "";
  }
  try {
    if (typeof engine.getSource === "function") {
      const src = engine.getSource();
      return src ? String(src) : "";
    }
  } catch (err) {
    return "";
  }
  return "";
}

function getEngineId(engine) {
  if (!engine) {
    return null;
  }
  try {
    if (typeof engine.getId === "function") {
      const id = engine.getId();
      if (id !== undefined && id !== null) {
        return id;
      }
    }
  } catch (err) {
    // Fallback to .id property
  }
  return engine.id !== undefined && engine.id !== null ? engine.id : null;
}

function isSameEngine(eng, myEng, myId) {
  if (!eng || !myEng) {
    return false;
  }
  if (eng === myEng) {
    return true;
  }
  if (typeof eng.equals === "function") {
    try {
      if (eng.equals(myEng)) {
        return true;
      }
    } catch (err) {
      // Ignore equals error and fall back to ID check
    }
  }
  const engId = getEngineId(eng);
  return myId !== null && engId !== null && engId === myId;
}

function isServiceEngineSource(source) {
  const normalized = String(source || "").replace(/\\/g, "/");
  return /(?:^|\/)floating_service\.js$/.test(normalized);
}

function isDirectSubmoduleEngineSource(source) {
  const normalized = String(source || "").replace(/\\/g, "/");
  return /(?:^|\/)src\/ui\/floating_service\.js$/.test(normalized);
}

function isAnotherServiceRunning(adapter) {
  const myEng = adapter.myEngine();
  const myId = getEngineId(myEng);
  const allEngines = adapter.getRunningEngines();

  for (let i = 0; i < allEngines.length; i += 1) {
    const eng = allEngines[i];
    if (!eng) {
      continue;
    }
    if (isSameEngine(eng, myEng, myId)) {
      continue;
    }
    const source = getEngineSourcePath(eng);
    if (isServiceEngineSource(source)) {
      return true;
    }
  }
  return false;
}

function isFloatingServiceRunning(adapter) {
  if (!adapter || typeof adapter.getRunningEngines !== "function") {
    return false;
  }
  const allEngines = adapter.getRunningEngines();
  for (let i = 0; i < allEngines.length; i += 1) {
    const source = getEngineSourcePath(allEngines[i]);
    if (isServiceEngineSource(source)) {
      return true;
    }
  }
  return false;
}

function resolveServiceScriptPath(adapter) {
  if (
    adapter &&
    typeof adapter.isAutoJsRuntime === "function" &&
    adapter.isAutoJsRuntime() &&
    typeof adapter.exists === "function" &&
    !adapter.exists(SERVICE_SCRIPT_NAME) &&
    adapter.exists(LEGACY_SERVICE_SCRIPT_NAME)
  ) {
    return LEGACY_SERVICE_SCRIPT_NAME;
  }
  return SERVICE_SCRIPT_NAME;
}

function createFloatingServiceController(adapter, deps) {
  const injected = deps || {};
  const settingsStore = settingsModule.createSettingsStore(adapter);
  const macroRepo = macroRepoModule.createMacroRepo(adapter);
  const demoRepo = demoRepoModule.createDemoRepo(adapter);
  let currentConfig = settingsStore.getConfig();
  const logger = loggerModule.createLogger(adapter, {
    logDir: currentConfig.logDir || "logs",
    filePrefix: "floating_service"
  });

  let activeToken = null;
  let activeWorker = null;
  let panel = null;

  const demoRecorder = demoRecorderModule.createDemoRecorder({
    adapter: adapter,
    maskPii: currentConfig.piiMaskingEnabled,
    onStepRecorded: function (step, totalCount) {
      if (panel && typeof panel.setRecordingState === "function") {
        panel.setRecordingState(true, totalCount);
      }
      if (panel && typeof panel.appendLog === "function" && step) {
        const snap = step.targetSnapshot || {};
        const label = snap.text || snap.desc || snap.id || snap.className || step.packageName || "";
        const valInfo = step.value ? ` 값="${step.value}"` : "";
        panel.appendLog(`[녹화 ${totalCount}단계] ${step.eventType}${label ? ` "${label}"` : ""}${valInfo}`);
      }
    }
  });

  function detectTargetPackage() {
    const selfPkg =
      typeof adapter.getSelfPackageName === "function" ? adapter.getSelfPackageName() : "";
    const curPkg =
      typeof adapter.getCurrentPackage === "function" ? adapter.getCurrentPackage() : "";
    if (curPkg && curPkg !== selfPkg && !uiDumperModule.isSystemUiPackage(curPkg)) {
      return curPkg;
    }

    if (typeof adapter.getWindows === "function") {
      const wins = adapter.getWindows() || [];
      for (let i = 0; i < wins.length; i += 1) {
        const w = wins[i];
        if (!w) {
          continue;
        }
        let root = null;
        try {
          root = typeof w.getRoot === "function" ? w.getRoot() : w.root || w;
        } catch (err) {
          root = null;
        }
        if (!root) {
          continue;
        }
        let pkg = "";
        try {
          if (typeof root.packageName === "function") {
            pkg = String(root.packageName() || "");
          } else if (typeof root.getPackageName === "function") {
            pkg = String(root.getPackageName() || "");
          } else if (root.packageName) {
            pkg = String(root.packageName);
          }
        } catch (err2) {
          pkg = "";
        }
        if (pkg && pkg !== selfPkg && !uiDumperModule.isSystemUiPackage(pkg)) {
          return pkg;
        }
      }
    }
    return "";
  }

  function refreshPanelContext() {
    currentConfig = settingsStore.getConfig();
    if (!panel) {
      return;
    }
    if (typeof panel.setContextInfo === "function") {
      panel.setContextInfo({
        targetPackage: detectTargetPackage(),
        hasAccessibility:
          typeof adapter.hasAccessibility === "function" ? adapter.hasAccessibility() : false,
        hasApiKey: settingsStore.hasApiKey(),
        stopBeforePay: Boolean(currentConfig.stopBeforePay),
        model: currentConfig.model
      });
    }
    if (typeof panel.setMacros === "function") {
      panel.setMacros(macroRepo.list());
    }
    if (typeof panel.setDemos === "function") {
      panel.setDemos(demoRepo.list());
    }
    if (typeof panel.setRecentPrompts === "function") {
      panel.setRecentPrompts(currentConfig.recentPrompts || []);
    }
  }

  function recordRecentPrompt(cmdText) {
    const text = String(cmdText || "").trim();
    if (!text) {
      return;
    }
    const existing = Array.isArray(currentConfig.recentPrompts) ? currentConfig.recentPrompts : [];
    const next = [text];
    for (let i = 0; i < existing.length; i += 1) {
      if (existing[i] !== text) {
        next.push(existing[i]);
      }
    }
    const maxRecent = settingsModule.MAX_RECENT_PROMPTS || 5;
    currentConfig = settingsStore.updateConfig({
      recentPrompts: next.slice(0, maxRecent)
    });
    if (panel && typeof panel.setRecentPrompts === "function") {
      panel.setRecentPrompts(currentConfig.recentPrompts || []);
    }
  }

  function stopCurrentTask(reason) {
    const cancelReason = reason || "user_stop";
    const isSilentCancel =
      cancelReason === "service_shutdown" || cancelReason.indexOf("superseded_by_") === 0;
    const isPanelRunning = Boolean(
      panel && typeof panel.getState === "function" && panel.getState().mode === "running"
    );

    if (!activeToken && !activeWorker) {
      if (!isSilentCancel && isPanelRunning && panel) {
        if (typeof panel.showResult === "function") {
          panel.showResult({
            type: "cancelled",
            title: "작업이 중단되었습니다",
            subtitle: "잠시 후 대기 탭으로 돌아갑니다",
            autoDismissMs: 2500
          });
        } else {
          panel.setStatus("대기 중", "idle");
        }
        return true;
      }
      return false;
    }

    const tokenToCancel = activeToken;
    const workerToInterrupt = activeWorker;
    activeToken = null;
    activeWorker = null;

    if (tokenToCancel) {
      tokenToCancel.cancel(cancelReason);
    }
    if (workerToInterrupt) {
      adapter.interruptThread(workerToInterrupt);
    }

    if (!isSilentCancel && panel) {
      if (typeof panel.appendLog === "function") {
        const timeTag = floatingDragModule.formatClockTime(adapter.now());
        panel.appendLog(`[${timeTag}] [중단] 사용자가 실행을 중단했습니다`);
      }
      if (typeof panel.showResult === "function") {
        panel.showResult({
          type: "cancelled",
          title: "작업이 중단되었습니다",
          subtitle: "잠시 후 대기 탭으로 돌아갑니다",
          autoDismissMs: 2500
        });
      } else {
        panel.setStatus("대기 중", "idle");
      }
    }

    logger.info("task_cancelled", { reason: cancelReason });
    return true;
  }

  function runInWorker(taskName, taskFn) {
    if (activeToken && !activeToken.isCancelled()) {
      stopCurrentTask("superseded_by_" + taskName);
    }

    const token = guardrailsModule.createCancellationToken();
    activeToken = token;

    if (panel) {
      if (typeof panel.updateProgress === "function") {
        panel.updateProgress({
          title: taskName,
          subtitle: "작업을 준비하고 있습니다...",
          dotState: "running"
        });
      } else {
        panel.setStatus("실행 중: " + taskName, "running");
      }
    }

    const worker = adapter.startThread(function () {
      const startedAt = adapter.now();
      try {
        token.throwIfCancelled();
        const taskResult = taskFn(token);
        if (!token.isCancelled() && panel && !(taskResult && taskResult.statusHandled)) {
          if (typeof panel.showResult === "function") {
            panel.showResult({
              type: "success",
              title: (taskResult && taskResult.title) || "작업 완료",
              subtitle: (taskResult && taskResult.subtitle) || taskName,
              actionTab: taskResult && taskResult.actionTab,
              actionLabel: taskResult && taskResult.actionLabel,
              autoDismissMs: 3000
            });
          } else {
            panel.setStatus("완료: " + taskName, "idle");
          }
        }
      } catch (err) {
        if ((err && err.isCancelledError) || token.isCancelled()) {
          logger.info("worker_cancelled", {
            task: taskName,
            reason: (err && err.reason) || token.getReason() || "cancelled"
          });
        } else {
          logger.error("worker_error", {
            task: taskName,
            error: err
          });
          const errMsg = err && err.message ? err.message : String(err);
          if (panel) {
            if (typeof panel.appendLog === "function") {
              panel.appendLog(`[오류] ${taskName}: ${errMsg}`);
            }
            if (typeof panel.showResult === "function") {
              panel.showResult({
                type: "error",
                title: "작업 오류",
                subtitle: errMsg,
                autoDismissMs: 0
              });
            } else {
              panel.setStatus("오류 발생", "error");
            }
          }
          adapter.toast("작업 오류: " + errMsg);
        }
      } finally {
        const durationMs = adapter.now() - startedAt;
        logger.traceStep({
          action: taskName,
          durationMs: durationMs,
          status: token.isCancelled() ? "cancelled" : "finished"
        });
        if (activeToken === token) {
          activeToken = null;
          activeWorker = null;
        }
      }
    });

    if (activeToken === token) {
      activeWorker = worker;
    }
    token.registerThread(worker);
    return token;
  }

  function runScreenDump() {
    runInWorker("화면 분석", function (token) {
      if (!adapter.hasAccessibility()) {
        adapter.toast("접근성 서비스가 비활성화되어 있습니다.");
        if (panel && typeof panel.showResult === "function") {
          panel.showResult({
            type: "error",
            title: "접근성 권한 필요",
            subtitle: "설정에서 AutoJs6 접근성을 켜주세요",
            autoDismissMs: 0
          });
        } else if (panel) {
          panel.setStatus("접근성 필요", "warning");
        }
        return { statusHandled: true };
      }

      token.throwIfCancelled();
      currentConfig = settingsStore.getConfig();

      if (panel && typeof panel.updateProgress === "function") {
        panel.updateProgress({
          title: "화면 분석 중",
          subtitle: "현재 대상 앱의 UI 요소를 읽고 있습니다",
          dotState: "running"
        });
      }
      adapter.sleep(220);
      token.throwIfCancelled();

      const startedAt = adapter.now();
      let dump = uiDumperModule.dumpCurrentScreen(adapter, {
        maskPii: currentConfig.piiMaskingEnabled
      });
      token.throwIfCancelled();

      if (dump.nodes.length === 0) {
        adapter.sleep(200);
        token.throwIfCancelled();
        dump = uiDumperModule.dumpCurrentScreen(adapter, {
          maskPii: currentConfig.piiMaskingEnabled
        });
        token.throwIfCancelled();
      }

      logger.traceStep({
        action: "dump_current_screen",
        screenHash: dump.screenHash,
        durationMs: adapter.now() - startedAt,
        status: "ok",
        meta: {
          packageName: dump.packageName,
          nodeCount: dump.nodes.length,
          hasLoadingIndicator: dump.hasLoadingIndicator
        }
      });

      if (panel) {
        if (typeof panel.appendLog === "function") {
          panel.appendLog(
            `[화면 분석] ${dump.packageName || "알 수 없음"} · ${dump.nodes.length}개 요소`
          );
        }
        panel.showDumpResult(dump);
      }
      return { statusHandled: true };
    });
  }

  function tryCompileAndSaveAgentTrace(trace, goalName, extraMeta) {
    if (!Array.isArray(trace) || trace.length === 0) {
      return { saved: false, macro: null, error: "" };
    }
    const meta = extraMeta && typeof extraMeta === "object" ? extraMeta : {};
    try {
      const compiled = macroCompilerModule.compileTraceToMacro({
        trace: trace,
        name: String(goalName || "").slice(0, 40) || "저장된 매크로",
        sourceDemoId: meta.sourceDemoId,
        aiGuidance: meta.aiGuidance,
        now: adapter.now()
      });
      macroRepo.save(compiled);
      logger.info("macro_auto_compiled", {
        macroId: compiled.id,
        steps: compiled.steps.length
      });
      return { saved: true, macro: compiled, error: "" };
    } catch (compileErr) {
      const errMsg = (compileErr && compileErr.message) || String(compileErr);
      logger.warn("macro_auto_compile_skipped", {
        reason: errMsg
      });
      if (panel && typeof panel.appendLog === "function") {
        panel.appendLog(`[매크로 저장 실패] ${errMsg}`);
      }
      return { saved: false, macro: null, error: errMsg };
    }
  }

  function buildDefaultGoalFromDemo(demo) {
    if (!demo || typeof demo !== "object") {
      return "연결된 직접 녹화 흐름을 따라 작업을 완료해줘";
    }
    const title = String(demo.title || "").trim();
    const note = String(demo.userNote || "").trim();
    const pkg = String(demo.targetPackage || "").trim();
    const parts = [];
    if (title) {
      parts.push(`"${title}"`);
    }
    if (note) {
      parts.push(`(${note})`);
    }
    if (pkg) {
      parts.push(`[${pkg}]`);
    }
    if (parts.length === 0) {
      return "연결된 직접 녹화 흐름을 참고해 현재 화면에서 작업을 완료해줘";
    }
    return `연결된 직접 녹화 ${parts.join(" ")} 흐름을 참고해 현재 화면 상황에 맞게 유연하게 실행해줘`;
  }

  function handleCommand(commandText, commandOpts) {
    const opts = commandOpts && typeof commandOpts === "object" ? commandOpts : {};
    const trimmed = String(commandText || "").trim();
    const requestedDemoId = opts.demoId ? String(opts.demoId).trim() : "";
    let explicitDemo = null;
    if (requestedDemoId) {
      try {
        explicitDemo = demoRepo.get(requestedDemoId);
      } catch (demoGetErr) {
        explicitDemo = null;
      }
    }

    if (!trimmed && !explicitDemo) {
      if (panel && typeof panel.showInputFeedback === "function") {
        panel.showInputFeedback(
          "실행할 명령어를 입력하거나 [매크로] 탭에서 직접 녹화를 연결해 주세요."
        );
      }
      adapter.toast("명령어를 입력해 주세요.");
      return;
    }
    if (!adapter.hasAccessibility()) {
      adapter.toast("접근성 서비스가 비활성화되어 있습니다.");
      refreshPanelContext();
      if (panel && typeof panel.showResult === "function") {
        panel.showResult({
          type: "error",
          title: "접근성 권한 필요",
          subtitle: "설정에서 AutoJs6 접근성을 켜주세요",
          autoDismissMs: 0
        });
      }
      return;
    }
    if (!settingsStore.hasApiKey() && typeof injected.createGeminiClient !== "function") {
      adapter.toast("먼저 메인 설정에서 Gemini API 키를 저장해 주세요.");
      refreshPanelContext();
      if (panel && typeof panel.showResult === "function") {
        panel.showResult({
          type: "error",
          title: "API 키 필요",
          subtitle: "메인 설정에서 Gemini API 키를 저장해 주세요",
          autoDismissMs: 0
        });
      }
      return;
    }

    if (trimmed) {
      recordRecentPrompt(trimmed);
    }

    const effectiveGoal = trimmed || buildDefaultGoalFromDemo(explicitDemo);
    const compiledMacroName =
      trimmed || (explicitDemo && explicitDemo.title) || "직접 녹화 AI 실행";
    const compileExtraMeta = explicitDemo
      ? {
          sourceDemoId: explicitDemo.id,
          aiGuidance: trimmed || explicitDemo.userNote || ""
        }
      : null;

    runInWorker("AI 자동 실행", function (token) {
      token.throwIfCancelled();
      currentConfig = settingsStore.getConfig();

      if (panel && typeof panel.appendLog === "function") {
        if (explicitDemo) {
          panel.appendLog(
            `[직접 녹화 연결] "${explicitDemo.title || explicitDemo.id}" 기록을 기준으로 AI 실행을 시작합니다.`
          );
        }
        panel.appendLog(`[AI 시작] "${effectiveGoal.slice(0, 36)}"`);
      }
      adapter.sleep(150);
      token.throwIfCancelled();

      const geminiClient =
        typeof injected.createGeminiClient === "function"
          ? injected.createGeminiClient(currentConfig)
          : geminiClientModule.createGeminiClient({
              adapter: adapter,
              getApiKey: function () {
                return settingsStore.getApiKey();
              },
              model: currentConfig.model,
              thinkingLevel: currentConfig.thinkingLevel,
              thinkingBudget: currentConfig.thinkingBudget,
              timeoutMs: currentConfig.httpTimeoutMs
            });

      const visionCapture = visionCaptureModule.createVisionCapture({
        adapter: adapter,
        overlayController: panel
      });

      const confirmDialog = confirmDialogModule.createConfirmDialog({
        adapter: adapter
      });

      let lastLoggedDemoId = "";
      const result = agentRunnerModule.runAgentTask({
        goal: effectiveGoal,
        adapter: adapter,
        geminiClient: geminiClient,
        visionCapture: visionCapture,
        confirmDialog: confirmDialog,
        demoRepo: demoRepo,
        demonstration: explicitDemo || undefined,
        config: currentConfig,
        logger: logger,
        token: token,
        onProgress: function (evt) {
          if (!panel || token.isCancelled() || activeToken !== token) {
            return;
          }
          if (
            evt &&
            evt.phase === "observe" &&
            evt.activeDemoId &&
            evt.activeDemoId !== lastLoggedDemoId
          ) {
            lastLoggedDemoId = evt.activeDemoId;
            if (typeof panel.appendLog === "function") {
              panel.appendLog(
                `[직접 녹화 참고] "${evt.activeDemoTitle || evt.activeDemoId}" 기록을 바탕으로 실행합니다.`
              );
            }
          }
          if (typeof panel.updateProgress === "function") {
            panel.updateProgress(evt);
          }
          if (typeof panel.appendLog === "function") {
            const logLine = floatingDragModule.formatRunningLogEntry(evt, adapter.now());
            if (logLine) {
              panel.appendLog(loggerModule.maskSensitiveText(logLine));
            }
          }
        }
      });

      if (result.ok) {
        const compileRes = tryCompileAndSaveAgentTrace(
          result.trace,
          compiledMacroName,
          compileExtraMeta
        );
        const compiledSaved = compileRes.saved;
        if (panel && typeof panel.setMacros === "function") {
          panel.setMacros(macroRepo.list());
        }
        if (panel && typeof panel.appendLog === "function") {
          panel.appendLog(
            `[AI 완료] ${compiledSaved ? "매크로 저장 완료" : result.resultMessage || "작업 완료"}`
          );
        }
        adapter.toast(result.resultMessage || "작업이 완료되었습니다.");
        return {
          statusHandled: false,
          title: "AI 작업 완료",
          subtitle: compiledSaved
            ? "매크로로 자동 저장되었습니다"
            : result.resultMessage || "작업이 완료되었습니다",
          actionTab: compiledSaved ? "macro" : undefined,
          actionLabel: compiledSaved ? "매크로" : undefined
        };
      } else if (result.status === "stopped_before_pay") {
        const payCompileRes = tryCompileAndSaveAgentTrace(
          result.trace,
          compiledMacroName,
          compileExtraMeta
        );
        if (panel && typeof panel.setMacros === "function") {
          panel.setMacros(macroRepo.list());
        }
        adapter.toast("결제/민감 액션 직전에서 안전 정지했습니다.");
        if (panel) {
          if (typeof panel.appendLog === "function") {
            panel.appendLog("[안전 정지] 결제/민감 액션 직전에서 정지했습니다");
            if (payCompileRes.saved) {
              panel.appendLog("[매크로 저장] 결제 직전까지의 단계를 매크로로 저장했습니다");
            }
          }
          if (typeof panel.showResult === "function") {
            panel.showResult({
              type: "stopped_before_pay",
              title: "결제 직전 안전 정지",
              subtitle: payCompileRes.saved
                ? "이전 단계가 매크로로 저장되었습니다. 화면 내용을 직접 확인 후 진행해 주세요"
                : "화면 내용을 직접 확인 후 진행해 주세요",
              autoDismissMs: 0
            });
          } else {
            panel.setStatus("결제 직전 정지", "warning");
          }
        }
        return { statusHandled: true };
      } else {
        const endReason = result.reason || result.status || "중단";
        adapter.toast("작업 종료: " + endReason);
        if (panel) {
          if (typeof panel.appendLog === "function") {
            panel.appendLog(`[AI 종료] ${endReason}`);
          }
          if (typeof panel.showResult === "function") {
            panel.showResult({
              type: "error",
              title: "AI 작업 종료",
              subtitle: endReason,
              autoDismissMs: 0
            });
          } else {
            panel.setStatus("종료: " + endReason, "warning");
          }
        }
        return { statusHandled: true };
      }
    });
  }

  function runSavedMacro(macroId, paramValues) {
    if (!macroId) {
      adapter.toast("실행할 매크로 ID가 없습니다.");
      return;
    }
    if (!adapter.hasAccessibility()) {
      adapter.toast("접근성 서비스가 비활성화되어 있습니다.");
      refreshPanelContext();
      if (panel && typeof panel.showResult === "function") {
        panel.showResult({
          type: "error",
          title: "접근성 권한 필요",
          subtitle: "설정에서 AutoJs6 접근성을 켜주세요",
          autoDismissMs: 0
        });
      }
      return;
    }

    runInWorker("매크로 재생", function (token) {
      token.throwIfCancelled();
      currentConfig = settingsStore.getConfig();

      const macro = macroRepo.get(String(macroId));
      if (!macro) {
        adapter.toast("저장된 매크로를 찾을 수 없습니다.");
        if (panel && typeof panel.showResult === "function") {
          panel.showResult({
            type: "error",
            title: "매크로를 찾을 수 없음",
            subtitle: String(macroId),
            autoDismissMs: 0
          });
        }
        return { statusHandled: true };
      }

      if (panel && typeof panel.appendLog === "function") {
        panel.appendLog(`[매크로 시작] ${macro.name || macro.id}`);
      }
      adapter.sleep(150);
      token.throwIfCancelled();

      const geminiClient =
        typeof injected.createGeminiClient === "function"
          ? injected.createGeminiClient(currentConfig)
          : settingsStore.hasApiKey()
            ? geminiClientModule.createGeminiClient({
                adapter: adapter,
                getApiKey: function () {
                  return settingsStore.getApiKey();
                },
                model: currentConfig.model,
                thinkingLevel: currentConfig.thinkingLevel,
                thinkingBudget: currentConfig.thinkingBudget,
                timeoutMs: currentConfig.httpTimeoutMs
              })
            : null;

      const visionCapture = visionCaptureModule.createVisionCapture({
        adapter: adapter,
        overlayController: panel
      });

      const confirmDialog = confirmDialogModule.createConfirmDialog({
        adapter: adapter
      });

      const playRes = macroPlayerModule.playMacro({
        macro: macro,
        paramValues: paramValues || {},
        adapter: adapter,
        geminiClient: geminiClient,
        visionCapture: visionCapture,
        demoRepo: demoRepo,
        confirmDialog: confirmDialog,
        config: currentConfig,
        settleOptions: {
          intervalMs: 250,
          minSettleMs: 350,
          timeoutMs: 3500,
          requiredStableCount: 2
        },
        logger: logger,
        token: token,
        onProgress: function (evt) {
          if (!panel || token.isCancelled() || activeToken !== token) {
            return;
          }
          if (typeof panel.updateProgress === "function") {
            panel.updateProgress(evt);
          }
          if (typeof panel.appendLog === "function") {
            const logLine = floatingDragModule.formatRunningLogEntry(evt, adapter.now());
            if (logLine) {
              panel.appendLog(loggerModule.maskSensitiveText(logLine));
            }
          }
        }
      });

      if (playRes.ok) {
        adapter.toast(playRes.resultMessage || "매크로 실행 완료");
        if (panel && typeof panel.appendLog === "function") {
          panel.appendLog(`[매크로 완료] ${macro.name || macro.id}`);
        }
        return {
          statusHandled: false,
          title: "매크로 실행 완료",
          subtitle: playRes.resultMessage || macro.name || "완료"
        };
      } else if (playRes.status === "stopped_before_pay") {
        adapter.toast("결제/민감 액션 직전에서 안전 정지했습니다.");
        if (panel) {
          if (typeof panel.appendLog === "function") {
            panel.appendLog("[안전 정지] 결제/민감 액션 직전에서 정지했습니다");
          }
          if (typeof panel.showResult === "function") {
            panel.showResult({
              type: "stopped_before_pay",
              title: "결제 직전 안전 정지",
              subtitle: "화면 내용을 직접 확인 후 진행해 주세요",
              autoDismissMs: 0
            });
          } else {
            panel.setStatus("결제 직전 정지", "warning");
          }
        }
        return { statusHandled: true };
      } else {
        const rawReason = playRes.reason || playRes.status || "실패";
        const failReason =
          rawReason === "ai_step_requires_api_key"
            ? "AI 간섭 단계 실행을 위해 메인 설정에서 Gemini API 키를 저장해 주세요."
            : rawReason;
        adapter.toast("매크로 종료: " + failReason);
        if (panel) {
          if (typeof panel.appendLog === "function") {
            panel.appendLog(`[매크로 종료] ${failReason}`);
          }
          if (typeof panel.showResult === "function") {
            panel.showResult({
              type: "error",
              title: "매크로 실행 종료",
              subtitle: failReason,
              autoDismissMs: 0
            });
          } else {
            panel.setStatus("종료: " + failReason, "warning");
          }
        }
        return { statusHandled: true };
      }
    });
  }

  const sharedDemoDialog =
    typeof injected.createConfirmDialog === "function"
      ? injected.createConfirmDialog(adapter)
      : confirmDialogModule.createConfirmDialog({ adapter: adapter });

  function buildLocalDemoFallbackSummary(demo) {
    const pkg = (demo && demo.targetPackage) || "";
    const stepCount = demo && Array.isArray(demo.steps) ? demo.steps.length : 0;
    const title = (demo && demo.title) || (pkg ? `${pkg} 직접 녹화` : "직접 녹화");
    const note = pkg
      ? `${pkg}에서 ${stepCount}단계 조작을 수행하는 직접 녹화`
      : `${stepCount}단계 UI 조작을 수행하는 직접 녹화`;
    return { title: title, userNote: note };
  }

  function inferDemoSummaryWithAi(demo, token) {
    const fallback = buildLocalDemoFallbackSummary(demo);
    const hasKey = typeof settingsStore.hasApiKey === "function" && settingsStore.hasApiKey();
    if (!hasKey && typeof injected.createGeminiClient !== "function") {
      return fallback;
    }

    try {
      const client =
        typeof injected.createGeminiClient === "function"
          ? injected.createGeminiClient(currentConfig)
          : geminiClientModule.createGeminiClient({
              adapter: adapter,
              getApiKey: function () {
                return settingsStore.getApiKey();
              },
              model: currentConfig.model,
              thinkingLevel: currentConfig.thinkingLevel,
              thinkingBudget: currentConfig.thinkingBudget,
              timeoutMs: Math.min(currentConfig.httpTimeoutMs || 45000, 15000)
            });

      const promptObj = promptsModule.buildDemoSummaryPrompt({ demonstration: demo });
      const res = client.generateJson({
        systemInstruction: promptObj.systemInstruction,
        userPrompt: promptObj.userPrompt,
        responseSchema: schemasModule.buildDemoSummaryResponseSchema(),
        model: currentConfig.model,
        thinkingLevel: currentConfig.thinkingLevel,
        thinkingBudget: currentConfig.thinkingBudget,
        token: token
      });
      const data = res && res.data;
      if (data && typeof data === "object") {
        return {
          title:
            typeof data.title === "string" && data.title.trim()
              ? data.title.trim().slice(0, 40)
              : fallback.title,
          userNote:
            typeof data.userNote === "string" && data.userNote.trim()
              ? data.userNote.trim().slice(0, 400)
              : fallback.userNote
        };
      }
    } catch (err) {
      if (err && err.isCancelledError) {
        throw err;
      }
      logger.warn("demo_ai_summary_fallback", {
        reason: (err && err.message) || String(err)
      });
    }
    return fallback;
  }

  function startDemoRecording() {
    if (demoRecorder.isRecording()) {
      adapter.toast("이미 직접 녹화 중입니다.");
      return { ok: false, reason: "already_recording" };
    }
    if (!adapter.hasAccessibility()) {
      adapter.toast("접근성 서비스가 비활성화되어 있습니다.");
      refreshPanelContext();
      return { ok: false, reason: "no_accessibility" };
    }

    stopCurrentTask("superseded_by_demo_recording");

    if (panel && typeof panel.setMode === "function") {
      panel.setMode("dock");
    }

    const startRes = demoRecorder.start();
    if (startRes.ok) {
      if (panel && typeof panel.setRecordingState === "function") {
        panel.setRecordingState(true, 0);
      }
      logger.info("demo_recording_started", {
        initialPackage: startRes.initialPackage || "",
        listenerAttached: Boolean(startRes.listenerAttached)
      });
      if (startRes.listenerAttached === false) {
        adapter.toast("접근성 이벤트 리스너 연결에 실패했습니다. AutoJs6 접근성 서비스를 다시 켜주세요.");
      } else {
        adapter.toast("직접 녹화를 시작했습니다. 대상 앱에서 조작하면 ● 숫자가 올라갑니다.");
      }
    }
    return startRes;
  }

  function saveDemoAndCompileMacro(demo, existingMacroId) {
    const savedDemo = demoRepo.save(demo);
    logger.info("demo_saved", {
      demoId: savedDemo.id,
      steps: demo.steps.length,
      targetPackage: demo.targetPackage
    });

    let compiledMacroId = existingMacroId || "";
    try {
      const trace = demoRecorderModule.demoToCompilerTrace(demo);
      if (trace.length > 0) {
        const compiled = macroCompilerModule.compileTraceToMacro({
          id: existingMacroId || undefined,
          trace: trace,
          name: demo.title,
          targetPackage: demo.targetPackage,
          sourceDemoId: demo.id,
          aiGuidance: demo.userNote || "",
          now: adapter.now()
        });
        macroRepo.save(compiled);
        compiledMacroId = compiled.id;
        logger.info("demo_auto_compiled_macro", {
          demoId: savedDemo.id,
          macroId: compiled.id,
          steps: compiled.steps.length
        });
      }
    } catch (compileErr) {
      const compileMsg = (compileErr && compileErr.message) || String(compileErr);
      logger.warn("demo_auto_compile_skipped", {
        demoId: savedDemo.id,
        reason: compileMsg
      });
      if (panel && typeof panel.appendLog === "function") {
        panel.appendLog(`[매크로 변환 생략] ${compileMsg}`);
      }
    }

    if (panel && typeof panel.setDemos === "function") {
      panel.setDemos(demoRepo.list());
    }
    if (panel && typeof panel.setMacros === "function") {
      panel.setMacros(macroRepo.list());
    }

    return {
      savedDemo: savedDemo,
      compiledMacroId: compiledMacroId
    };
  }

  function stopDemoRecording(stopOpts) {
    if (!demoRecorder.isRecording()) {
      return { ok: false, reason: "not_recording" };
    }

    const recRes = demoRecorder.stop();
    if (panel && typeof panel.setRecordingState === "function") {
      panel.setRecordingState(false, 0);
    }

    if (!recRes.ok || recRes.stepCount === 0) {
      adapter.toast("기록된 동작이 없어 저장하지 않았습니다.");
      if (panel && typeof panel.setStatus === "function") {
        panel.setStatus("대기 중", "idle");
      }
      return { ok: false, reason: "empty_demo", stepCount: 0 };
    }

    const demo = recRes.demonstration;
    const localFallback = buildLocalDemoFallbackSummary(demo);
    if (!demo.title || !String(demo.title).trim()) {
      demo.title = localFallback.title;
    }
    if (!demo.userNote) {
      demo.userNote = localFallback.userNote;
    }

    // Pre-save immediately BEFORE async AI summary so cancelling/network errors never lose the recording
    let initialPersist = null;
    try {
      initialPersist = saveDemoAndCompileMacro(demo, "");
    } catch (preSaveErr) {
      const preErrMsg = (preSaveErr && preSaveErr.message) || String(preSaveErr);
      logger.warn("demo_presave_failed", { reason: preErrMsg });
      if (panel && typeof panel.appendLog === "function") {
        panel.appendLog(`[직접 녹화 임시저장 실패] ${preErrMsg}`);
      }
    }

    const sOpts = stopOpts || {};
    runInWorker("직접 녹화 분석 및 저장", function (token) {
      token.throwIfCancelled();
      currentConfig = settingsStore.getConfig();

      const suggested = inferDemoSummaryWithAi(demo, token);
      let persistRes = initialPersist;
      if (
        !persistRes ||
        suggested.title !== demo.title ||
        suggested.userNote !== demo.userNote
      ) {
        demo.title = suggested.title;
        demo.userNote = suggested.userNote;
        persistRes = saveDemoAndCompileMacro(
          demo,
          persistRes && persistRes.compiledMacroId ? persistRes.compiledMacroId : ""
        );
      }

      if (sOpts.skipPrompt !== true && sharedDemoDialog && typeof sharedDemoDialog.requestUserInput === "function") {
        const inputRes = sharedDemoDialog.requestUserInput({
          title: "직접 녹화 저장",
          promptMessage: "AI가 추측한 내용으로 우선 저장되었습니다. 수정 후 저장하거나 바깥쪽을 눌러 닫을 수 있습니다.",
          positiveText: "수정 저장",
          negativeText: "그대로 두기",
          useFormDialog: true,
          fields: [
            { name: "title", label: "녹화 제목", default: suggested.title },
            {
              name: "userNote",
              label: "메모 (여러 줄 입력 가능)",
              default: suggested.userNote,
              multiline: true,
              minLines: 3,
              maxLines: 6
            }
          ],
          token: token
        });
        if (inputRes && inputRes.submitted && inputRes.values) {
          let changed = false;
          if (typeof inputRes.values.title === "string" && inputRes.values.title.trim()) {
            const nextTitle = inputRes.values.title.trim().slice(0, 40);
            if (nextTitle !== demo.title) {
              demo.title = nextTitle;
              changed = true;
            }
          }
          if (typeof inputRes.values.userNote === "string") {
            const nextNote = inputRes.values.userNote.trim().slice(0, 400);
            if (nextNote !== demo.userNote) {
              demo.userNote = nextNote;
              changed = true;
            }
          }
          if (changed) {
            persistRes = saveDemoAndCompileMacro(demo, persistRes.compiledMacroId);
          }
        }
      }

      if (panel && typeof panel.appendLog === "function") {
        panel.appendLog(`[직접 녹화 저장] "${demo.title}" (${demo.steps.length}단계)`);
        if (demo.userNote) {
          panel.appendLog(`[메모] ${demo.userNote}`);
        }
      }

      const msg = persistRes.compiledMacroId
        ? `직접 녹화 및 매크로 저장 완료: "${demo.title}" ([매크로] 탭에서 확인)`
        : `직접 녹화 저장 완료: "${demo.title}" ([매크로] 탭에서 확인)`;
      adapter.toast(msg);
      if (panel && typeof panel.showResult === "function") {
        panel.showResult({
          type: "success",
          title: "직접 녹화 저장 완료",
          subtitle:
            `${demo.title} (${demo.steps.length}단계)` +
            (demo.userNote ? `\n메모: ${demo.userNote}` : "") +
            "\n[매크로] 탭에서 기록 확인 및 0-토큰 재생이 가능합니다.",
          actionTab: "macro",
          actionLabel: "매크로",
          autoDismissMs: 4000
        });
        return { statusHandled: true };
      }
      return { statusHandled: false };
    });

    return { ok: true, stepCount: recRes.stepCount };
  }

  function toggleDemoRecording() {
    if (demoRecorder.isRecording()) {
      return stopDemoRecording();
    }
    return startDemoRecording();
  }

  function compileDemoToHybridMacro(demoId, compileOpts) {
    const opts = compileOpts && typeof compileOpts === "object" ? compileOpts : {};
    const idStr = String(demoId || "").trim();
    if (!idStr) {
      adapter.toast("변환할 직접 녹화 ID가 없습니다.");
      return null;
    }

    let demo = null;
    try {
      demo = demoRepo.get(idStr);
    } catch (err) {
      demo = null;
    }
    if (!demo) {
      adapter.toast("직접 녹화 기록을 찾을 수 없습니다.");
      return null;
    }

    if (!settingsStore.hasApiKey() && typeof injected.createGeminiClient !== "function") {
      adapter.toast("먼저 메인 설정에서 Gemini API 키를 저장해 주세요.");
      refreshPanelContext();
      if (panel && typeof panel.showResult === "function") {
        panel.showResult({
          type: "error",
          title: "API 키 필요",
          subtitle: "AI 간섭 매크로 생성을 위해 Gemini API 키를 저장해 주세요",
          autoDismissMs: 0
        });
      }
      return null;
    }

    return runInWorker("AI 간섭 매크로 생성", function (token) {
      token.throwIfCancelled();
      currentConfig = settingsStore.getConfig();

      let macroName = typeof opts.name === "string" ? opts.name.trim() : "";
      let guidance = typeof opts.guidance === "string" ? opts.guidance.trim() : "";

      if (
        !guidance &&
        sharedDemoDialog &&
        typeof sharedDemoDialog.requestUserInput === "function"
      ) {
        const inputRes = sharedDemoDialog.requestUserInput({
          title: "AI 간섭 매크로 만들기",
          promptMessage:
            "녹화된 고정 이동은 0-토큰으로 두고, 어느 지점에서 AI가 판단/계산/변형해야 하는지 지침을 입력해 주세요.",
          positiveText: "매크로 생성",
          negativeText: "취소",
          useFormDialog: true,
          fields: [
            {
              name: "name",
              label: "매크로 이름",
              default: `${demo.title || "녹화"} (AI)`
            },
            {
              name: "guidance",
              label: "AI 간섭 지침 (어디서 무엇을 판단/변경할지)",
              hint: "예: 금액 입력 화면에서 잔액을 읽어 5만원 균등 정산 금액을 계산해 입력해줘",
              default: demo.userNote || "",
              multiline: true,
              minLines: 3,
              maxLines: 6
            }
          ],
          token: token
        });
        if (!inputRes || !inputRes.submitted) {
          if (panel && typeof panel.showResult === "function") {
            panel.showResult({
              type: "cancelled",
              title: "생성이 취소되었습니다",
              subtitle: "잠시 후 대기 탭으로 돌아갑니다",
              autoDismissMs: 2000
            });
          }
          return { statusHandled: true };
        }
        const vals = inputRes.values || {};
        macroName = typeof vals.name === "string" ? vals.name.trim() : macroName;
        guidance = typeof vals.guidance === "string" ? vals.guidance.trim() : guidance;
      }

      if (!guidance) {
        guidance = demo.userNote || buildDefaultGoalFromDemo(demo);
      }

      if (panel && typeof panel.updateProgress === "function") {
        panel.updateProgress({
          title: "AI 간섭 매크로 생성 중",
          subtitle: `"${demo.title || demo.id}" 기록을 하이브리드 매크로로 변환하고 있습니다`,
          dotState: "running"
        });
      }
      if (panel && typeof panel.appendLog === "function") {
        panel.appendLog(`[AI 매크로 변환] "${demo.title || demo.id}" · 지침: ${guidance.slice(0, 50)}`);
      }

      const client =
        typeof injected.createGeminiClient === "function"
          ? injected.createGeminiClient(currentConfig)
          : geminiClientModule.createGeminiClient({
              adapter: adapter,
              getApiKey: function () {
                return settingsStore.getApiKey();
              },
              model: currentConfig.model,
              thinkingLevel: currentConfig.thinkingLevel,
              thinkingBudget: currentConfig.thinkingBudget,
              timeoutMs: currentConfig.httpTimeoutMs
            });

      const promptObj = promptsModule.buildHybridMacroPrompt({
        demonstration: demo,
        guidance: guidance,
        macroName: macroName
      });

      const aiRes = client.generateJson({
        systemInstruction: promptObj.systemInstruction,
        userPrompt: promptObj.userPrompt,
        responseSchema: schemasModule.buildHybridMacroResponseSchema(),
        model: currentConfig.model,
        thinkingLevel: currentConfig.thinkingLevel,
        thinkingBudget: currentConfig.thinkingBudget,
        token: token
      });

      const compiled = macroCompilerModule.compileHybridMacroFromAiOutput({
        aiData: aiRes && aiRes.data ? aiRes.data : {},
        demonstration: demo,
        guidance: guidance,
        name: macroName,
        now: adapter.now()
      });

      macroRepo.save(compiled);
      const aiStepCount = macroCompilerModule.countAiSteps(compiled);

      if (panel && typeof panel.setMacros === "function") {
        panel.setMacros(macroRepo.list());
      }
      if (panel && typeof panel.appendLog === "function") {
        panel.appendLog(
          `[AI 매크로 저장] "${compiled.name}" (${compiled.steps.length}단계 · AI 간섭 ${aiStepCount}곳)`
        );
      }

      logger.info("hybrid_macro_compiled", {
        demoId: demo.id,
        macroId: compiled.id,
        steps: compiled.steps.length,
        aiSteps: aiStepCount
      });

      adapter.toast(`AI 간섭 매크로 저장 완료: "${compiled.name}"`);
      return {
        statusHandled: false,
        title: "AI 간섭 매크로 생성 완료",
        subtitle: `${compiled.name} (${compiled.steps.length}단계 · AI 간섭 ${aiStepCount}곳)`,
        actionTab: "macro",
        actionLabel: "매크로"
      };
    });
  }

  function shutdownService() {
    if (demoRecorder.isRecording()) {
      demoRecorder.stop();
    }
    stopCurrentTask("service_shutdown");
    if (panel) {
      panel.destroy();
    }
    logger.info("floating_service_stopped");
    adapter.broadcastEmit(BROADCAST_EVENTS.SERVICE_STOPPED, { stoppedAt: adapter.now() });
    const myEng = adapter.myEngine();
    if (myEng && typeof myEng.forceStop === "function") {
      myEng.forceStop();
    }
  }

  function start() {
    if (isAnotherServiceRunning(adapter)) {
      adapter.broadcastEmit(BROADCAST_EVENTS.SHOW, { source: "duplicate_launch" });
      adapter.toast("매크로가 이미 실행 중입니다.");
      return false;
    }

    currentConfig = settingsStore.getConfig();

    panel = floatingPanelModule.createFloatingPanel({
      adapter: adapter,
      initialDockEdge: currentConfig.floatingDockEdge,
      initialDockYRatio: currentConfig.floatingDockYRatio,
      onStop: function () {
        if (demoRecorder.isRecording()) {
          stopDemoRecording();
          return true;
        }
        return stopCurrentTask("floating_stop_button");
      },
      onDump: function () {
        runScreenDump();
      },
      onCommand: function (cmdText, cmdOpts) {
        handleCommand(cmdText, cmdOpts);
      },
      onToggleRecord: function () {
        toggleDemoRecording();
      },
      onCompileDemoWithAi: function (demoId) {
        compileDemoToHybridMacro(demoId);
      },
      onDeleteDemo: function (demoId) {
        if (!demoId) {
          return;
        }
        const removed = demoRepo.remove(String(demoId));
        if (panel && typeof panel.setDemos === "function") {
          panel.setDemos(demoRepo.list());
        }
        adapter.toast(removed ? "직접 녹화 기록을 삭제했습니다." : "녹화 기록을 찾을 수 없습니다.");
      },
      onRunMacro: function (macroId) {
        runSavedMacro(macroId);
      },
      onDeleteMacro: function (macroId) {
        if (!macroId) {
          return;
        }
        const removed = macroRepo.remove(String(macroId));
        if (panel && typeof panel.setMacros === "function") {
          panel.setMacros(macroRepo.list());
        }
        adapter.toast(removed ? "저장된 매크로를 삭제했습니다." : "매크로를 찾을 수 없습니다.");
      },
      onRefreshMacros: function () {
        if (panel && typeof panel.setMacros === "function") {
          panel.setMacros(macroRepo.list());
        }
        if (panel && typeof panel.setDemos === "function") {
          panel.setDemos(demoRepo.list());
        }
        adapter.toast("매크로 및 직접 녹화 기록을 새로고침했습니다.");
      },
      onCloseService: function () {
        shutdownService();
      },
      onOpenSettings: function () {
        if (panel && typeof panel.setMode === "function") {
          panel.setMode("dock");
        }
        adapter.execScriptFile("main.js");
      },
      onPanelOpen: function () {
        refreshPanelContext();
      },
      onMacroTabOpen: function () {
        if (panel && typeof panel.setMacros === "function") {
          panel.setMacros(macroRepo.list());
        }
        if (panel && typeof panel.setDemos === "function") {
          panel.setDemos(demoRepo.list());
        }
      },
      onDockPositionChange: function (pos) {
        if (!pos || typeof pos !== "object") {
          return;
        }
        currentConfig = settingsStore.updateConfig({
          floatingDockEdge: pos.edge,
          floatingDockYRatio: pos.yRatio
        });
      },
      onCopyText: function (text) {
        if (!text) {
          adapter.toast("복사할 내용이 없습니다.");
          return;
        }
        adapter.setClip(text);
        adapter.toast("클립보드에 복사했습니다.");
      }
    });

    panel.show();
    refreshPanelContext();
    adapter.keepAlive();

    adapter.broadcastOn(BROADCAST_EVENTS.SHOW, function () {
      if (panel) {
        panel.setVisible(true);
      }
    });

    adapter.broadcastOn(BROADCAST_EVENTS.HIDE, function () {
      if (panel) {
        panel.setVisible(false);
      }
    });

    adapter.broadcastOn(BROADCAST_EVENTS.STOP_TASK, function () {
      stopCurrentTask("broadcast_stop_task");
    });

    adapter.broadcastOn(BROADCAST_EVENTS.DUMP_SCREEN, function () {
      runScreenDump();
    });

    adapter.broadcastOn(BROADCAST_EVENTS.RUN_MACRO, function (payload) {
      const data = payload || {};
      runSavedMacro(data.macroId, data.paramValues);
    });

    adapter.broadcastOn(BROADCAST_EVENTS.START_DEMO_RECORD, function () {
      startDemoRecording();
    });

    adapter.broadcastOn(BROADCAST_EVENTS.STOP_DEMO_RECORD, function (payload) {
      stopDemoRecording(payload || {});
    });

    adapter.broadcastOn(BROADCAST_EVENTS.COMPILE_HYBRID_MACRO, function (payload) {
      const data = payload || {};
      compileDemoToHybridMacro(data.demoId, data);
    });

    adapter.broadcastOn(BROADCAST_EVENTS.RELOAD_CONFIG, function () {
      refreshPanelContext();
      logger.info("config_reloaded", {
        model: currentConfig.model,
        piiMaskingEnabled: currentConfig.piiMaskingEnabled,
        stopBeforePay: currentConfig.stopBeforePay
      });
    });

    adapter.broadcastOn(BROADCAST_EVENTS.PING, function () {
      adapter.broadcastEmit(BROADCAST_EVENTS.PONG, { alive: true });
    });

    adapter.broadcastOn(BROADCAST_EVENTS.STOP_SERVICE, function () {
      shutdownService();
    });

    logger.info("floating_service_started");
    adapter.broadcastEmit(BROADCAST_EVENTS.SERVICE_STARTED, { startedAt: adapter.now() });
    return true;
  }

  return {
    start: start,
    stopCurrentTask: stopCurrentTask,
    runInWorker: runInWorker,
    runScreenDump: runScreenDump,
    handleCommand: handleCommand,
    runSavedMacro: runSavedMacro,
    startDemoRecording: startDemoRecording,
    stopDemoRecording: stopDemoRecording,
    toggleDemoRecording: toggleDemoRecording,
    compileDemoToHybridMacro: compileDemoToHybridMacro,
    getDemoRepo: function () {
      return demoRepo;
    },
    getDemoRecorder: function () {
      return demoRecorder;
    },
    refreshPanelContext: refreshPanelContext,
    shutdownService: shutdownService
  };
}

function shouldAutoStartAsStandaloneEngine() {
  if (!autojsAdapterModule.isAutoJsRuntime()) {
    return false;
  }
  const adapter = autojsAdapterModule.createAutoJsAdapter();
  const source = getEngineSourcePath(adapter.myEngine());
  return isDirectSubmoduleEngineSource(source);
}

if (shouldAutoStartAsStandaloneEngine()) {
  const runtimeAdapter = autojsAdapterModule.createAutoJsAdapter();
  const controller = createFloatingServiceController(runtimeAdapter);
  controller.start();
}

module.exports = {
  SERVICE_SCRIPT_NAME: SERVICE_SCRIPT_NAME,
  LEGACY_SERVICE_SCRIPT_NAME: LEGACY_SERVICE_SCRIPT_NAME,
  BROADCAST_EVENTS: BROADCAST_EVENTS,
  isServiceEngineSource: isServiceEngineSource,
  isDirectSubmoduleEngineSource: isDirectSubmoduleEngineSource,
  isAnotherServiceRunning: isAnotherServiceRunning,
  isFloatingServiceRunning: isFloatingServiceRunning,
  resolveServiceScriptPath: resolveServiceScriptPath,
  createFloatingServiceController: createFloatingServiceController
};
