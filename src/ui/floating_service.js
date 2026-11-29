"use strict";

/**
 * Standalone Background Floating Service Engine
 * - Launched separately from main.js via engines.execScriptFile()
 * - Prevents duplicate instances via running engine singleton check
 * - Stays alive via timers.keepAlive() and listens on events.broadcast
 * - Executes all screen dump / command jobs in worker threads with CancellationToken
 * - Safe Cancel: never shuts down all threads; only cancels token & interrupts worker
 */

const autojsAdapterModule = require("../adapters/autojs_adapter");
const settingsModule = require("../config/settings");
const loggerModule = require("../utils/logger");
const guardrailsModule = require("../safety/guardrails");
const uiDumperModule = require("../perception/ui_dumper");
const visionCaptureModule = require("../perception/vision_capture");
const geminiClientModule = require("../ai/gemini_client");
const agentRunnerModule = require("../core/agent_runner");
const macroCompilerModule = require("../core/macro_compiler");
const macroPlayerModule = require("../core/macro_player");
const macroRepoModule = require("../store/macro_repo");
const confirmDialogModule = require("./confirm_dialog");
const floatingPanelModule = require("./floating_panel");

const SERVICE_SCRIPT_NAME = "src/ui/floating_service.js";

const BROADCAST_EVENTS = {
  SHOW: "autojs_macro:service:show",
  HIDE: "autojs_macro:service:hide",
  STOP_SERVICE: "autojs_macro:service:stop",
  STOP_TASK: "autojs_macro:task:stop",
  DUMP_SCREEN: "autojs_macro:task:dump",
  RUN_MACRO: "autojs_macro:task:run_macro",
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
    if (source.indexOf("floating_service.js") !== -1) {
      return true;
    }
  }
  return false;
}

function createFloatingServiceController(adapter) {
  const settingsStore = settingsModule.createSettingsStore(adapter);
  const macroRepo = macroRepoModule.createMacroRepo(adapter);
  let currentConfig = settingsStore.getConfig();
  const logger = loggerModule.createLogger(adapter, {
    logDir: currentConfig.logDir || "logs",
    filePrefix: "floating_service"
  });

  let activeToken = null;
  let activeWorker = null;
  let panel = null;

  function stopCurrentTask(reason) {
    const cancelReason = reason || "user_stop";
    if (activeToken) {
      activeToken.cancel(cancelReason);
    }
    if (activeWorker) {
      adapter.interruptThread(activeWorker);
    }
    activeToken = null;
    activeWorker = null;
    if (panel) {
      panel.setStatus("중지됨", "stopped");
    }
    logger.info("task_cancelled", { reason: cancelReason });
  }

  function runInWorker(taskName, taskFn) {
    if (activeToken && !activeToken.isCancelled()) {
      stopCurrentTask("superseded_by_" + taskName);
    }

    const token = guardrailsModule.createCancellationToken();
    activeToken = token;

    if (panel) {
      panel.setStatus("실행 중: " + taskName, "running");
    }

    const worker = adapter.startThread(function () {
      const startedAt = adapter.now();
      try {
        token.throwIfCancelled();
        const taskResult = taskFn(token);
        if (!token.isCancelled() && panel && !(taskResult && taskResult.statusHandled)) {
          panel.setStatus("완료: " + taskName, "idle");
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
          if (panel) {
            panel.setStatus("오류 발생", "error");
          }
          adapter.toast("작업 오류: " + (err && err.message ? err.message : String(err)));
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
    runInWorker("화면 분석 덤프", function (token) {
      if (!adapter.hasAccessibility()) {
        adapter.toast("접근성 서비스가 비활성화되어 있습니다.");
        if (panel) {
          panel.setStatus("접근성 필요", "warning");
        }
        return;
      }

      token.throwIfCancelled();
      currentConfig = settingsStore.getConfig();

      // Switch to mini non-focusable mode briefly so target app view is active
      if (panel) {
        panel.setMode("mini");
      }
      adapter.sleep(150);
      token.throwIfCancelled();

      const startedAt = adapter.now();
      const dump = uiDumperModule.dumpCurrentScreen(adapter, {
        maskPii: currentConfig.piiMaskingEnabled
      });
      token.throwIfCancelled();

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
        panel.showDumpResult(dump);
      }
    });
  }

  function handleCommand(commandText) {
    if (!commandText) {
      adapter.toast("명령어를 입력해 주세요.");
      return;
    }
    if (!adapter.hasAccessibility()) {
      adapter.toast("접근성 서비스가 비활성화되어 있습니다.");
      if (panel) {
        panel.setStatus("접근성 필요", "warning");
      }
      return;
    }
    if (!settingsStore.hasApiKey()) {
      adapter.toast("먼저 메인 설정에서 Gemini API 키를 저장해 주세요.");
      if (panel) {
        panel.setStatus("API 키 필요", "warning");
      }
      return;
    }

    runInWorker("AI 에이전트 실행", function (token) {
      token.throwIfCancelled();
      currentConfig = settingsStore.getConfig();

      if (panel) {
        panel.setMode("mini");
      }
      adapter.sleep(150);
      token.throwIfCancelled();

      const geminiClient = geminiClientModule.createGeminiClient({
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

      const result = agentRunnerModule.runAgentTask({
        goal: commandText,
        adapter: adapter,
        geminiClient: geminiClient,
        visionCapture: visionCapture,
        confirmDialog: confirmDialog,
        config: currentConfig,
        logger: logger,
        token: token
      });

      if (result.ok) {
        if (Array.isArray(result.trace) && result.trace.length > 0) {
          try {
            const compiled = macroCompilerModule.compileTraceToMacro({
              trace: result.trace,
              name: commandText.slice(0, 40),
              now: adapter.now()
            });
            macroRepo.save(compiled);
            logger.info("macro_auto_compiled", {
              macroId: compiled.id,
              steps: compiled.steps.length
            });
          } catch (compileErr) {
            logger.warn("macro_auto_compile_skipped", {
              reason: (compileErr && compileErr.message) || String(compileErr)
            });
          }
        }
        adapter.toast(result.resultMessage || "작업이 완료되었습니다.");
        return { statusHandled: false };
      } else if (result.status === "stopped_before_pay") {
        adapter.toast("결제/민감 액션 직전에서 안전 정지했습니다.");
        if (panel) {
          panel.setStatus("결제 직전 정지", "warning");
        }
        return { statusHandled: true };
      } else {
        adapter.toast("작업 종료: " + (result.reason || result.status));
        if (panel) {
          panel.setStatus("종료: " + (result.status || "중단"), "warning");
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
      if (panel) {
        panel.setStatus("접근성 필요", "warning");
      }
      return;
    }

    runInWorker("매크로 고속 재생", function (token) {
      token.throwIfCancelled();
      currentConfig = settingsStore.getConfig();

      const macro = macroRepo.get(String(macroId));
      if (!macro) {
        adapter.toast("저장된 매크로를 찾을 수 없습니다.");
        if (panel) {
          panel.setStatus("매크로 없음", "warning");
        }
        return { statusHandled: true };
      }

      if (panel) {
        panel.setMode("mini");
      }
      adapter.sleep(150);
      token.throwIfCancelled();

      const geminiClient = settingsStore.hasApiKey()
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

      const confirmDialog = confirmDialogModule.createConfirmDialog({
        adapter: adapter
      });

      const playRes = macroPlayerModule.playMacro({
        macro: macro,
        paramValues: paramValues || {},
        adapter: adapter,
        geminiClient: geminiClient,
        confirmDialog: confirmDialog,
        config: currentConfig,
        logger: logger,
        token: token
      });

      if (playRes.ok) {
        adapter.toast(playRes.resultMessage || "매크로 실행 완료");
        return { statusHandled: false };
      } else if (playRes.status === "stopped_before_pay") {
        adapter.toast("결제/민감 액션 직전에서 안전 정지했습니다.");
        if (panel) {
          panel.setStatus("결제 직전 정지", "warning");
        }
        return { statusHandled: true };
      } else {
        adapter.toast("매크로 종료: " + (playRes.reason || playRes.status));
        if (panel) {
          panel.setStatus("종료: " + (playRes.status || "실패"), "warning");
        }
        return { statusHandled: true };
      }
    });
  }

  function shutdownService() {
    stopCurrentTask("service_shutdown");
    if (panel) {
      panel.destroy();
    }
    logger.info("floating_service_stopped");
    const myEng = adapter.myEngine();
    if (myEng && typeof myEng.forceStop === "function") {
      myEng.forceStop();
    }
  }

  function start() {
    if (isAnotherServiceRunning(adapter)) {
      adapter.broadcastEmit(BROADCAST_EVENTS.SHOW, { source: "duplicate_launch" });
      adapter.toast("플로팅 서비스가 이미 실행 중입니다.");
      return false;
    }

    panel = floatingPanelModule.createFloatingPanel({
      adapter: adapter,
      onStop: function () {
        stopCurrentTask("floating_stop_button");
      },
      onDump: function () {
        runScreenDump();
      },
      onCommand: function (cmdText) {
        handleCommand(cmdText);
      }
    });

    panel.show();
    panel.setStatus("대기 중", "idle");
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

    adapter.broadcastOn(BROADCAST_EVENTS.RELOAD_CONFIG, function () {
      currentConfig = settingsStore.getConfig();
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
    return true;
  }

  return {
    start: start,
    stopCurrentTask: stopCurrentTask,
    runInWorker: runInWorker,
    runScreenDump: runScreenDump,
    runSavedMacro: runSavedMacro,
    shutdownService: shutdownService
  };
}

function shouldAutoStartAsStandaloneEngine() {
  if (!autojsAdapterModule.isAutoJsRuntime()) {
    return false;
  }
  const adapter = autojsAdapterModule.createAutoJsAdapter();
  const source = getEngineSourcePath(adapter.myEngine());
  return source.indexOf("floating_service.js") !== -1;
}

if (shouldAutoStartAsStandaloneEngine()) {
  const runtimeAdapter = autojsAdapterModule.createAutoJsAdapter();
  const controller = createFloatingServiceController(runtimeAdapter);
  controller.start();
}

module.exports = {
  SERVICE_SCRIPT_NAME: SERVICE_SCRIPT_NAME,
  BROADCAST_EVENTS: BROADCAST_EVENTS,
  isAnotherServiceRunning: isAnotherServiceRunning,
  createFloatingServiceController: createFloatingServiceController
};
