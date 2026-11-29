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

test("main.js preserves colored toggle button tint, theme contrast, w=0 weights, and service guards", () => {
  const mainSource = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
  assert.equal(mainSource.includes("btnStopService"), false);
  assert.equal(mainSource.includes('id="btnToggleService"'), true);
  assert.equal(mainSource.includes('id="tvServiceStatus"'), true);
  assert.equal(mainSource.includes("플로팅 서비스 시작"), true);
  assert.equal(mainSource.includes("서비스 중지"), true);
  assert.equal(mainSource.includes("#6B7280"), true);
  assert.equal(mainSource.includes("#2196F3"), true);
  assert.equal(mainSource.includes("hasCustomServiceBtnTint"), true);
  assert.equal(mainSource.includes("resolveThemeAccentColorInt"), true);
  assert.equal(mainSource.includes("defaultServiceBtnTint !== null"), true);
  assert.equal(mainSource.includes("UI_MODE_NIGHT_MASK"), true);
  assert.equal(mainSource.includes("cardBackgroundColor="), true);
  assert.equal(mainSource.includes('w="0" layout_weight="1"'), true);
  assert.equal(mainSource.includes("먼저 플로팅 서비스를 시작해 주세요."), true);
  assert.equal(mainSource.includes("resolveServiceScriptPath"), true);
  assert.equal(mainSource.includes("isFloatingServiceRunning"), true);
});

test("floating_panel.js supports drag handle, ellipsized status, compact dark buttons, and clamps dragged position", () => {
  const panelSource = fs.readFileSync(
    path.join(__dirname, "..", "src", "ui", "floating_panel.js"),
    "utf8"
  );
  assert.equal(panelSource.includes('id="dragHandle"'), true);
  assert.equal(panelSource.includes("setOnTouchListener"), true);
  assert.equal(panelSource.includes('ellipsize="end"'), true);
  assert.equal(panelSource.includes('minWidth="0"'), true);
  assert.equal(panelSource.includes("Phase 3 연동"), false);
  assert.equal(panelSource.includes('padding="4 2 4 2"'), false);

  const { createFloatingPanel } = require("../src/ui/floating_panel");
  const prevFloaty = Object.getOwnPropertyDescriptor(globalThis, "floaty");
  const touchListeners = {};
  const positions = [];
  let statusTextVal = "";

  try {
    function makeView(name) {
      return {
        on: () => {},
        setOnTouchListener: (fn) => {
          touchListeners[name] = fn;
        },
        setText: (txt) => {
          if (name === "statusText") {
            statusTextVal = txt;
          }
        },
        setTextColor: () => {},
        setVisibility: () => {}
      };
    }

    globalThis.floaty = {
      rawWindow: () => {
        let curX = 24;
        let curY = 180;
        return {
          dragHandle: makeView("dragHandle"),
          statusText: makeView("statusText"),
          statusDot: makeView("statusDot"),
          rootBox: makeView("rootBox"),
          expandedBox: makeView("expandedBox"),
          btnExpand: makeView("btnExpand"),
          btnQuickDump: makeView("btnQuickDump"),
          btnStopMini: makeView("btnStopMini"),
          btnDumpDetail: makeView("btnDumpDetail"),
          btnMinimize: makeView("btnMinimize"),
          btnRunCmd: makeView("btnRunCmd"),
          cmdInput: { text: () => "" },
          dumpOutput: makeView("dumpOutput"),
          getX: () => curX,
          getY: () => curY,
          setPosition: (nx, ny) => {
            curX = nx;
            curY = ny;
            positions.push([nx, ny]);
          },
          close: () => {}
        };
      }
    };

    const adapter = createAutoJsAdapter({
      getScreenMetrics: () => ({ width: 1080, height: 2400 })
    });
    const panel = createFloatingPanel({ adapter: adapter });
    panel.show();
    panel.setStatus("실행 중", "running");
    assert.equal(statusTextVal, "실행 중");

    assert.equal(typeof touchListeners.dragHandle, "function");
    assert.equal(typeof touchListeners.statusText, "function");

    // Simulate drag beyond bottom-right screen bounds -> should clamp to [1000, 2320]
    touchListeners.dragHandle(null, {
      ACTION_DOWN: 0,
      ACTION_UP: 1,
      ACTION_MOVE: 2,
      ACTION_CANCEL: 3,
      getAction: () => 0,
      getRawX: () => 50,
      getRawY: () => 200
    });
    touchListeners.dragHandle(null, {
      ACTION_DOWN: 0,
      ACTION_UP: 1,
      ACTION_MOVE: 2,
      ACTION_CANCEL: 3,
      getAction: () => 2,
      getRawX: () => 2050,
      getRawY: () => 3000
    });
    assert.deepEqual(positions[positions.length - 1], [1000, 2320]);

    // Simulate drag past top-left origin -> should clamp to [0, 0]
    touchListeners.dragHandle(null, {
      ACTION_DOWN: 0,
      ACTION_UP: 1,
      ACTION_MOVE: 2,
      ACTION_CANCEL: 3,
      getAction: () => 2,
      getRawX: () => -5000,
      getRawY: () => -5000
    });
    assert.deepEqual(positions[positions.length - 1], [0, 0]);

    panel.destroy();
  } finally {
    if (prevFloaty) {
      Object.defineProperty(globalThis, "floaty", prevFloaty);
    } else {
      delete globalThis.floaty;
    }
  }
});
