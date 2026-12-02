"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const demoSchema = require("../src/recorder/demo_schema");
const demoRecorderModule = require("../src/recorder/demo_recorder");
const macroCompiler = require("../src/core/macro_compiler");
const macroRepoModule = require("../src/store/macro_repo");
const schemas = require("../src/ai/schemas");
const agentRunner = require("../src/core/agent_runner");
const floatingService = require("../src/ui/floating_service");
const autojsAdapter = require("../src/adapters/autojs_adapter");

function createMemoryFileAdapter(overrides) {
  const filesMap = {};
  const listeners = {};
  let accessibilityHandler = null;
  let nowMs = 1732800000000;

  const base = autojsAdapter.createAutoJsAdapter({
    getSelfPackageName: function () {
      return "io.github.sa04108.autojsmacro";
    },
    hasAccessibility: function () {
      return true;
    },
    hasOverlayPermission: function () {
      return true;
    },
    now: function () {
      return nowMs;
    },
    sleep: function () {},
    ensureDir: function () {
      return true;
    },
    exists: function (p) {
      return Object.prototype.hasOwnProperty.call(filesMap, p);
    },
    readFile: function (p) {
      return filesMap[p] || "";
    },
    writeFile: function (p, content) {
      filesMap[p] = String(content);
      return true;
    },
    appendFile: function (p, content) {
      filesMap[p] = (filesMap[p] || "") + String(content);
      return true;
    },
    listFiles: function (dir) {
      const prefix = String(dir).replace(/\/+$/, "") + "/";
      const out = [];
      const keys = Object.keys(filesMap);
      for (let i = 0; i < keys.length; i += 1) {
        if (keys[i].indexOf(prefix) === 0) {
          out.push(keys[i].slice(prefix.length));
        }
      }
      return out;
    },
    removeFile: function (p) {
      if (Object.prototype.hasOwnProperty.call(filesMap, p)) {
        delete filesMap[p];
        return true;
      }
      return false;
    },
    broadcastOn: function (evt, fn) {
      listeners[evt] = fn;
      return true;
    },
    broadcastEmit: function () {
      return true;
    },
    keepAlive: function () {
      return null;
    },
    getRunningEngines: function () {
      return [];
    },
    myEngine: function () {
      return { id: 1, getSource: function () { return "floating_service.js"; } };
    },
    startAccessibilityEventListener: function (fn) {
      accessibilityHandler = fn;
      return {
        unsubscribe: function () {
          accessibilityHandler = null;
        }
      };
    },
    stopAccessibilityEventListener: function (sub) {
      if (sub && typeof sub.unsubscribe === "function") {
        sub.unsubscribe();
      }
      accessibilityHandler = null;
      return true;
    }
  });

  if (overrides && typeof overrides === "object") {
    const keys = Object.keys(overrides);
    for (let i = 0; i < keys.length; i += 1) {
      base[keys[i]] = overrides[keys[i]];
    }
  }

  return {
    adapter: base,
    filesMap: filesMap,
    setNow: function (ms) {
      nowMs = ms;
    },
    emitAccessibility: function (evt) {
      if (accessibilityHandler) {
        accessibilityHandler(evt);
      }
    },
    hasAccessibilityListener: function () {
      return accessibilityHandler !== null;
    }
  };
}

test("demo_schema validates valid demonstrations and rejects invalid schemaVersion/eventType/steps", function () {
  const validDemo = {
    demoSchemaVersion: 1,
    id: "demo_valid_1",
    title: "정산 시범",
    userNote: "참여자 금액 입력",
    targetPackage: "com.example.split",
    packages: ["com.example.split"],
    createdAt: "2026-11-29T00:00:00.000Z",
    steps: [
      {
        seq: 1,
        timestamp: 1000,
        eventType: "tap",
        packageName: "com.example.split",
        screenHash: "a1b2c3d4",
        screenAnchors: ["정산하기"],
        targetSnapshot: { id: "btn_go", text: "정산하기", bounds: [0, 0, 100, 50] }
      }
    ]
  };
  assert.equal(demoSchema.validateDemonstration(validDemo).valid, true);

  const badVersion = Object.assign({}, validDemo, { demoSchemaVersion: 99 });
  assert.equal(demoSchema.validateDemonstration(badVersion).valid, false);

  const badStep = Object.assign({}, validDemo, {
    steps: [{ seq: 1, eventType: "invalid_type" }]
  });
  assert.equal(demoSchema.validateDemonstration(badStep).valid, false);

  const emptySteps = Object.assign({}, validDemo, { steps: [] });
  assert.equal(demoSchema.validateDemonstration(emptySteps).valid, false);
});

test("demo_recorder coalesces typing/scroll bursts, masks passwords and PII, filters self/system events, and records screen_transition fallback", function () {
  let activeTree = {
    packageName: "com.example.shop",
    className: "android.widget.FrameLayout",
    children: [
      { id: "tv_title", text: "주문 화면", className: "android.widget.TextView", bounds: [0, 0, 500, 80] },
      { id: "et_amount", text: "", className: "android.widget.EditText", editable: true, bounds: [0, 100, 500, 180] }
    ]
  };

  const env = createMemoryFileAdapter({
    getWindows: function () {
      return [activeTree];
    },
    getCurrentPackage: function () {
      return activeTree.packageName;
    }
  });

  const recordedCounts = [];
  const recorder = demoRecorderModule.createDemoRecorder({
    adapter: env.adapter,
    maskPii: true,
    scrollCoalesceWindowMs: 600,
    onStepRecorded: function (_step, total) {
      recordedCounts.push(total);
    }
  });

  const startRes = recorder.start();
  assert.equal(startRes.ok, true);
  assert.equal(env.hasAccessibilityListener(), true);

  // Ignored self-package and System UI events
  env.emitAccessibility({
    eventType: "TYPE_VIEW_CLICKED",
    packageName: "io.github.sa04108.autojsmacro",
    source: { id: "btnRecordDemo", text: "녹화" }
  });
  env.emitAccessibility({
    eventType: "TYPE_VIEW_CLICKED",
    packageName: "com.android.systemui",
    source: { id: "home", text: "홈" }
  });
  assert.equal(recorder.getStepCount(), 0);

  // 1. Tap event
  env.emitAccessibility({
    eventType: 1, // TYPE_VIEW_CLICKED
    packageName: "com.example.shop",
    timestamp: 1000,
    source: { id: "btn_order", text: "주문하기", className: "android.widget.Button", clickable: true, bounds: [10, 200, 300, 260] }
  });

  // 2. Rapid typing burst -> should coalesce into 1 input step with PII masked
  env.emitAccessibility({
    eventType: 16, // TYPE_VIEW_TEXT_CHANGED
    packageName: "com.example.shop",
    timestamp: 1100,
    text: ["010-1234"],
    source: { id: "et_phone", className: "android.widget.EditText", editable: true, bounds: [0, 100, 500, 180] }
  });
  env.emitAccessibility({
    eventType: 16,
    packageName: "com.example.shop",
    timestamp: 1200,
    text: ["010-1234-5678"],
    source: { id: "et_phone", className: "android.widget.EditText", editable: true, bounds: [0, 100, 500, 180] }
  });

  // 3. Password field -> must be masked as [MASKED_PASSWORD]
  env.emitAccessibility({
    eventType: 16,
    packageName: "com.example.shop",
    timestamp: 1300,
    text: ["mySecretPin123"],
    source: { id: "et_pin", className: "android.widget.EditText", editable: true, password: true, bounds: [0, 200, 500, 280] }
  });

  // 4. Rapid scroll burst -> should coalesce into 1 swipe step
  env.emitAccessibility({
    eventType: 4096, // TYPE_VIEW_SCROLLED
    packageName: "com.example.shop",
    timestamp: 1500,
    scrollY: 100,
    source: { id: "rv_list", className: "androidx.recyclerview.widget.RecyclerView", scrollable: true }
  });
  env.emitAccessibility({
    eventType: 4096,
    packageName: "com.example.shop",
    timestamp: 1700,
    scrollY: 350,
    source: { id: "rv_list", className: "androidx.recyclerview.widget.RecyclerView", scrollable: true }
  });

  // 5. Screen transition without preceding click (after > 2000ms) -> Diff fallback step
  activeTree = {
    packageName: "com.example.shop",
    className: "android.widget.FrameLayout",
    children: [
      { id: "tv_done", text: "결제 수단 선택", className: "android.widget.TextView", bounds: [0, 0, 500, 80] }
    ]
  };
  env.emitAccessibility({
    eventType: 32, // TYPE_WINDOW_STATE_CHANGED
    packageName: "com.example.shop",
    timestamp: 5000
  });

  const stopRes = recorder.stop({ title: "쇼핑 주문 시범", userNote: "주문 및 결제 화면 이동" });
  assert.equal(stopRes.ok, true);
  assert.equal(env.hasAccessibilityListener(), false);

  const demo = stopRes.demonstration;
  assert.equal(demoSchema.validateDemonstration(demo).valid, true);
  assert.equal(demo.steps.length, 5);
  assert.equal(demo.steps[0].eventType, "tap");
  assert.equal(demo.steps[1].eventType, "input");
  assert.equal(demo.steps[1].value, "[MASKED_PHONE]");
  assert.equal(demo.steps[2].eventType, "input");
  assert.equal(demo.steps[2].value, demoRecorderModule.MASKED_PASSWORD_TOKEN);
  assert.equal(demo.steps[3].eventType, "swipe");
  assert.equal(demo.steps[3].direction, "up");
  assert.equal(demo.steps[4].eventType, "screen_transition");
  assert.deepEqual(demo.steps[4].nextScreenAnchors, ["결제 수단 선택"]);

  // Bridge to macro_compiler: auto-inserts launch_app, skips masked password and screen_transition, compiles cleanly
  const trace = demoRecorderModule.demoToCompilerTrace(demo);
  assert.equal(trace.length, 4); // launch_app + tap, phone input, swipe
  assert.equal(trace[0].action.type, "launch_app");
  assert.equal(trace[0].action.packageName, "com.example.shop");
  const compiled = macroCompiler.compileTraceToMacro({
    trace: trace,
    name: demo.title,
    targetPackage: demo.targetPackage,
    now: 1732800005000
  });
  assert.equal(schemas.validateMacroDefinition(compiled).valid, true);
  assert.equal(compiled.steps.length, 4);
  assert.ok(recordedCounts.length >= 5);
});

test("floating_service records actions, shows title dialog without AI call, and saves ONLY to macro_repo", function () {
  const screenTree = {
    packageName: "com.example.notes",
    children: [
      { id: "tv_header", text: "새 메모", className: "android.widget.TextView", bounds: [0, 0, 400, 60] },
      { id: "et_body", text: "", className: "android.widget.EditText", editable: true, bounds: [0, 80, 400, 200] },
      { id: "btn_save", text: "저장", className: "android.widget.Button", clickable: true, bounds: [0, 220, 200, 280] }
    ]
  };

  const env = createMemoryFileAdapter({
    getWindows: function () {
      return [screenTree];
    },
    getCurrentPackage: function () {
      return "com.example.notes";
    }
  });

  let receivedDialogFields = null;
  let aiCalls = 0;
  const controller = floatingService.createFloatingServiceController(env.adapter, {
    createGeminiClient: function () {
      aiCalls += 1;
      return { decide: function () { throw new Error("Must not call AI on recording save"); } };
    },
    createConfirmDialog: function () {
      return {
        requestUserInput: function (req) {
          receivedDialogFields = req.fields;
          return {
            submitted: true,
            values: {
              title: "새 메모 작성 매크로"
            }
          };
        }
      };
    }
  });

  controller.start();
  const startRes = controller.startDemoRecording();
  assert.equal(startRes.ok, true);

  env.emitAccessibility({
    eventType: 16,
    packageName: "com.example.notes",
    timestamp: 2000,
    text: ["회의록 초안"],
    source: { id: "et_body", className: "android.widget.EditText", editable: true, bounds: [0, 80, 400, 200] }
  });
  env.emitAccessibility({
    eventType: 1,
    packageName: "com.example.notes",
    timestamp: 2300,
    source: { id: "btn_save", text: "저장", className: "android.widget.Button", clickable: true, bounds: [0, 220, 200, 280] }
  });

  const stopRes = controller.stopDemoRecording();
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.stepCount, 2);
  assert.equal(aiCalls, 0);

  // Title-only dialog with default title proposed locally
  assert.ok(Array.isArray(receivedDialogFields));
  assert.equal(receivedDialogFields.length, 1);
  assert.equal(receivedDialogFields[0].name, "title");
  assert.equal(receivedDialogFields[0].default, "notes 매크로");

  // No demoRepo exposed; saved exclusively to macro_repo
  assert.equal(controller.getDemoRepo, undefined);
  const macroRepo = macroRepoModule.createMacroRepo(env.adapter);
  const savedMacros = macroRepo.list();
  assert.equal(savedMacros.length, 1);
  assert.equal(savedMacros[0].name, "새 메모 작성 매크로");
  assert.equal(savedMacros[0].steps.length, 3);
  assert.equal(savedMacros[0].steps[0].type, "launch_app");

  // Verify shutdown safely stops any active recording
  controller.startDemoRecording();
  assert.equal(env.hasAccessibilityListener(), true);
  controller.shutdownService();
  assert.equal(env.hasAccessibilityListener(), false);
});

test("autojs_adapter registers individual AutoJs6 accessibility event names (including VIEW_LONG_CLICKED) and demo_recorder honors eventNameHint", function () {
  const registered = {};
  const removed = [];
  const prevAuto = global.auto;

  global.auto = {
    registerEvent: function (name, handler) {
      registered[name] = handler;
      return { name: name };
    },
    removeEvent: function (name) {
      removed.push(name);
      delete registered[name];
    }
  };

  try {
    const adapter = autojsAdapter.createAutoJsAdapter({
      getSelfPackageName: function () {
        return "io.github.sa04108.autojsmacro";
      },
      getWindows: function () {
        return [
          {
            packageName: "com.example.real",
            children: [{ id: "btn_ok", text: "확인", clickable: true, bounds: [0, 0, 100, 50] }]
          }
        ];
      },
      now: function () {
        return 1732800010000;
      }
    });

    const recorder = demoRecorderModule.createDemoRecorder({ adapter: adapter });
    const startRes = recorder.start();
    assert.equal(startRes.ok, true);
    assert.equal(startRes.listenerAttached, true);
    assert.ok(typeof registered.VIEW_CLICKED === "function");
    assert.ok(typeof registered.VIEW_LONG_CLICKED === "function");
    assert.ok(typeof registered.VIEW_TEXT_CHANGED === "function");
    assert.ok(typeof registered.VIEW_SCROLLED === "function");
    assert.ok(typeof registered.WINDOW_STATE_CHANGED === "function");

    // Simulate long click on a node that only has bounds (no id/text/desc)
    registered.VIEW_LONG_CLICKED({
      getPackageName: function () {
        return "com.example.real";
      },
      getSource: function () {
        return {
          bounds: [100, 200, 300, 300],
          isClickable: function () {
            return true;
          }
        };
      }
    });

    assert.equal(recorder.getStepCount(), 1);
    const stopRes = recorder.stop();
    assert.equal(stopRes.ok, true);
    assert.equal(stopRes.demonstration.steps[0].eventType, "long_tap");

    const trace = demoRecorderModule.demoToCompilerTrace(stopRes.demonstration);
    assert.equal(trace.length, 2); // launch_app + long_tap with bounds fallback
    assert.equal(trace[1].action.type, "tap");
    assert.equal(trace[1].action.longClick, true);
    assert.deepEqual(trace[1].action.selector.bounds, [100, 200, 300, 300]);

    const compiled = macroCompiler.compileTraceToMacro({
      trace: trace,
      name: "롱클릭 테스트",
      targetPackage: "com.example.real",
      now: 1732800015000
    });
    assert.equal(schemas.validateMacroDefinition(compiled).valid, true);

    // Execute compiled bounds-fallback longClick action without finding any node
    const longClickedCoords = [];
    const replayAdapter = autojsAdapter.createAutoJsAdapter({
      getWindows: function () {
        return [{ packageName: "com.example.real", children: [] }];
      },
      longClickCoord: function (x, y) {
        longClickedCoords.push([x, y]);
        return true;
      }
    });
    const execRes = agentRunner.executeDslAction(compiled.steps[1], {
      adapter: replayAdapter,
      currentDump: { packageName: "com.example.real", nodes: [], rawNodeMap: {} }
    });
    assert.equal(execRes.ok, true);
    assert.deepEqual(longClickedCoords, [[200, 250]]);

    assert.ok(removed.indexOf("VIEW_CLICKED") !== -1);
    assert.ok(removed.indexOf("VIEW_LONG_CLICKED") !== -1);
  } finally {
    if (prevAuto === undefined) {
      delete global.auto;
    } else {
      global.auto = prevAuto;
    }
  }
});

test("floating_service preserves pre-saved direct recording even if user dismisses memo dialog", function () {
  const screenTree = {
    packageName: "com.example.calc",
    children: [{ id: "btn_1", text: "1", clickable: true, bounds: [0, 0, 100, 100] }]
  };
  const env = createMemoryFileAdapter({
    getWindows: function () {
      return [screenTree];
    },
    getCurrentPackage: function () {
      return "com.example.calc";
    }
  });

  let dialogCalls = 0;
  const controller = floatingService.createFloatingServiceController(env.adapter, {
    createConfirmDialog: function () {
      return {
        requestUserInput: function () {
          dialogCalls += 1;
          return { submitted: false, cancelled: true, values: {}, reason: "user_cancelled_input" };
        }
      };
    }
  });

  controller.start();
  controller.startDemoRecording();
  env.emitAccessibility({
    eventType: 1,
    packageName: "com.example.calc",
    timestamp: 3000,
    source: { id: "btn_1", text: "1", clickable: true, bounds: [0, 0, 100, 100] }
  });
  controller.stopDemoRecording();

  assert.equal(dialogCalls, 1);
  assert.equal(macroRepoModule.createMacroRepo(env.adapter).list().length, 1);
});

test("autojs_adapter lowercase event fallback and demo_recorder boxed/numeric-string eventType + readEventProp fallthrough", function () {
  const registered = {};
  const prevAuto = global.auto;

  global.auto = {
    registerEvent: function (name, handler) {
      if (name === name.toUpperCase()) {
        throw new Error("uppercase unsupported");
      }
      registered[name] = handler;
      return { name: name };
    },
    removeEvent: function (name) {
      delete registered[name];
    }
  };

  try {
    const adapter = autojsAdapter.createAutoJsAdapter({
      getSelfPackageName: function () {
        return "io.github.sa04108.autojsmacro";
      },
      getWindows: function () {
        return [{ packageName: "com.example.lower", children: [] }];
      }
    });

    const recorder = demoRecorderModule.createDemoRecorder({ adapter: adapter });
    const startRes = recorder.start();
    assert.equal(startRes.ok, true);
    assert.equal(startRes.listenerAttached, true);
    assert.equal(typeof registered.view_clicked, "function");

    // Simulate boxed Integer / numeric string eventType and getPackageName() returning null while packageName prop is set
    registered.view_clicked({
      getEventType: function () {
        return null;
      },
      eventType: "1",
      getPackageName: function () {
        return null;
      },
      packageName: "com.example.lower",
      getSource: function () {
        return {
          getText: function () {
            return null;
          },
          text: "확인버튼",
          bounds: [0, 0, 100, 50]
        };
      }
    });

    assert.equal(recorder.getStepCount(), 1);
    const stopRes = recorder.stop();
    assert.equal(stopRes.ok, true);
    assert.equal(stopRes.demonstration.steps[0].eventType, "tap");
    assert.equal(stopRes.demonstration.steps[0].targetSnapshot.text, "확인버튼");
  } finally {
    if (prevAuto === undefined) {
      delete global.auto;
    } else {
      global.auto = prevAuto;
    }
  }
});

test("demoToCompilerTrace preserves expectedScreenAnchors and expectedNextScreenAnchors", function () {
  const demo = {
    demoSchemaVersion: 1,
    id: "demo_anchors",
    title: "앵커 보존 테스트",
    targetPackage: "com.example.shop",
    steps: [
      {
        seq: 1,
        eventType: "tap",
        packageName: "com.example.shop",
        screenAnchors: ["장바구니", "주문하기"],
        nextScreenAnchors: ["결제수단", "총 결제금액"],
        targetSnapshot: { id: "btn_order", text: "주문하기" }
      }
    ]
  };
  const trace = demoRecorderModule.demoToCompilerTrace(demo);
  assert.equal(trace.length, 2);
  assert.deepEqual(trace[1].expectedScreenAnchors, ["장바구니", "주문하기"]);
  assert.deepEqual(trace[1].expectedNextScreenAnchors, ["결제수단", "총 결제금액"]);

  const compiled = macroCompiler.compileTraceToMacro({
    trace: trace,
    name: "앵커 매크로",
    now: 1700000099000
  });
  assert.deepEqual(compiled.steps[1].expectedScreenAnchors, ["장바구니", "주문하기"]);
  assert.deepEqual(compiled.steps[1].expectedNextScreenAnchors, ["결제수단", "총 결제금액"]);
});

test("demo_recorder preserves touch bounds alongside strong id selector and detects soft-keyboard inputMethod", function () {
  let imeVisible = true;
  const env = createMemoryFileAdapter({
    getCurrentPackage: function () {
      return "com.example.shop";
    },
    getInputMethodWindowRoots: function () {
      return imeVisible ? [{ className: "FrameLayout", bounds: [0, 1400, 1080, 2400], children: [] }] : [];
    },
    getWindows: function () {
      return [
        {
          packageName: "com.example.shop",
          children: [
            { id: "com.example.shop:id/schKeyword", text: "", className: "android.widget.EditText", editable: true, clickable: true, bounds: [100, 120, 900, 220] }
          ]
        }
      ];
    }
  });

  const recorder = demoRecorderModule.createDemoRecorder({ adapter: env.adapter });
  recorder.start();

  // 1. Tap search box with strong id -> bounds must ALSO be preserved in compiled selector
  env.emitAccessibility({
    eventType: 1,
    packageName: "com.example.shop",
    timestamp: 1000,
    source: {
      id: "com.example.shop:id/schKeyword",
      className: "android.widget.EditText",
      clickable: true,
      bounds: [100, 120, 900, 220]
    }
  });

  // 2. Soft-keyboard typing (IME visible + incremental typing)
  env.emitAccessibility({
    eventType: 16,
    packageName: "com.example.shop",
    timestamp: 1200,
    text: ["아"],
    source: {
      id: "com.example.shop:id/schKeyword",
      className: "android.widget.EditText",
      editable: true,
      bounds: [100, 120, 900, 220]
    }
  });
  env.emitAccessibility({
    eventType: 16,
    packageName: "com.example.shop",
    timestamp: 1350,
    text: ["아메리카노"],
    source: {
      id: "com.example.shop:id/schKeyword",
      className: "android.widget.EditText",
      editable: true,
      bounds: [100, 120, 900, 220]
    }
  });

  const rec = recorder.stop();
  const trace = demoRecorderModule.demoToCompilerTrace(rec.demonstration, { autoLaunchApp: false });
  assert.equal(trace.length, 2);
  assert.equal(trace[0].action.type, "tap");
  assert.equal(trace[0].action.selector.id, "com.example.shop:id/schKeyword");
  assert.deepEqual(trace[0].action.selector.bounds, [100, 120, 900, 220]);

  assert.equal(trace[1].action.type, "input");
  assert.equal(trace[1].action.inputMethod, "keyboard");
  assert.deepEqual(trace[1].action.selector.bounds, [100, 120, 900, 220]);

  const compiled = macroCompiler.compileTraceToMacro({
    trace: trace,
    name: "검색 테스트",
    now: 1700000100000
  });
  assert.deepEqual(compiled.steps[0].selector.bounds, [100, 120, 900, 220]);
  assert.equal(compiled.steps[1].inputMethod, "keyboard");
  assert.deepEqual(compiled.steps[1].selector.bounds, [100, 120, 900, 220]);
});

test("demo_recorder falls through empty Rhino CharSequence objects, enriches null-source clicks from dump, and skips uncompilable clicks", function () {
  const env = createMemoryFileAdapter({
    getCurrentPackage: function () {
      return "com.example.shop";
    },
    getWindows: function () {
      return [
        {
          packageName: "com.example.shop",
          children: [
            {
              id: "com.example.shop:id/btnConfirm",
              text: "확인",
              className: "android.widget.Button",
              clickable: true,
              bounds: [200, 800, 880, 920]
            },
            {
              id: "com.example.shop:id/btnAddUser",
              text: "추가",
              className: "android.widget.Button",
              clickable: true,
              bounds: [700, 100, 1020, 200]
            }
          ]
        }
      ];
    }
  });

  const recordedCountEvents = [];
  const recorder = demoRecorderModule.createDemoRecorder({
    adapter: env.adapter,
    onStepRecorded: function (step, total) {
      recordedCountEvents.push({ eventType: step.eventType, total: total });
    }
  });
  recorder.start();

  // 1. Rhino empty CharSequence wrapper on source.getText() is truthy in JS,
  //    but must fall through to event.getText() and enrich from dump.
  const emptyJavaCharSeq = {
    toString: function () {
      return "   ";
    }
  };
  env.emitAccessibility({
    eventType: 1,
    packageName: "com.example.shop",
    timestamp: 1000,
    getText: function () {
      return ["추가"];
    },
    source: {
      getText: function () {
        return emptyJavaCharSeq;
      },
      getClassName: function () {
        return "android.widget.Button";
      },
      isClickable: function () {
        return true;
      }
    }
  });

  // 2. VIEW_CLICKED with source=null but event.getText()=["확인"] -> enriched from dump with id & bounds
  env.emitAccessibility({
    eventType: 1,
    packageName: "com.example.shop",
    timestamp: 1500,
    getText: function () {
      return ["확인"];
    },
    source: null
  });

  // 3. Uncompilable click (source=null, no text/desc/id) -> NOT recorded as a step
  env.emitAccessibility({
    eventType: 1,
    packageName: "com.example.shop",
    timestamp: 2000,
    source: null
  });

  const rec = recorder.stop();
  assert.equal(recordedCountEvents.length, 2);
  assert.equal(rec.stepCount, 2);

  const trace = demoRecorderModule.demoToCompilerTrace(rec.demonstration, { autoLaunchApp: false });
  assert.equal(trace.length, 2);
  assert.equal(trace[0].action.type, "tap");
  assert.equal(trace[0].action.selector.id, "com.example.shop:id/btnAddUser");
  assert.deepEqual(trace[0].action.selector.bounds, [700, 100, 1020, 200]);

  assert.equal(trace[1].action.type, "tap");
  assert.equal(trace[1].action.selector.id, "com.example.shop:id/btnConfirm");
  assert.deepEqual(trace[1].action.selector.bounds, [200, 800, 880, 920]);
});

test("demo_recorder captures WebView button clicks (e.g. addUser) via touch coordinates, VIEW_FOCUSED, and touch-correlated WINDOW_CONTENT_CHANGED", function () {
  let touchCallback = null;
  let activeTree = {
    packageName: "com.bizplay.bizzeropay",
    className: "android.widget.FrameLayout",
    children: [
      { id: "", text: "함께결제", className: "android.widget.TextView", bounds: [0, 143, 1080, 197] },
      { id: "btnAball", desc: "ball", className: "android.view.View", clickable: true, bounds: [720, 773, 813, 812] },
      { id: "addUser", text: "직원추가", className: "android.widget.TextView", clickable: true, bounds: [804, 1880, 1020, 2102] }
    ]
  };

  const env = createMemoryFileAdapter({
    getCurrentPackage: function () {
      return activeTree.packageName;
    },
    getWindows: function () {
      return [activeTree];
    },
    startOutsideTouchWatcher: function (cb) {
      touchCallback = cb;
      return { id: "tw_1" };
    },
    stopOutsideTouchWatcher: function () {
      touchCallback = null;
      return true;
    }
  });

  const recorder = demoRecorderModule.createDemoRecorder({
    adapter: env.adapter,
    contentCheckThrottleMs: 100
  });
  const startRes = recorder.start();
  assert.equal(startRes.touchWatcherAttached, true);
  assert.equal(typeof touchCallback, "function");

  // 0. Background WINDOW_CONTENT_CHANGED without any user touch -> must be ignored
  env.emitAccessibility({
    eventType: 2048,
    packageName: "com.bizplay.bizzeropay",
    timestamp: 500
  });
  assert.equal(recorder.getStepCount(), 0);

  // 1. Scenario A: Valid outside touch coordinates inside addUser bounds + WebView DOM change (no VIEW_CLICKED)
  touchCallback({ x: 910, y: 1990, at: 1000 });
  activeTree = {
    packageName: "com.bizplay.bizzeropay",
    className: "android.widget.FrameLayout",
    children: [
      { id: "", text: "직원 검색", className: "android.widget.TextView", bounds: [0, 143, 1080, 197] },
      { id: "schKeyword", text: "", className: "android.widget.EditText", editable: true, clickable: true, bounds: [60, 220, 960, 320] }
    ]
  };
  env.emitAccessibility({
    eventType: 2048, // TYPE_WINDOW_CONTENT_CHANGED
    packageName: "com.bizplay.bizzeropay",
    timestamp: 1200
  });
  assert.equal(recorder.getStepCount(), 1);

  // 2. Scenario B: VIEW_FOCUSED on clickable WebView button even WITHOUT prior ACTION_OUTSIDE
  activeTree = {
    packageName: "com.bizplay.bizzeropay",
    className: "android.widget.FrameLayout",
    children: [
      { id: "", text: "함께결제", className: "android.widget.TextView", bounds: [0, 143, 1080, 197] },
      { id: "addUser", text: "직원추가", className: "android.widget.TextView", clickable: true, bounds: [804, 1880, 1020, 2102] }
    ]
  };
  env.emitAccessibility({
    eventType: 8, // TYPE_VIEW_FOCUSED
    packageName: "com.bizplay.bizzeropay",
    timestamp: 3050,
    source: {
      id: "addUser",
      text: "직원추가",
      className: "android.widget.TextView",
      clickable: true,
      bounds: [804, 1880, 1020, 2102]
    }
  });
  assert.equal(recorder.getStepCount(), 2);

  // 3. Scenario C: Android 10+ zeroed (0,0) touch + NO VIEW_CLICKED/VIEW_FOCUSED/VIEW_SELECTED, only WINDOW_CONTENT_CHANGED
  //    -> Must NOT create an unidentified step
  touchCallback({ x: 0, y: 0, at: 5000 });
  activeTree = {
    packageName: "com.bizplay.bizzeropay",
    className: "android.widget.FrameLayout",
    children: [
      { id: "", text: "결제 완료", className: "android.widget.TextView", bounds: [0, 143, 1080, 197] }
    ]
  };
  env.emitAccessibility({
    eventType: 2048,
    packageName: "com.bizplay.bizzeropay",
    timestamp: 5300
  });
  assert.equal(recorder.getStepCount(), 2);

  const rec = recorder.stop();
  assert.equal(touchCallback, null);

  const trace = demoRecorderModule.demoToCompilerTrace(rec.demonstration, { autoLaunchApp: false });
  assert.equal(trace.length, 2);
  // Step 1: hit-tested addUser from coordinates
  assert.equal(trace[0].action.type, "tap");
  assert.equal(trace[0].action.selector.id, "addUser");
  assert.deepEqual(trace[0].action.selector.bounds, [804, 1880, 1020, 2102]);
  assert.deepEqual(trace[0].expectedNextScreenAnchors, ["직원 검색"]);

  // Step 2: VIEW_FOCUSED addUser
  assert.equal(trace[1].action.type, "tap");
  assert.equal(trace[1].action.selector.id, "addUser");

  const compiled = macroCompiler.compileTraceToMacro({
    trace: trace,
    name: "비즈제로페이 WebView 테스트",
    now: 1700000300000
  });
  assert.equal(schemas.validateMacroDefinition(compiled).valid, true);
  assert.equal(compiled.steps.length, 2);
  assert.equal(compiled.steps.some(function (s) { return Boolean(s.unidentified); }), false);
});

test("floating_service toggleAppendRecording appends newly recorded steps directly to existing macro without duplicating launch_app", function () {
  const screenTree = {
    packageName: "com.example.shop",
    children: [
      { id: "btn_first", text: "첫번째", className: "android.widget.Button", clickable: true, bounds: [10, 100, 300, 180] },
      { id: "btn_second", text: "두번째", className: "android.widget.Button", clickable: true, bounds: [10, 220, 300, 300] }
    ]
  };
  const env = createMemoryFileAdapter({
    getCurrentPackage: function () {
      return "com.example.shop";
    },
    getWindows: function () {
      return [screenTree];
    }
  });

  const macroRepo = macroRepoModule.createMacroRepo(env.adapter);
  const existing = {
    schemaVersion: 1,
    id: "macro_append_target",
    name: "기존 쇼핑 매크로",
    targetPackage: "com.example.shop",
    steps: [
      { type: "launch_app", packageName: "com.example.shop" },
      { type: "tap", selector: { id: "btn_first", bounds: [10, 100, 300, 180] }, onFailure: "ai_heal" }
    ]
  };
  macroRepo.save(existing);

  const controller = floatingService.createFloatingServiceController(env.adapter, {
    confirmDialog: {
      requestUserInput: function () {
        throw new Error("Should not prompt for title during append recording");
      }
    }
  });

  const startRes = controller.toggleAppendRecording("macro_append_target");
  assert.equal(startRes.ok, true);

  env.emitAccessibility({
    eventType: 1,
    packageName: "com.example.shop",
    timestamp: 2000,
    source: {
      id: "btn_second",
      text: "두번째",
      className: "android.widget.Button",
      clickable: true,
      bounds: [10, 220, 300, 300]
    }
  });

  const stopRes = controller.toggleAppendRecording("macro_append_target");
  assert.equal(stopRes.ok, true);
  assert.equal(stopRes.appended, true);
  assert.equal(stopRes.addedCount, 1);
  assert.equal(stopRes.macroId, "macro_append_target");

  const allMacros = macroRepo.list();
  assert.equal(allMacros.length, 1);
  const updated = macroRepo.get("macro_append_target");
  assert.equal(updated.name, "기존 쇼핑 매크로");
  assert.equal(updated.steps.length, 3);
  assert.equal(updated.steps[0].type, "launch_app");
  assert.equal(updated.steps[1].selector.id, "btn_first");
  assert.equal(updated.steps[2].type, "tap");
  assert.equal(updated.steps[2].selector.id, "btn_second");
  assert.deepEqual(updated.steps[2].selector.bounds, [10, 220, 300, 300]);
});


