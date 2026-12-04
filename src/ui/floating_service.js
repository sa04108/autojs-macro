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
const userInputMonitorModule = requireProjectModule(
  "../safety/user_input_monitor",
  "./src/safety/user_input_monitor"
);
const uiDumperModule = requireProjectModule("../perception/ui_dumper", "./src/perception/ui_dumper");
const visionCaptureModule = requireProjectModule("../perception/vision_capture", "./src/perception/vision_capture");
const geminiClientModule = requireProjectModule("../ai/gemini_client", "./src/ai/gemini_client");
const macroCompilerModule = requireProjectModule("../core/macro_compiler", "./src/core/macro_compiler");
const macroPlayerModule = requireProjectModule("../core/macro_player", "./src/core/macro_player");
const macroRepoModule = requireProjectModule("../store/macro_repo", "./src/store/macro_repo");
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
  let currentConfig = settingsStore.getConfig();
  const logger = loggerModule.createLogger(adapter, {
    logDir: currentConfig.logDir || "logs",
    filePrefix: "floating_service"
  });

  let activeToken = null;
  let activeWorker = null;
  let activeInputMonitor = null;
  let activeTouchWatcher = null;
  let panel = null;
  let recordedCompilableCount = 0;
  let appendTargetMacroId = "";

  const demoRecorder = demoRecorderModule.createDemoRecorder({
    adapter: adapter,
    maskPii: currentConfig.piiMaskingEnabled,
    getPlateExcludeRects: function () {
      if (panel && typeof panel.getWindowBounds === "function") {
        const rect = panel.getWindowBounds({ padDp: 8 });
        if (rect) {
          return [rect];
        }
      }
      return [];
    },
    onStepRecorded: function (step) {
      if (!step || !demoRecorderModule.isStepCompilable(step)) {
        if (panel && typeof panel.appendLog === "function" && step && step.value === demoRecorderModule.MASKED_PASSWORD_TOKEN) {
          panel.appendLog("[보안 제외] 비밀번호 입력은 매크로 단계에 기록하지 않습니다.");
        }
        return;
      }
      recordedCompilableCount += 1;
      if (panel && typeof panel.setRecordingState === "function") {
        panel.setRecordingState(true, recordedCompilableCount);
      }
      if (panel && typeof panel.appendLog === "function") {
        if (step.eventType === "screen_transition") {
          const nextHint =
            Array.isArray(step.nextScreenAnchors) && step.nextScreenAnchors.length > 0
              ? ` (→ ${step.nextScreenAnchors[0]})`
              : "";
          panel.appendLog(`[녹화 ${recordedCompilableCount}단계] 화면 전환${nextHint}`);
          return;
        }
        if (step.needsUiUpgrade) {
          const pt = Array.isArray(step.recordedPoint) ? `(${step.recordedPoint[0]},${step.recordedPoint[1]})` : "";
          panel.appendLog(
            `[녹화 ${recordedCompilableCount}단계] ${step.eventType} ${pt} (좌표 · 실행 시 AI 보완)`
          );
          return;
        }
        const snap = step.targetSnapshot || {};
        const label = snap.text || snap.desc || snap.id || snap.className || step.packageName || "";
        const valInfo = step.value ? ` 값="${step.value}"` : "";
        panel.appendLog(`[녹화 ${recordedCompilableCount}단계] ${step.eventType}${label ? ` "${label}"` : ""}${valInfo}`);
      }
    },
    onEventDiagnostic: function (diag) {
      if (!diag || !panel || typeof panel.appendLog !== "function") {
        return;
      }
      if (diag.reason === "empty_selector") {
        const srcText = diag.hasSource ? "있음" : "없음";
        const clsText = diag.className || "-";
        panel.appendLog(
          `[녹화 누락] ${diag.kind || "EVENT"} 대상 식별 불가 (source=${srcText}, class=${clsText})`
        );
      } else if (diag.reason === "transition_without_click") {
        const nextText = diag.nextAnchor ? ` (→ ${diag.nextAnchor})` : "";
        panel.appendLog(`[녹화 참고] 클릭 이벤트 없이 화면 전환됨${nextText}`);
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
        skipPermissions: Boolean(currentConfig.skipPermissions),
        decisionModel: currentConfig.decisionModel
      });
    }
    if (typeof panel.setMacros === "function") {
      panel.setMacros(macroRepo.list());
    }
  }

  function stopActiveInputWatcher() {
    if (activeInputMonitor) {
      try {
        activeInputMonitor.disarm();
      } catch (err) {
        // Ignore disarm error
      }
      activeInputMonitor = null;
    }
    if (activeTouchWatcher) {
      if (typeof adapter.stopOutsideTouchWatcher === "function") {
        try {
          adapter.stopOutsideTouchWatcher(activeTouchWatcher);
        } catch (err2) {
          // Ignore watcher stop error
        }
      }
      activeTouchWatcher = null;
    }
  }

  function startUserInputGuard(token) {
    stopActiveInputWatcher();
    if (
      currentConfig.pauseOnUserInput === false ||
      typeof adapter.startOutsideTouchWatcher !== "function"
    ) {
      return adapter;
    }
    const monitor = userInputMonitorModule.createUserInputMonitor({
      now: function () {
        return adapter.now();
      },
      onUserInput: function () {
        if (activeToken === token && !token.isCancelled()) {
          pauseCurrentTask("user_input");
        }
      }
    });
    monitor.arm();
    const watcher = adapter.startOutsideTouchWatcher(function (evt) {
      const ownWindow = userInputMonitorModule.isOwnWindowTouch(evt && evt.x, evt && evt.y);
      monitor.handleTouch({
        x: evt && evt.x,
        y: evt && evt.y,
        at: evt && evt.at,
        ownWindow: ownWindow
      });
    });
    if (!watcher) {
      monitor.disarm();
      return adapter;
    }
    activeInputMonitor = monitor;
    activeTouchWatcher = watcher;
    return userInputMonitorModule.wrapAdapterWithSelfActions(adapter, monitor);
  }

  function pauseCurrentTask(reason) {
    const pauseReason = reason || "user_input";
    if (!activeToken || activeToken.isCancelled() || typeof activeToken.pause !== "function") {
      return false;
    }
    if (!activeToken.pause(pauseReason)) {
      return false;
    }
    if (activeInputMonitor) {
      activeInputMonitor.disarm();
    }
    if (panel) {
      if (typeof panel.setPausedState === "function") {
        panel.setPausedState(true, pauseReason);
      }
      if (typeof panel.appendLog === "function") {
        const timeTag = floatingDragModule.formatClockTime(adapter.now());
        panel.appendLog(
          `[${timeTag}] [일시중지] ${
            pauseReason === "user_input"
              ? "사용자 입력 감지로 일시중지했습니다"
              : pauseReason
          }`
        );
      }
    }
    if (pauseReason === "user_input") {
      adapter.toast("사용자 입력 감지로 일시중지되었습니다. [재개]를 눌러 계속하세요.");
    }
    logger.info("task_paused", { reason: pauseReason });
    return true;
  }

  function resumeCurrentTask() {
    if (
      !activeToken ||
      activeToken.isCancelled() ||
      typeof activeToken.isPaused !== "function" ||
      !activeToken.isPaused()
    ) {
      return false;
    }
    if (activeInputMonitor) {
      activeInputMonitor.arm();
    }
    activeToken.resume();
    if (panel) {
      if (typeof panel.setPausedState === "function") {
        panel.setPausedState(false);
      }
      if (typeof panel.appendLog === "function") {
        const timeTag = floatingDragModule.formatClockTime(adapter.now());
        panel.appendLog(`[${timeTag}] [재개] 작업을 계속 진행합니다`);
      }
    }
    logger.info("task_resumed");
    return true;
  }

  function stopCurrentTask(reason) {
    const cancelReason = reason || "user_stop";
    const isSilentCancel =
      cancelReason === "service_shutdown" || cancelReason.indexOf("superseded_by_") === 0;
    const isPanelRunning = Boolean(
      panel && typeof panel.getState === "function" && panel.getState().mode === "running"
    );

    stopActiveInputWatcher();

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

  function runInWorker(taskName, taskFn, workerOpts) {
    const wOpts = workerOpts && typeof workerOpts === "object" ? workerOpts : {};
    if (activeToken && !activeToken.isCancelled()) {
      stopCurrentTask("superseded_by_" + taskName);
    }

    const token = guardrailsModule.createCancellationToken();
    activeToken = token;
    const taskAdapter = wOpts.watchUserInput ? startUserInputGuard(token) : adapter;

    if (panel) {
      if (typeof panel.setPausedState === "function") {
        panel.setPausedState(false);
      }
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
        const taskResult = taskFn(token, taskAdapter);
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
          stopActiveInputWatcher();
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

    runInWorker(
      "매크로 재생",
      function (token, taskAdapter) {
        const execAdapter = taskAdapter || adapter;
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
                  model: currentConfig.decisionModel,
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

        let activeMacro = macro;
        let autoUpgradedCount = 0;
        let autoUpgradesPersisted = false;
        const collectedAutoUpgradePatches = [];
        const seenAutoUpgradeStep = {};

        function collectAutoUpgradePatch(patch) {
          if (!patch || typeof patch !== "object" || typeof patch.stepIndex !== "number") {
            return;
          }
          if (seenAutoUpgradeStep[patch.stepIndex]) {
            return;
          }
          seenAutoUpgradeStep[patch.stepIndex] = true;
          collectedAutoUpgradePatches.push(patch);
        }

        function persistAutoUpgradePatches(extraPatches) {
          if (autoUpgradesPersisted) {
            return autoUpgradedCount;
          }
          if (Array.isArray(extraPatches)) {
            for (let k = 0; k < extraPatches.length; k += 1) {
              collectAutoUpgradePatch(extraPatches[k]);
            }
          }
          autoUpgradesPersisted = true;
          if (collectedAutoUpgradePatches.length === 0) {
            return 0;
          }
          try {
            const upgraded = macroPlayerModule.applyHealPatchesToMacro(
              activeMacro,
              collectedAutoUpgradePatches,
              adapter.now()
            );
            if (upgraded && upgraded.ok && upgraded.macro) {
              macroRepo.save(upgraded.macro);
              activeMacro = upgraded.macro;
              autoUpgradedCount = upgraded.appliedCount;
              if (panel && typeof panel.setMacros === "function") {
                panel.setMacros(macroRepo.list());
              }
              if (panel && typeof panel.appendLog === "function") {
                panel.appendLog(
                  `[매크로 자동 보완] "${upgraded.macro.name}"의 ${autoUpgradedCount}개 원시 터치 단계를 UI 요소로 자동 보완 저장했습니다.`
                );
              }
              logger.info("macro_auto_upgraded", {
                macroId: upgraded.macro.id,
                upgradedCount: autoUpgradedCount
              });
            }
          } catch (upgradeSaveErr) {
            logger.warn("macro_auto_upgrade_save_failed", {
              macroId: activeMacro && activeMacro.id,
              reason: (upgradeSaveErr && upgradeSaveErr.message) || String(upgradeSaveErr)
            });
          }
          return autoUpgradedCount;
        }

        let playRes = null;
        try {
          playRes = macroPlayerModule.playMacro({
            macro: macro,
            paramValues: paramValues || {},
            adapter: execAdapter,
            geminiClient: geminiClient,
            visionCapture: visionCapture,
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
            onAutoUpgradePatch: function (patch) {
              collectAutoUpgradePatch(patch);
              if (panel && typeof panel.appendLog === "function" && patch && patch.step) {
                const stepNo = (typeof patch.stepIndex === "number" ? patch.stepIndex : 0) + 1;
                const descLabel = floatingDragModule.formatActionShort(patch.step);
                panel.appendLog(
                  `[매크로 자동 보완] ${stepNo}단계 UI 인식 완료 → ${descLabel}`
                );
              }
            },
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
        } finally {
          persistAutoUpgradePatches(playRes && playRes.autoUpgradePatches);
        }

        if (playRes.ok) {
          if (activeInputMonitor && typeof activeInputMonitor.disarm === "function") {
            try {
              activeInputMonitor.disarm();
            } catch (disarmErr) {
              // Ignore disarm errors
            }
          }
          adapter.toast(playRes.resultMessage || "매크로 실행 완료");
          if (panel && typeof panel.appendLog === "function") {
            panel.appendLog(`[매크로 완료] ${macro.name || macro.id}`);
          }
          let appliedPatchCount = autoUpgradedCount;
          if (
            Array.isArray(playRes.healPatches) &&
            playRes.healPatches.length > 0 &&
            confirmDialog &&
            typeof confirmDialog.requestSensitiveApproval === "function"
          ) {
            const approval = confirmDialog.requestSensitiveApproval({
              title: "복구 동작 매크로에 반영",
              summaryMessage: macroPlayerModule.formatHealPatchSummary(playRes.healPatches),
              positiveText: "매크로에 반영",
              negativeText: "이번만 사용",
              stopBeforePay: false,
              token: token
            });
            if (approval && approval.approved) {
              const patched = macroPlayerModule.applyHealPatchesToMacro(
                activeMacro,
                playRes.healPatches,
                adapter.now()
              );
              if (patched && patched.ok && patched.macro) {
                macroRepo.save(patched.macro);
                appliedPatchCount += patched.appliedCount;
                if (panel && typeof panel.setMacros === "function") {
                  panel.setMacros(macroRepo.list());
                }
                adapter.toast(`복구 동작 ${patched.appliedCount}개를 매크로에 반영했습니다.`);
                if (panel && typeof panel.appendLog === "function") {
                  panel.appendLog(
                    `[매크로 보완] "${patched.macro.name}"에 ${patched.appliedCount}개 복구 동작 반영 (총 ${patched.macro.steps.length}단계)`
                  );
                }
              }
            } else if (panel && typeof panel.appendLog === "function") {
              panel.appendLog("[매크로 보완 건너뜀] 복구 동작을 이번 실행에만 적용했습니다.");
            }
          }
          return {
            statusHandled: false,
            title: appliedPatchCount > 0 ? "매크로 완료 · 보완 저장됨" : "매크로 실행 완료",
            subtitle:
              appliedPatchCount > 0
                ? `${macro.name || macro.id} (+${appliedPatchCount}개 UI 보완 반영)`
                : playRes.resultMessage || macro.name || "완료"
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
                subtitle:
                  autoUpgradedCount > 0
                    ? `화면 내용을 직접 확인해 주세요 (+${autoUpgradedCount}개 UI 보완 저장됨)`
                    : "화면 내용을 직접 확인 후 진행해 주세요",
                autoDismissMs: 0
              });
            } else {
              panel.setStatus("결제 직전 정지", "warning");
            }
          }
          return { statusHandled: true };
        } else {
          const failReason = playRes.reason || playRes.status || "실패";
          adapter.toast("매크로 종료: " + failReason);
          if (panel) {
            if (typeof panel.appendLog === "function") {
              panel.appendLog(`[매크로 종료] ${failReason}`);
            }
            if (typeof panel.showResult === "function") {
              panel.showResult({
                type: "error",
                title: "매크로 실행 종료",
                subtitle:
                  autoUpgradedCount > 0
                    ? `${failReason} (+${autoUpgradedCount}개 UI 보완 저장됨)`
                    : failReason,
                autoDismissMs: 0
              });
            } else {
              panel.setStatus("종료: " + failReason, "warning");
            }
          }
          return { statusHandled: true };
        }
      },
      { watchUserInput: true }
    );
  }

  const sharedDemoDialog =
    typeof injected.createConfirmDialog === "function"
      ? injected.createConfirmDialog(adapter)
      : confirmDialogModule.createConfirmDialog({ adapter: adapter });

  function buildDefaultMacroTitle(demo) {
    const pkg = (demo && demo.targetPackage) ? String(demo.targetPackage).trim() : "";
    if (pkg) {
      const parts = pkg.split(".");
      const shortName = parts[parts.length - 1] || pkg;
      return `${shortName} 매크로`.slice(0, 40);
    }
    return "저장된 매크로";
  }

  function startDemoRecording(startOpts) {
    const opts = startOpts || {};
    if (demoRecorder.isRecording()) {
      adapter.toast("이미 녹화 중입니다.");
      return { ok: false, reason: "already_recording" };
    }
    if (!adapter.hasAccessibility()) {
      adapter.toast("접근성 서비스가 비활성화되어 있습니다.");
      refreshPanelContext();
      return { ok: false, reason: "no_accessibility" };
    }

    stopCurrentTask("superseded_by_recording");
    appendTargetMacroId = opts.appendTargetMacroId ? String(opts.appendTargetMacroId) : "";

    if (panel && typeof panel.setMode === "function") {
      panel.setMode("dock");
    }

    const startRes = demoRecorder.start();
    if (startRes.ok) {
      recordedCompilableCount = 0;
      if (panel && typeof panel.setRecordingState === "function") {
        panel.setRecordingState(true, 0);
      }
      logger.info("recording_started", {
        initialPackage: startRes.initialPackage || "",
        listenerAttached: Boolean(startRes.listenerAttached),
        appendTargetMacroId: appendTargetMacroId || ""
      });
      if (startRes.listenerAttached === false) {
        adapter.toast("접근성 이벤트 리스너 연결에 실패했습니다. AutoJs6 접근성 서비스를 다시 켜주세요.");
      } else if (appendTargetMacroId) {
        adapter.toast("이어서 녹화를 시작했습니다. 대상 앱에서 조작하면 기존 매크로 뒤에 추가됩니다.");
      } else {
        adapter.toast("녹화를 시작했습니다. 대상 앱에서 조작하면 ● 숫자가 올라갑니다.");
      }
    } else {
      appendTargetMacroId = "";
    }
    return startRes;
  }

  function compileAndSaveMacroFromRecording(demo, title, existingMacroId) {
    const trace = demoRecorderModule.demoToCompilerTrace(demo);
    if (!trace || trace.length === 0) {
      return { saved: false, macro: null, error: "empty_trace" };
    }
    const compiled = macroCompilerModule.compileTraceToMacro({
      id: existingMacroId || undefined,
      trace: trace,
      name: String(title || "").trim().slice(0, 40) || buildDefaultMacroTitle(demo),
      targetPackage: demo.targetPackage,
      now: adapter.now()
    });
    macroRepo.save(compiled);
    logger.info("macro_saved_from_recording", {
      macroId: compiled.id,
      steps: compiled.steps.length,
      targetPackage: compiled.targetPackage
    });
    if (panel && typeof panel.setMacros === "function") {
      panel.setMacros(macroRepo.list());
    }
    return {
      saved: true,
      macro: compiled,
      error: ""
    };
  }

  function appendRecordedStepsToMacro(demo, targetMacroId) {
    const existing = macroRepo.get(String(targetMacroId || ""));
    if (!existing || !Array.isArray(existing.steps)) {
      return { saved: false, macro: null, addedCount: 0, error: "macro_not_found" };
    }
    const trace = demoRecorderModule.demoToCompilerTrace(demo, { autoLaunchApp: false });
    if (!trace || trace.length === 0) {
      return { saved: false, macro: null, addedCount: 0, error: "empty_trace" };
    }
    const compiledAppend = macroCompilerModule.compileTraceToMacro({
      trace: trace,
      name: existing.name || "매크로",
      targetPackage: existing.targetPackage || demo.targetPackage,
      now: adapter.now()
    });
    const addedSteps = Array.isArray(compiledAppend.steps) ? compiledAppend.steps : [];
    if (addedSteps.length === 0) {
      return { saved: false, macro: null, addedCount: 0, error: "empty_steps" };
    }
    const updated = JSON.parse(JSON.stringify(existing));
    for (let i = 0; i < addedSteps.length; i += 1) {
      updated.steps.push(addedSteps[i]);
    }
    updated.updatedAt = new Date(adapter.now()).toISOString();
    macroRepo.save(updated);
    logger.info("macro_steps_appended", {
      macroId: updated.id,
      addedSteps: addedSteps.length,
      totalSteps: updated.steps.length
    });
    if (panel && typeof panel.setMacros === "function") {
      panel.setMacros(macroRepo.list());
    }
    return {
      saved: true,
      macro: updated,
      addedCount: addedSteps.length,
      error: ""
    };
  }

  function stopDemoRecording(stopOpts) {
    if (!demoRecorder.isRecording()) {
      return { ok: false, reason: "not_recording" };
    }

    const targetAppendId = appendTargetMacroId;
    appendTargetMacroId = "";

    const recRes = demoRecorder.stop();
    recordedCompilableCount = 0;
    if (panel && typeof panel.setRecordingState === "function") {
      panel.setRecordingState(false, 0);
    }

    if (!recRes.ok || recRes.stepCount === 0) {
      adapter.toast("녹화된 동작이 없어 저장하지 않았습니다.");
      if (panel && typeof panel.setStatus === "function") {
        panel.setStatus("대기 중", "idle");
      }
      return { ok: false, reason: "empty_recording", stepCount: 0 };
    }

    const demo = recRes.demonstration;

    if (targetAppendId) {
      let appendRes = null;
      try {
        appendRes = appendRecordedStepsToMacro(demo, targetAppendId);
      } catch (appendErr) {
        const appendErrMsg = (appendErr && appendErr.message) || String(appendErr);
        logger.warn("macro_append_failed", { macroId: targetAppendId, reason: appendErrMsg });
        adapter.toast("이어서 녹화 저장 실패: " + appendErrMsg);
        return { ok: false, reason: "append_failed", error: appendErrMsg };
      }
      if (!appendRes || !appendRes.saved || !appendRes.macro) {
        adapter.toast("추가할 수 있는 매크로 단계가 없어 저장하지 않았습니다.");
        return { ok: false, reason: (appendRes && appendRes.error) || "empty_macro", stepCount: 0 };
      }
      if (panel && typeof panel.appendLog === "function") {
        panel.appendLog(
          `[이어서 녹화] "${appendRes.macro.name}"에 ${appendRes.addedCount}개 단계 추가 (총 ${appendRes.macro.steps.length}단계)`
        );
      }
      adapter.toast(`"${appendRes.macro.name}"에 ${appendRes.addedCount}개 단계를 추가했습니다.`);
      if (panel && typeof panel.setMode === "function") {
        panel.setMode("panel");
      }
      return {
        ok: true,
        appended: true,
        addedCount: appendRes.addedCount,
        stepCount: appendRes.macro.steps.length,
        macroId: appendRes.macro.id
      };
    }

    const defaultTitle = buildDefaultMacroTitle(demo);

    // Pre-save macro immediately so cancelling/closing dialog never loses the recording
    let savedMacro = null;
    try {
      const preRes = compileAndSaveMacroFromRecording(demo, defaultTitle, "");
      if (preRes.saved) {
        savedMacro = preRes.macro;
      }
    } catch (preSaveErr) {
      const preErrMsg = (preSaveErr && preSaveErr.message) || String(preSaveErr);
      logger.warn("macro_presave_failed", { reason: preErrMsg });
      if (panel && typeof panel.appendLog === "function") {
        panel.appendLog(`[매크로 저장 실패] ${preErrMsg}`);
      }
      adapter.toast("매크로 저장 실패: " + preErrMsg);
      return { ok: false, reason: "compile_failed", error: preErrMsg };
    }

    if (!savedMacro) {
      adapter.toast("실행 가능한 매크로 단계가 없어 저장하지 않았습니다.");
      return { ok: false, reason: "empty_macro", stepCount: 0 };
    }

    const sOpts = stopOpts || {};
    runInWorker("매크로 저장", function (token) {
      token.throwIfCancelled();

      let finalTitle = savedMacro.name;
      if (sOpts.skipPrompt !== true && sharedDemoDialog && typeof sharedDemoDialog.requestUserInput === "function") {
        const inputRes = sharedDemoDialog.requestUserInput({
          title: "매크로 저장",
          promptMessage: "저장할 매크로 이름을 확인하거나 수정해 주세요.",
          positiveText: "저장",
          negativeText: "기본 이름으로 저장",
          useFormDialog: true,
          fields: [
            { name: "title", label: "매크로 이름", default: finalTitle }
          ],
          token: token
        });
        if (inputRes && inputRes.submitted && inputRes.values && typeof inputRes.values.title === "string") {
          const nextTitle = inputRes.values.title.trim().slice(0, 40);
          if (nextTitle && nextTitle !== finalTitle) {
            finalTitle = nextTitle;
            const upd = compileAndSaveMacroFromRecording(demo, finalTitle, savedMacro.id);
            if (upd.saved && upd.macro) {
              savedMacro = upd.macro;
            }
          }
        }
      }

      if (panel && typeof panel.appendLog === "function") {
        panel.appendLog(`[매크로 저장] "${savedMacro.name}" (${savedMacro.steps.length}단계)`);
      }

      adapter.toast(`매크로 저장 완료: "${savedMacro.name}"`);
      if (panel && typeof panel.showResult === "function") {
        panel.showResult({
          type: "success",
          title: "매크로 저장 완료",
          subtitle: `${savedMacro.name} (${savedMacro.steps.length}단계)`,
          actionTab: "macro",
          actionLabel: "매크로",
          autoDismissMs: 3500
        });
        return { statusHandled: true };
      }
      return { statusHandled: false };
    });

    return { ok: true, stepCount: recRes.stepCount, macroId: savedMacro.id };
  }

  function toggleDemoRecording() {
    if (demoRecorder.isRecording()) {
      return stopDemoRecording();
    }
    return startDemoRecording();
  }

  function toggleAppendRecording(macroId) {
    if (demoRecorder.isRecording()) {
      return stopDemoRecording();
    }
    const target = macroRepo.get(String(macroId || ""));
    if (!target) {
      adapter.toast("이어서 녹화할 매크로를 찾을 수 없습니다.");
      return { ok: false, reason: "macro_not_found" };
    }
    return startDemoRecording({ appendTargetMacroId: String(target.id) });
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
      onModeChange: function (nextMode) {
        if (demoRecorder.isRecording() && typeof demoRecorder.setPlateActive === "function") {
          demoRecorder.setPlateActive(nextMode === "dock");
        }
      },
      onStop: function () {
        if (demoRecorder.isRecording()) {
          stopDemoRecording();
          return true;
        }
        return stopCurrentTask("floating_stop_button");
      },
      onResume: function () {
        return resumeCurrentTask();
      },
      onDump: function () {
        runScreenDump();
      },
      onToggleRecord: function () {
        toggleDemoRecording();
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
      onUpdateMacro: function (updatedMacro) {
        if (!updatedMacro || typeof updatedMacro !== "object" || !updatedMacro.id) {
          return false;
        }
        try {
          macroRepo.save(updatedMacro);
          if (panel && typeof panel.setMacros === "function") {
            panel.setMacros(macroRepo.list());
          }
          logger.info("macro_updated", {
            macroId: updatedMacro.id,
            steps: Array.isArray(updatedMacro.steps) ? updatedMacro.steps.length : 0
          });
          adapter.toast("매크로 설정을 저장했습니다.");
          return true;
        } catch (updateErr) {
          const errMsg = (updateErr && updateErr.message) || String(updateErr);
          logger.warn("macro_update_failed", { macroId: updatedMacro.id, reason: errMsg });
          adapter.toast("매크로 저장 실패: " + errMsg);
          return false;
        }
      },
      onRenameMacro: function (macroId) {
        const target = macroRepo.get(String(macroId || ""));
        if (!target) {
          adapter.toast("매크로를 찾을 수 없습니다.");
          return;
        }
        runInWorker("매크로 이름 변경", function (token) {
          token.throwIfCancelled();
          if (!sharedDemoDialog || typeof sharedDemoDialog.requestUserInput !== "function") {
            return { statusHandled: true };
          }
          const res = sharedDemoDialog.requestUserInput({
            title: "매크로 이름 변경",
            promptMessage: "새 매크로 이름을 입력해 주세요.",
            positiveText: "저장",
            negativeText: "취소",
            useFormDialog: true,
            fields: [{ name: "title", label: "매크로 이름", default: String(target.name || "") }],
            token: token
          });
          if (res && res.submitted && res.values && typeof res.values.title === "string") {
            const nextTitle = res.values.title.trim().slice(0, 40);
            if (nextTitle && nextTitle !== target.name) {
              const updated = JSON.parse(JSON.stringify(target));
              updated.name = nextTitle;
              updated.updatedAt = new Date(adapter.now()).toISOString();
              macroRepo.save(updated);
              if (panel && typeof panel.setMacros === "function") {
                panel.setMacros(macroRepo.list());
              }
              adapter.toast(`매크로 이름을 "${nextTitle}"(으)로 변경했습니다.`);
            }
          }
          if (panel && typeof panel.setMode === "function") {
            panel.setMode("panel");
          }
          return { statusHandled: true };
        });
      },
      onDuplicateMacro: function (macroId) {
        try {
          const cloned = macroRepo.duplicate(String(macroId || ""));
          if (!cloned) {
            adapter.toast("복제할 매크로를 찾을 수 없습니다.");
            return null;
          }
          if (panel && typeof panel.setMacros === "function") {
            panel.setMacros(macroRepo.list());
          }
          if (panel && typeof panel.openMacroEditor === "function") {
            panel.openMacroEditor(cloned.id);
          }
          logger.info("macro_duplicated", {
            sourceId: String(macroId || ""),
            duplicatedId: cloned.id,
            name: cloned.name
          });
          adapter.toast(`매크로를 복제했습니다: "${cloned.name}"`);
          return cloned;
        } catch (dupErr) {
          const errMsg = (dupErr && dupErr.message) || String(dupErr);
          logger.warn("macro_duplicate_failed", { macroId: String(macroId || ""), reason: errMsg });
          adapter.toast("매크로 복제 실패: " + errMsg);
          return null;
        }
      },
      onEditStepValue: function (macroId, stepIndex) {
        const target = macroRepo.get(String(macroId || ""));
        const idx = Number(stepIndex);
        if (!target || !Array.isArray(target.steps) || isNaN(idx) || idx < 0 || idx >= target.steps.length) {
          adapter.toast("편집할 단계를 찾을 수 없습니다.");
          return;
        }
        const step = target.steps[idx];
        if (!step || step.type !== "input") {
          return;
        }
        runInWorker("입력값 수정", function (token) {
          token.throwIfCancelled();
          if (!sharedDemoDialog || typeof sharedDemoDialog.requestUserInput !== "function") {
            return { statusHandled: true };
          }
          const res = sharedDemoDialog.requestUserInput({
            title: `${idx + 1}단계 입력값 수정`,
            promptMessage: "이 단계에서 입력할 텍스트를 수정해 주세요.",
            positiveText: "저장",
            negativeText: "취소",
            useFormDialog: true,
            fields: [
              {
                name: "value",
                label: "입력값",
                default: step.value !== undefined && step.value !== null ? String(step.value) : ""
              }
            ],
            token: token
          });
          if (res && res.submitted && res.values && typeof res.values.value === "string") {
            const updated = JSON.parse(JSON.stringify(target));
            updated.steps[idx].value = res.values.value;
            updated.updatedAt = new Date(adapter.now()).toISOString();
            macroRepo.save(updated);
            if (panel && typeof panel.setMacros === "function") {
              panel.setMacros(macroRepo.list());
            }
            adapter.toast(`${idx + 1}단계 입력값을 저장했습니다.`);
          }
          if (panel && typeof panel.setMode === "function") {
            panel.setMode("panel");
          }
          return { statusHandled: true };
        });
      },
      onAppendRecord: function (macroId) {
        toggleAppendRecording(macroId);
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
        if (panel && typeof panel.setMacros === "function") {
          panel.setMacros(macroRepo.list());
        }
      },
      onMacroTabOpen: function () {
        if (panel && typeof panel.setMacros === "function") {
          panel.setMacros(macroRepo.list());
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

    adapter.broadcastOn(BROADCAST_EVENTS.RELOAD_CONFIG, function () {
      refreshPanelContext();
      logger.info("config_reloaded", {
        decisionModel: currentConfig.decisionModel,
        maxHealAttempts: currentConfig.maxHealAttempts,
        piiMaskingEnabled: currentConfig.piiMaskingEnabled,
        stopBeforePay: currentConfig.stopBeforePay,
        skipPermissions: currentConfig.skipPermissions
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
    pauseCurrentTask: pauseCurrentTask,
    resumeCurrentTask: resumeCurrentTask,
    stopCurrentTask: stopCurrentTask,
    runInWorker: runInWorker,
    runScreenDump: runScreenDump,
    runSavedMacro: runSavedMacro,
    startDemoRecording: startDemoRecording,
    stopDemoRecording: stopDemoRecording,
    toggleDemoRecording: toggleDemoRecording,
    toggleAppendRecording: toggleAppendRecording,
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
