"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const {
  SERVICE_SCRIPT_NAME,
  LEGACY_SERVICE_SCRIPT_NAME,
  BROADCAST_EVENTS,
  isServiceEngineSource,
  isDirectSubmoduleEngineSource,
  isAnotherServiceRunning,
  isFloatingServiceRunning,
  resolveServiceScriptPath,
  createFloatingServiceController
} = require("../src/ui/floating_service");

test("isAnotherServiceRunning handles reference equality, equals(), getId(), and id", () => {
  // 1. Same reference (no id/getId) -> NOT another service
  const selfRef = {
    getSource: () => "/sdcard/scripts/src/ui/floating_service.js"
  };
  const adapterRef = createAutoJsAdapter({
    myEngine: () => selfRef,
    getRunningEngines: () => [selfRef]
  });
  assert.equal(isAnotherServiceRunning(adapterRef), false);

  // 2. Java-style equals() returning true -> NOT another service
  const selfEquals = {
    getSource: () => "src/ui/floating_service.js",
    equals: () => true
  };
  const wrapperCopy = {
    getSource: () => "src/ui/floating_service.js",
    equals: (other) => other === selfEquals
  };
  const adapterEquals = createAutoJsAdapter({
    myEngine: () => selfEquals,
    getRunningEngines: () => [wrapperCopy]
  });
  assert.equal(isAnotherServiceRunning(adapterEquals), false);

  // 3. Matching getId() -> NOT another service; different getId() -> IS another service
  const selfByGetId = {
    getId: () => 42,
    getSource: () => "src/ui/floating_service.js"
  };
  const sameIdEngine = {
    getId: () => 42,
    getSource: () => "src/ui/floating_service.js"
  };
  const otherIdEngine = {
    getId: () => 99,
    getSource: () => "src/ui/floating_service.js"
  };

  assert.equal(
    isAnotherServiceRunning(
      createAutoJsAdapter({
        myEngine: () => selfByGetId,
        getRunningEngines: () => [sameIdEngine]
      })
    ),
    false
  );

  assert.equal(
    isAnotherServiceRunning(
      createAutoJsAdapter({
        myEngine: () => selfByGetId,
        getRunningEngines: () => [sameIdEngine, otherIdEngine]
      })
    ),
    true
  );
});

test("createFloatingServiceController prevents duplicate start and emits SHOW broadcast", () => {
  const emitted = [];
  const adapter = createAutoJsAdapter({
    myEngine: () => ({ id: 1, getSource: () => "src/ui/floating_service.js" }),
    getRunningEngines: () => [
      { id: 1, getSource: () => "src/ui/floating_service.js" },
      { id: 2, getSource: () => "src/ui/floating_service.js" }
    ],
    broadcastEmit: (evt, payload) => {
      emitted.push({ evt, payload });
      return true;
    },
    toast: () => {}
  });

  const controller = createFloatingServiceController(adapter);
  const started = controller.start();

  assert.equal(started, false);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].evt, BROADCAST_EVENTS.SHOW);
});

test("runInWorker cancels previous task on supersede, normalizes InterruptedException, and avoids stale activeWorker", () => {
  const toasts = [];
  const interruptedThreads = [];
  const pendingRunners = [];

  const adapter = createAutoJsAdapter({
    toast: (msg) => toasts.push(msg),
    startThread: (fn) => {
      const fakeThread = {
        id: pendingRunners.length + 1,
        interrupt: () => interruptedThreads.push(fakeThread.id)
      };
      pendingRunners.push({ fn, thread: fakeThread });
      return fakeThread;
    },
    interruptThread: (th) => {
      if (th && typeof th.interrupt === "function") {
        th.interrupt();
        return true;
      }
      return false;
    }
  });

  const controller = createFloatingServiceController(adapter);

  // Start task 1 (async worker not executed yet)
  const token1 = controller.runInWorker("task1", (token) => {
    // Simulate Java InterruptedException thrown after cancel
    assert.equal(token.isCancelled(), true);
    throw new Error("java.lang.InterruptedException");
  });

  // Start task 2 -> should supersede & cancel task 1 and interrupt thread 1
  const token2 = controller.runInWorker("task2", () => {
    // Completes cleanly
  });

  assert.equal(token1.isCancelled(), true);
  assert.ok(interruptedThreads.includes(1));

  // Execute task 1's deferred body: InterruptedException with token1.isCancelled() must NOT trigger error toast
  pendingRunners[0].fn();
  assert.equal(toasts.length, 0);

  // Execute task 2
  pendingRunners[1].fn();
  assert.equal(token2.isCancelled(), false);

  // Verify synchronous worker completion does not leave stale activeWorker behind
  let syncInterrupted = 0;
  const syncAdapter = createAutoJsAdapter({
    startThread: (fn) => {
      fn();
      return {
        interrupt: () => {
          syncInterrupted += 1;
        }
      };
    },
    interruptThread: (th) => {
      if (th && typeof th.interrupt === "function") {
        th.interrupt();
      }
      return true;
    }
  });

  const syncController = createFloatingServiceController(syncAdapter);
  syncController.runInWorker("fast_sync_task", () => {});
  // Calling stopCurrentTask after fast_sync_task already finished must NOT interrupt the finished worker
  syncController.stopCurrentTask("after_finish");
  assert.equal(syncInterrupted, 0);
});

test("isServiceEngineSource and isDirectSubmoduleEngineSource distinguish root vs submodule vs unrelated scripts", () => {
  assert.equal(isServiceEngineSource("floating_service.js"), true);
  assert.equal(isServiceEngineSource("/sdcard/Scripts/autojs-macro/floating_service.js"), true);
  assert.equal(isServiceEngineSource("src/ui/floating_service.js"), true);
  assert.equal(isServiceEngineSource("C:\\Scripts\\src\\ui\\floating_service.js"), true);
  assert.equal(isServiceEngineSource("main.js"), false);
  assert.equal(isServiceEngineSource("my_floating_service.js"), false);

  assert.equal(isDirectSubmoduleEngineSource("src/ui/floating_service.js"), true);
  assert.equal(isDirectSubmoduleEngineSource("/sdcard/Scripts/src/ui/floating_service.js"), true);
  assert.equal(isDirectSubmoduleEngineSource("C:\\Scripts\\src\\ui\\floating_service.js"), true);
  assert.equal(isDirectSubmoduleEngineSource("floating_service.js"), false);
  assert.equal(isDirectSubmoduleEngineSource("/sdcard/Scripts/floating_service.js"), false);
});

test("isFloatingServiceRunning detects root or legacy service engine and ignores main.js", () => {
  const onlyMainAdapter = createAutoJsAdapter({
    getRunningEngines: () => [{ id: 1, getSource: () => "/sdcard/Scripts/main.js" }]
  });
  assert.equal(isFloatingServiceRunning(onlyMainAdapter), false);

  const rootRunningAdapter = createAutoJsAdapter({
    getRunningEngines: () => [
      { id: 1, getSource: () => "/sdcard/Scripts/main.js" },
      { id: 2, getSource: () => "/sdcard/Scripts/floating_service.js" }
    ]
  });
  assert.equal(isFloatingServiceRunning(rootRunningAdapter), true);

  const legacyRunningAdapter = createAutoJsAdapter({
    getRunningEngines: () => [{ id: 3, getSource: () => "src/ui/floating_service.js" }]
  });
  assert.equal(isFloatingServiceRunning(legacyRunningAdapter), true);
});

test("resolveServiceScriptPath prefers root entrypoint and falls back to legacy path only when root is missing in AutoJs runtime", () => {
  assert.equal(resolveServiceScriptPath(createAutoJsAdapter()), SERVICE_SCRIPT_NAME);

  const rootExistsAdapter = createAutoJsAdapter({
    isAutoJsRuntime: () => true,
    exists: (p) => p === SERVICE_SCRIPT_NAME || p === LEGACY_SERVICE_SCRIPT_NAME
  });
  assert.equal(resolveServiceScriptPath(rootExistsAdapter), SERVICE_SCRIPT_NAME);

  const legacyOnlyAdapter = createAutoJsAdapter({
    isAutoJsRuntime: () => true,
    exists: (p) => p === LEGACY_SERVICE_SCRIPT_NAME
  });
  assert.equal(resolveServiceScriptPath(legacyOnlyAdapter), LEGACY_SERVICE_SCRIPT_NAME);
});

test("createFloatingServiceController emits SERVICE_STARTED on start() and SERVICE_STOPPED before forceStop() on shutdownService()", () => {
  const eventsLog = [];
  const adapter = createAutoJsAdapter({
    myEngine: () => ({
      id: 10,
      getSource: () => "/sdcard/Scripts/floating_service.js",
      forceStop: () => {
        eventsLog.push("forceStop");
      }
    }),
    getRunningEngines: () => [{ id: 10, getSource: () => "/sdcard/Scripts/floating_service.js" }],
    keepAlive: () => null,
    broadcastOn: () => true,
    broadcastEmit: (evt) => {
      eventsLog.push(evt);
      return true;
    },
    toast: () => {}
  });

  const controller = createFloatingServiceController(adapter);
  const started = controller.start();
  assert.equal(started, true);
  assert.ok(eventsLog.includes(BROADCAST_EVENTS.SERVICE_STARTED));

  controller.shutdownService();
  const stoppedIdx = eventsLog.indexOf(BROADCAST_EVENTS.SERVICE_STOPPED);
  const forceStopIdx = eventsLog.indexOf("forceStop");
  assert.ok(stoppedIdx !== -1);
  assert.ok(forceStopIdx > stoppedIdx);
});

test("autojs_adapter execScriptFile resolves script path with cwd and broadcastOff removes listener", () => {
  const prevEngines = Object.getOwnPropertyDescriptor(globalThis, "engines");
  const prevFiles = Object.getOwnPropertyDescriptor(globalThis, "files");
  const prevEvents = Object.getOwnPropertyDescriptor(globalThis, "events");

  const execCalls = [];
  const removedListeners = [];
  const handler = () => {};

  try {
    globalThis.engines = {
      myEngine: () => ({ cwd: () => "/sdcard/Scripts/autojs-macro" }),
      execScriptFile: (scriptPath, config) => {
        execCalls.push({ scriptPath, config });
        return { id: 77 };
      }
    };
    globalThis.files = {
      cwd: () => "/sdcard/Scripts/autojs-macro",
      join: (dir, rel) => dir + "/" + rel,
      exists: (target) => target === "/sdcard/Scripts/autojs-macro/floating_service.js"
    };
    globalThis.events = {
      broadcast: {
        on: () => {},
        removeListener: (evt, fn) => {
          removedListeners.push({ evt, fn });
        }
      }
    };

    const adapter = createAutoJsAdapter();
    const res = adapter.execScriptFile("floating_service.js");
    assert.deepEqual(res, { id: 77 });
    assert.equal(execCalls.length, 1);
    assert.equal(execCalls[0].scriptPath, "/sdcard/Scripts/autojs-macro/floating_service.js");
    assert.deepEqual(execCalls[0].config, { path: "/sdcard/Scripts/autojs-macro" });

    assert.equal(adapter.broadcastOff("test:event", handler), true);
    assert.equal(removedListeners.length, 1);
    assert.equal(removedListeners[0].evt, "test:event");
    assert.equal(removedListeners[0].fn, handler);
  } finally {
    if (prevEngines) {
      Object.defineProperty(globalThis, "engines", prevEngines);
    } else {
      delete globalThis.engines;
    }
    if (prevFiles) {
      Object.defineProperty(globalThis, "files", prevFiles);
    } else {
      delete globalThis.files;
    }
    if (prevEvents) {
      Object.defineProperty(globalThis, "events", prevEvents);
    } else {
      delete globalThis.events;
    }
  }
});

test("root floating_service.js loads cleanly in Node.js without auto-starting", () => {
  assert.doesNotThrow(() => {
    require("../floating_service");
  });
});

test("main.js places 매크로 실행 at top, removes Cards 4/5 & 플로팅 jargon, separates update section, and preserves model persistence", () => {
  const mainSource = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
  assert.equal(mainSource.includes("btnStopService"), false);
  assert.equal(mainSource.includes("플로팅"), false);
  assert.equal(mainSource.includes('id="btnToggleService"'), true);
  assert.equal(mainSource.includes('id="tvServiceStatus"'), true);
  assert.equal(mainSource.includes("매크로 실행"), true);
  assert.equal(mainSource.includes("매크로 종료"), true);
  assert.equal(mainSource.includes("#6B7280"), true);
  assert.equal(mainSource.includes("#2196F3"), true);
  assert.equal(mainSource.includes("hasCustomServiceBtnTint"), true);
  assert.equal(mainSource.includes("resolveThemeAccentColorInt"), true);
  assert.equal(mainSource.includes("defaultServiceBtnTint !== null"), true);
  assert.equal(mainSource.includes("UI_MODE_NIGHT_MASK"), true);
  assert.equal(mainSource.includes("cardBackgroundColor="), true);
  assert.equal(mainSource.includes('w="0" layout_weight="1"'), true);
  assert.equal(mainSource.includes("resolveServiceScriptPath"), true);
  assert.equal(mainSource.includes("isFloatingServiceRunning"), true);

  // Hero button must appear before Card 1
  assert.ok(mainSource.indexOf('id="btnToggleService"') < mainSource.indexOf("1. 필수 권한 체크"));

  // Cards 4 & 5 removed from main.js
  assert.equal(mainSource.includes("btnRequestDump"), false);
  assert.equal(mainSource.includes("spSavedMacros"), false);
  assert.equal(mainSource.includes("5. 저장된 매크로"), false);

  // Update section visually separated without "6." number prefix
  assert.equal(mainSource.includes("6. 앱 업데이트"), false);
  assert.equal(mainSource.includes("앱 업데이트 (GitHub Release)"), true);
  assert.equal(mainSource.includes("앱 관리"), true);
  assert.equal(mainSource.includes("utilityCardBg"), true);

  // Model persistence helpers on update / spinner selection
  assert.equal(mainSource.includes("persistCurrentConfigFromUi"), true);
  assert.equal(mainSource.includes("setSpinnerSelectionSafely"), true);
  assert.equal(mainSource.includes('id="etMaxSteps"'), true);
  assert.equal(mainSource.includes("maxSteps:"), true);
  assert.equal(mainSource.includes("maxApiCalls:"), true);
});

test("stopCurrentTask is a safe no-op when idle and exit confirmation modal gates service shutdown", () => {
  const prevFloaty = Object.getOwnPropertyDescriptor(globalThis, "floaty");
  const prevAndroid = Object.getOwnPropertyDescriptor(globalThis, "android");
  const visibilityMap = {};
  const textMap = {};
  const clickHandlers = {};
  let winClosed = false;

  try {
    globalThis.android = {
      view: {
        View: { VISIBLE: 0, INVISIBLE: 4, GONE: 8 },
        ViewGroup: { LayoutParams: { MATCH_PARENT: -1, WRAP_CONTENT: -2 } }
      }
    };
    function makeView(name) {
      return {
        on: (evt, fn) => {
          if (evt === "click") clickHandlers[name] = fn;
        },
        setOnTouchListener: () => {},
        setText: (t) => {
          textMap[name] = String(t);
        },
        text: () => textMap[name] || "",
        setTextColor: () => {},
        setBackground: () => {},
        setAlpha: () => {},
        setPadding: () => {},
        getLayoutParams: () => ({ width: 0, height: 0, weight: 0 }),
        setLayoutParams: () => {},
        setVisibility: (v) => {
          visibilityMap[name] = v;
        },
        requestFocus: () => {},
        getWidth: () => 200,
        getHeight: () => 120
      };
    }
    globalThis.floaty = {
      rawWindow: () => ({
        rootBox: makeView("rootBox"),
        viewDock: makeView("viewDock"),
        dockDot: makeView("dockDot"),
        dockLabel: makeView("dockLabel"),
        panelContainer: makeView("panelContainer"),
        viewPanel: makeView("viewPanel"),
        panelHeader: makeView("panelHeader"),
        panelGrip: makeView("panelGrip"),
        panelStatusDot: makeView("panelStatusDot"),
        panelTitle: makeView("panelTitle"),
        btnOpenSettings: makeView("btnOpenSettings"),
        btnToggleFullscreen: makeView("btnToggleFullscreen"),
        btnCollapsePanel: makeView("btnCollapsePanel"),
        contextStrip: makeView("contextStrip"),
        tvTargetApp: makeView("tvTargetApp"),
        tvReadinessBadge: makeView("tvReadinessBadge"),
        tabBar: makeView("tabBar"),
        tabAi: makeView("tabAi"),
        tabMacro: makeView("tabMacro"),
        tabAnalysis: makeView("tabAnalysis"),
        tabContentAi: makeView("tabContentAi"),
        tvAiGuide: makeView("tvAiGuide"),
        cmdInput: makeView("cmdInput"),
        recentChipsRow: makeView("recentChipsRow"),
        tvAiMeta: makeView("tvAiMeta"),
        btnClearCmd: makeView("btnClearCmd"),
        btnRunAi: makeView("btnRunAi"),
        btnExitApp: makeView("btnExitApp"),
        tabContentMacro: makeView("tabContentMacro"),
        tvMacroGuide: makeView("tvMacroGuide"),
        btnRefreshMacros: makeView("btnRefreshMacros"),
        macroListScroll: makeView("macroListScroll"),
        macroListBox: makeView("macroListBox"),
        tabContentAnalysis: makeView("tabContentAnalysis"),
        btnScanScreen: makeView("btnScanScreen"),
        btnToggleLogs: makeView("btnToggleLogs"),
        btnCopyOutput: makeView("btnCopyOutput"),
        tvAnalysisMeta: makeView("tvAnalysisMeta"),
        analysisScroll: makeView("analysisScroll"),
        analysisOutput: makeView("analysisOutput"),
        exitConfirmOverlay: makeView("exitConfirmOverlay"),
        exitConfirmCard: makeView("exitConfirmCard"),
        tvExitConfirmTitle: makeView("tvExitConfirmTitle"),
        tvExitConfirmSub: makeView("tvExitConfirmSub"),
        btnCancelExit: makeView("btnCancelExit"),
        btnConfirmExit: makeView("btnConfirmExit"),
        viewRunning: makeView("viewRunning"),
        runGrip: makeView("runGrip"),
        runDot: makeView("runDot"),
        runTitle: makeView("runTitle"),
        runSubtitle: makeView("runSubtitle"),
        btnStopRunning: makeView("btnStopRunning"),
        viewResult: makeView("viewResult"),
        resultIcon: makeView("resultIcon"),
        resultTitle: makeView("resultTitle"),
        resultSub: makeView("resultSub"),
        btnResultAction: makeView("btnResultAction"),
        btnResultDismiss: makeView("btnResultDismiss"),
        getX: () => 0,
        getY: () => 200,
        setPosition: () => {},
        setSize: () => {},
        requestFocus: () => {},
        disableFocus: () => {},
        close: () => {
          winClosed = true;
        }
      })
    };

    const pendingRunners = [];
    const adapter = createAutoJsAdapter({
      myEngine: () => ({
        id: 11,
        getSource: () => "/sdcard/Scripts/floating_service.js",
        forceStop: () => {}
      }),
      getRunningEngines: () => [{ id: 11, getSource: () => "/sdcard/Scripts/floating_service.js" }],
      keepAlive: () => null,
      broadcastOn: () => true,
      broadcastEmit: () => true,
      startThread: (fn) => {
        const th = { interrupt: () => {} };
        pendingRunners.push({ fn, th });
        return th;
      }
    });

    const controller = createFloatingServiceController(adapter);
    assert.equal(controller.start(), true);

    // 1. Idle stopCurrentTask MUST be a no-op
    assert.equal(controller.stopCurrentTask("manual_idle"), false);
    assert.equal(visibilityMap.viewDock, 0);
    assert.equal(textMap.resultTitle, undefined);

    // 2. Active task stop via running HUD stop button transitions to cancelled result pill
    controller.runInWorker("테스트 작업", () => {});
    assert.equal(visibilityMap.viewRunning, 0);
    clickHandlers.btnStopRunning();
    assert.equal(visibilityMap.viewResult, 0);
    assert.equal(textMap.resultTitle, "작업이 중단되었습니다");

    // 3. Bottom red exit button shows confirmation modal and only shuts down after confirm
    clickHandlers.btnExitApp();
    assert.equal(visibilityMap.exitConfirmOverlay, 0);
    assert.equal(winClosed, false);
    clickHandlers.btnConfirmExit();
    assert.equal(winClosed, true);
  } finally {
    if (prevFloaty) {
      Object.defineProperty(globalThis, "floaty", prevFloaty);
    } else {
      delete globalThis.floaty;
    }
    if (prevAndroid) {
      Object.defineProperty(globalThis, "android", prevAndroid);
    } else {
      delete globalThis.android;
    }
  }
});

test("floating_service shows inline feedback on empty command, runs linked demo on empty/guided command, and compiles hybrid macro", () => {
  const prevFloaty = Object.getOwnPropertyDescriptor(globalThis, "floaty");
  const prevAndroid = Object.getOwnPropertyDescriptor(globalThis, "android");

  const textMap = {};
  const visibilityMap = {};
  const clickHandlers = {};
  const toasts = [];
  const memStorages = {};
  const getStorage = (name) => {
    if (!memStorages[name]) {
      const m = {};
      memStorages[name] = {
        get: (k, def) => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : def),
        put: (k, v) => {
          m[k] = v;
        },
        remove: (k) => {
          delete m[k];
        },
        contains: (k) => Object.prototype.hasOwnProperty.call(m, k),
        clear: () => {
          Object.keys(m).forEach((k) => delete m[k]);
        }
      };
    }
    return memStorages[name];
  };

  function mkView(name) {
    return {
      on: (evt, fn) => {
        if (evt === "click") {
          clickHandlers[name] = fn;
        }
      },
      setOnTouchListener: () => {},
      setText: (txt) => {
        textMap[name] = String(txt);
      },
      setHint: () => {},
      setContentDescription: () => {},
      text: () => textMap[name] || "",
      setTextColor: () => {},
      setBackground: () => {},
      setAlpha: () => {},
      setPadding: () => {},
      getLayoutParams: () => ({ width: 100, height: 100, weight: 0 }),
      setLayoutParams: () => {},
      requestLayout: () => {},
      post: () => {},
      setVisibility: (vis) => {
        visibilityMap[name] = vis;
      },
      requestFocus: () => {},
      getWidth: () => 300,
      getHeight: () => 120
    };
  }

  globalThis.android = {
    view: {
      View: { VISIBLE: 0, INVISIBLE: 4, GONE: 8 },
      ViewGroup: { LayoutParams: { MATCH_PARENT: -1, WRAP_CONTENT: -2 } }
    }
  };
  globalThis.floaty = {
    rawWindow: () => ({
      rootBox: mkView("rootBox"),
      viewDock: mkView("viewDock"),
      dockDot: mkView("dockDot"),
      dockLabel: mkView("dockLabel"),
      panelContainer: mkView("panelContainer"),
      viewPanel: mkView("viewPanel"),
      panelHeader: mkView("panelHeader"),
      panelGrip: mkView("panelGrip"),
      panelStatusDot: mkView("panelStatusDot"),
      panelTitle: mkView("panelTitle"),
      btnOpenSettings: mkView("btnOpenSettings"),
      btnToggleFullscreen: mkView("btnToggleFullscreen"),
      btnCollapsePanel: mkView("btnCollapsePanel"),
      contextStrip: mkView("contextStrip"),
      tvTargetApp: mkView("tvTargetApp"),
      tvReadinessBadge: mkView("tvReadinessBadge"),
      tabBar: mkView("tabBar"),
      tabAi: mkView("tabAi"),
      tabMacro: mkView("tabMacro"),
      tabAnalysis: mkView("tabAnalysis"),
      tabContentAi: mkView("tabContentAi"),
      aiContentScroll: mkView("aiContentScroll"),
      aiContentInner: mkView("aiContentInner"),
      tvAiGuide: mkView("tvAiGuide"),
      linkedDemoBar: mkView("linkedDemoBar"),
      tvLinkedDemoLabel: mkView("tvLinkedDemoLabel"),
      btnClearLinkedDemo: mkView("btnClearLinkedDemo"),
      cmdInput: mkView("cmdInput"),
      tvCmdFeedback: mkView("tvCmdFeedback"),
      recentChipsRow: mkView("recentChipsRow"),
      tvAiMeta: mkView("tvAiMeta"),
      btnClearCmd: mkView("btnClearCmd"),
      btnRunAi: mkView("btnRunAi"),
      btnExitApp: mkView("btnExitApp"),
      tabContentMacro: mkView("tabContentMacro"),
      tvMacroGuide: mkView("tvMacroGuide"),
      btnRefreshMacros: mkView("btnRefreshMacros"),
      macroListScroll: mkView("macroListScroll"),
      macroListBox: mkView("macroListBox"),
      tabContentAnalysis: mkView("tabContentAnalysis"),
      analysisSubBar: mkView("analysisSubBar"),
      btnToggleLogs: mkView("btnToggleLogs"),
      btnTestSubTab: mkView("btnTestSubTab"),
      btnCopyOutput: mkView("btnCopyOutput"),
      tvAnalysisMeta: mkView("tvAnalysisMeta"),
      analysisScroll: mkView("analysisScroll"),
      analysisOutput: mkView("analysisOutput"),
      btnScanScreen: mkView("btnScanScreen"),
      exitConfirmOverlay: mkView("exitConfirmOverlay"),
      exitConfirmCard: mkView("exitConfirmCard"),
      tvExitConfirmTitle: mkView("tvExitConfirmTitle"),
      tvExitConfirmSub: mkView("tvExitConfirmSub"),
      btnCancelExit: mkView("btnCancelExit"),
      btnConfirmExit: mkView("btnConfirmExit"),
      viewRunning: mkView("viewRunning"),
      runningHeaderRow: mkView("runningHeaderRow"),
      runGrip: mkView("runGrip"),
      runDot: mkView("runDot"),
      runTitle: mkView("runTitle"),
      runSubtitle: mkView("runSubtitle"),
      btnToggleRunLog: mkView("btnToggleRunLog"),
      btnStopRunning: mkView("btnStopRunning"),
      runningLogDrawer: mkView("runningLogDrawer"),
      runningLogDivider: mkView("runningLogDivider"),
      runningLogHeader: mkView("runningLogHeader"),
      tvRunLogMeta: mkView("tvRunLogMeta"),
      btnCopyRunLog: mkView("btnCopyRunLog"),
      runningLogScroll: mkView("runningLogScroll"),
      runningLogOutput: mkView("runningLogOutput"),
      viewResult: mkView("viewResult"),
      resultIcon: mkView("resultIcon"),
      resultTitle: mkView("resultTitle"),
      resultSub: mkView("resultSub"),
      btnResultAction: mkView("btnResultAction"),
      btnResultDismiss: mkView("btnResultDismiss"),
      getX: () => 0,
      getY: () => 0,
      setPosition: () => {},
      setSize: () => {},
      requestFocus: () => {},
      disableFocus: () => {},
      close: () => {}
    })
  };

  const geminiPrompts = [];
  let aiCallMode = "agent";
  try {
    const adapter = createAutoJsAdapter({
      myEngine: () => ({ id: 21, getSource: () => "/sdcard/Scripts/floating_service.js" }),
      getRunningEngines: () => [{ id: 21, getSource: () => "/sdcard/Scripts/floating_service.js" }],
      hasAccessibility: () => true,
      createStorage: getStorage,
      keepAlive: () => null,
      broadcastOn: () => true,
      broadcastEmit: () => true,
      sleep: () => {},
      toast: (msg) => toasts.push(msg),
      getWindows: () => [
        {
          packageName: "com.example.other",
          children: [
            {
              packageName: "com.example.other",
              id: "com.example.other:id/btn_go",
              text: "완료",
              clickable: true,
              bounds: [10, 10, 100, 60],
              click: () => true
            }
          ]
        }
      ]
    });

    const controller = createFloatingServiceController(adapter, {
      createGeminiClient: () => ({
        generateJson: (req) => {
          geminiPrompts.push(req.userPrompt);
          if (aiCallMode === "hybrid") {
            return {
              ok: true,
              data: {
                name: "직접녹화 AI 매크로",
                targetPackage: "com.example.meal",
                params: [{ name: "targetAmount", type: "number", required: true }],
                stepsJson: JSON.stringify([
                  { type: "launch_app", packageName: "com.example.meal" },
                  {
                    type: "ai_step",
                    instruction: "잔액을 읽어 {{targetAmount}}원 균등 정산 입력",
                    maxSteps: 6
                  }
                ])
              }
            };
          }
          return {
            ok: true,
            data: {
              thought: "Finish following linked demo",
              action: { type: "finish", resultMessage: "연결 실행 완료" }
            }
          };
        }
      }),
      createConfirmDialog: () => ({
        requestUserInput: () => ({
          submitted: true,
          values: {
            name: "커스텀 AI 정산",
            guidance: "정산 입력 화면에서 AI가 균등 금액 계산"
          }
        })
      })
    });

    assert.equal(controller.start(), true);

    // Save a demo in demoRepo
    controller.getDemoRepo().save({
      demoSchemaVersion: 1,
      id: "demo_meal_saved",
      title: "식권 정산 녹화",
      userNote: "식권 앱에서 참여자 금액 입력",
      targetPackage: "com.example.meal",
      steps: [
        {
          seq: 1,
          eventType: "tap",
          packageName: "com.example.meal",
          targetSnapshot: { id: "btn_split", text: "정산하기" }
        }
      ]
    });

    // 1. Empty command WITHOUT linked demo -> shows inline feedback and makes 0 Gemini calls
    controller.handleCommand("   ");
    assert.equal(visibilityMap.tvCmdFeedback, 0);
    assert.equal(textMap.tvCmdFeedback.includes("명령어"), true);
    assert.equal(geminiPrompts.length, 0);

    // 2. Empty command WITH explicit demoId -> derives default goal and injects Reference Demonstration
    controller.handleCommand("", { demoId: "demo_meal_saved" });
    assert.equal(geminiPrompts.length, 1);
    assert.equal(geminiPrompts[0].includes("식권 정산 녹화"), true);
    assert.equal(geminiPrompts[0].includes("[Reference Demonstration]"), true);

    // 3. Hybrid macro builder should be removed
    assert.equal(controller.compileDemoToHybridMacro, undefined);
    assert.equal(BROADCAST_EVENTS.COMPILE_HYBRID_MACRO, undefined);
  } finally {
    if (prevFloaty) {
      Object.defineProperty(globalThis, "floaty", prevFloaty);
    } else {
      delete globalThis.floaty;
    }
    if (prevAndroid) {
      Object.defineProperty(globalThis, "android", prevAndroid);
    } else {
      delete globalThis.android;
    }
  }
});

test("floating_service pauses running macro on outside user touch and resumes on resumeCurrentTask", () => {
  let now = 10000;
  let outsideTouchCb = null;
  let watcherStopped = false;
  let pauseSleeps = 0;
  const stepOrder = [];

  const filesMap = {};
  const adapter = createAutoJsAdapter({
    now: () => now,
    hasAccessibility: () => true,
    ensureDir: () => true,
    exists: (p) => Object.prototype.hasOwnProperty.call(filesMap, p),
    readFile: (p) => (Object.prototype.hasOwnProperty.call(filesMap, p) ? filesMap[p] : null),
    writeFile: (p, c) => {
      filesMap[p] = String(c);
      return true;
    },
    listFiles: (dir) =>
      Object.keys(filesMap)
        .filter((k) => k.indexOf(dir) === 0)
        .map((k) => k.slice(k.lastIndexOf("/") + 1)),
    startOutsideTouchWatcher: (cb) => {
      outsideTouchCb = cb;
      return { id: "watcher_1" };
    },
    stopOutsideTouchWatcher: () => {
      watcherStopped = true;
      outsideTouchCb = null;
      return true;
    },
    getRootNode: () => ({
      packageName: "com.example.app",
      bounds: [0, 0, 1080, 2400],
      children: [
        {
          text: "1단계",
          id: "btn_1",
          className: "android.widget.Button",
          clickable: true,
          bounds: [10, 10, 200, 100],
          click: () => {
            stepOrder.push("step1");
            // Advance past initial resumeGraceMs, then simulate a genuine user touch (0,0)
            now += 2000;
            if (outsideTouchCb) {
              outsideTouchCb({ x: 0, y: 0, at: now });
            }
            return true;
          }
        },
        {
          text: "2단계",
          id: "btn_2",
          className: "android.widget.Button",
          clickable: true,
          bounds: [10, 120, 200, 220],
          click: () => {
            stepOrder.push("step2");
            return true;
          }
        }
      ]
    })
  });

  const controller = createFloatingServiceController(adapter);

  // Override sleep so when worker blocks in waitIfPaused, we verify paused state and resume it
  adapter.sleep = () => {
    now += 200;
    if (stepOrder.length === 1 && pauseSleeps < 2) {
      pauseSleeps += 1;
      if (pauseSleeps === 2) {
        stepOrder.push("resumed");
        assert.equal(controller.resumeCurrentTask(), true);
      }
    }
  };

  // Save a 2-step macro
  const macroRepo = require("../src/store/macro_repo").createMacroRepo(adapter);
  macroRepo.save({
    schemaVersion: 1,
    id: "macro_pause_e2e",
    name: "터치 일시중지 테스트",
    params: [],
    steps: [
      { type: "tap", selector: { id: "btn_1" }, onFailure: "abort" },
      { type: "tap", selector: { id: "btn_2" }, onFailure: "abort" },
      { type: "finish", resultMessage: "완료" }
    ]
  });

  controller.runSavedMacro("macro_pause_e2e");

  assert.deepEqual(stepOrder, ["step1", "resumed", "step2"]);
  assert.equal(watcherStopped, true);
});
