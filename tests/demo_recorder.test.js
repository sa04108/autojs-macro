"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const demoSchema = require("../src/recorder/demo_schema");
const demoRepoModule = require("../src/store/demo_repo");
const demoRecorderModule = require("../src/recorder/demo_recorder");
const macroCompiler = require("../src/core/macro_compiler");
const macroRepoModule = require("../src/store/macro_repo");
const prompts = require("../src/ai/prompts");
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

test("demo_repo supports CRUD, rejects path traversal IDs, and ranks relevant demos by package and goal", function () {
  const env = createMemoryFileAdapter();
  const repo = demoRepoModule.createDemoRepo(env.adapter);

  assert.throws(function () {
    demoRepoModule.sanitizeDemoId("../secret");
  }, /Invalid or unsafe demo ID/);

  const demo1 = {
    demoSchemaVersion: 1,
    id: "demo_split_1",
    title: "정산 금액 입력 시범",
    userNote: "참여자 목록에서 금액을 나누어 입력",
    targetPackage: "com.example.pay",
    packages: ["com.example.pay"],
    createdAt: "2026-11-29T01:00:00.000Z",
    steps: [
      {
        seq: 1,
        eventType: "tap",
        packageName: "com.example.pay",
        screenAnchors: ["정산하기", "참여자"]
      }
    ]
  };

  const demo2 = {
    demoSchemaVersion: 1,
    id: "demo_profile_2",
    title: "프로필 이름 변경",
    userNote: "내 정보 화면에서 닉네임 수정",
    targetPackage: "com.example.pay",
    packages: ["com.example.pay"],
    createdAt: "2026-11-29T02:00:00.000Z",
    steps: [
      {
        seq: 1,
        eventType: "tap",
        packageName: "com.example.pay",
        screenAnchors: ["설정", "프로필"]
      }
    ]
  };

  repo.save(demo1);
  repo.save(demo2);
  env.filesMap["demos/corrupted.json"] = "{not-json";

  assert.equal(repo.list().length, 2);
  assert.equal(repo.get("demo_split_1").title, "정산 금액 입력 시범");
  assert.equal(repo.findByPackage("com.example.pay").length, 2);
  assert.equal(repo.findByPackage("com.other.app").length, 0);

  const relevant = repo.findRelevant("com.example.pay", "참여자 정산 금액 3만원 입력해줘", 1);
  assert.equal(relevant.length, 1);
  assert.equal(relevant[0].id, "demo_split_1");

  assert.equal(repo.remove("demo_profile_2"), true);
  assert.equal(repo.exists("demo_profile_2"), false);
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

test("prompts and agent_runner automatically match, inject, and hot-swap demonstrations per active app package", function () {
  const env = createMemoryFileAdapter();
  const demoRepo = demoRepoModule.createDemoRepo(env.adapter);

  demoRepo.save({
    demoSchemaVersion: 1,
    id: "demo_app_a",
    title: "앱A 검색 시범",
    userNote: "검색창을 열고 키워드를 입력",
    targetPackage: "com.example.appa",
    packages: ["com.example.appa"],
    createdAt: "2026-11-29T01:00:00.000Z",
    steps: [
      {
        seq: 1,
        eventType: "tap",
        packageName: "com.example.appa",
        screenAnchors: ["홈", "검색"],
        targetSnapshot: { id: "btn_search", text: "검색" }
      }
    ]
  });

  demoRepo.save({
    demoSchemaVersion: 1,
    id: "demo_app_b",
    title: "앱B 저장 시범",
    userNote: "메모 저장 버튼 클릭",
    targetPackage: "com.example.appb",
    packages: ["com.example.appb"],
    createdAt: "2026-11-29T02:00:00.000Z",
    steps: [
      {
        seq: 1,
        eventType: "tap",
        packageName: "com.example.appb",
        screenAnchors: ["메모 작성", "저장"],
        targetSnapshot: { id: "btn_save", text: "저장" }
      }
    ]
  });

  let stepIdx = 0;
  const screens = [
    {
      packageName: "com.example.appa",
      children: [{ id: "btn_search", text: "검색", clickable: true, bounds: [0, 0, 100, 50] }]
    },
    // Transient permission dialog -> should keep demo_app_a active
    {
      packageName: "com.android.permissioncontroller",
      children: [{ id: "btn_allow", text: "허용", clickable: true, bounds: [0, 0, 100, 50] }]
    },
    // Switched to App B -> should hot-swap to demo_app_b
    {
      packageName: "com.example.appb",
      children: [{ id: "btn_save", text: "저장", clickable: true, bounds: [0, 0, 100, 50] }]
    }
  ];

  const runAdapter = autojsAdapter.createAutoJsAdapter({
    getWindows: function () {
      const idx = stepIdx < screens.length ? stepIdx : screens.length - 1;
      return [screens[idx]];
    },
    clickCoord: function () {
      return true;
    },
    sleep: function () {}
  });

  const capturedPrompts = [];
  const mockGemini = {
    generateJson: function (req) {
      capturedPrompts.push(req);
      stepIdx += 1;
      if (capturedPrompts.length === 1) {
        return {
          ok: true,
          data: {
            thought: "Tap search button following demo",
            action: { type: "tap", selector: { id: "btn_search" } }
          }
        };
      }
      if (capturedPrompts.length === 2) {
        return {
          ok: true,
          data: {
            thought: "Allow transient permission",
            action: { type: "tap", selector: { id: "btn_allow" } }
          }
        };
      }
      return {
        ok: true,
        data: {
          thought: "Finished on App B",
          action: { type: "finish", resultMessage: "완료" }
        }
      };
    }
  };

  const res = agentRunner.runAgentTask({
    goal: "앱A에서 검색하고 앱B에 저장해줘",
    adapter: runAdapter,
    geminiClient: mockGemini,
    demoRepo: demoRepo,
    config: { maxSteps: 5, maxApiCalls: 5, piiMaskingEnabled: false }
  });

  assert.equal(res.ok, true);
  assert.equal(capturedPrompts.length, 3);
  assert.match(capturedPrompts[0].userPrompt, /\[Reference Demonstration\]/);
  assert.match(capturedPrompts[0].userPrompt, /앱A 검색 시범/);
  // Transient permission dialog retained App A demo
  assert.match(capturedPrompts[1].userPrompt, /앱A 검색 시범/);
  // Switched to App B -> hot-swapped to App B demo
  assert.match(capturedPrompts[2].userPrompt, /앱B 저장 시범/);

  // Verify demo summary prompt builder
  const summaryPrompt = prompts.buildDemoSummaryPrompt({
    demonstration: demoRepo.get("demo_app_a")
  });
  assert.match(summaryPrompt.systemInstruction, /title, userNote/);
  assert.match(summaryPrompt.userPrompt, /btn_search/);
});

test("floating_service records demo, prefills AI-inferred title/note in confirmation dialog, saves demo, and auto-compiles macro", function () {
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
  const controller = floatingService.createFloatingServiceController(env.adapter, {
    createGeminiClient: function () {
      return {
        generateJson: function () {
          return {
            ok: true,
            data: {
              title: "새 메모 작성 및 저장",
              userNote: "메모 내용을 입력하고 저장 버튼을 누르는 시범"
            }
          };
        }
      };
    },
    createConfirmDialog: function () {
      return {
        requestUserInput: function (req) {
          receivedDialogFields = req.fields;
          // User accepts AI title and slightly edits AI note
          return {
            submitted: true,
            values: {
              title: req.fields[0].default,
              userNote: req.fields[1].default + " (날짜별 수정)"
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

  // AI-inferred defaults and multiline note field were passed to the form dialog
  assert.ok(Array.isArray(receivedDialogFields));
  assert.equal(receivedDialogFields[0].default, "새 메모 작성 및 저장");
  assert.equal(receivedDialogFields[1].default, "메모 내용을 입력하고 저장 버튼을 누르는 시범");
  assert.equal(receivedDialogFields[1].multiline, true);

  // Saved in demo_repo with user's edited note
  const savedDemos = controller.getDemoRepo().list();
  assert.equal(savedDemos.length, 1);
  assert.equal(savedDemos[0].title, "새 메모 작성 및 저장");
  assert.equal(savedDemos[0].userNote, "메모 내용을 입력하고 저장 버튼을 누르는 시범 (날짜별 수정)");

  // Auto-compiled into 0-token macro in macro_repo (launch_app + input + tap)
  const macroRepo = macroRepoModule.createMacroRepo(env.adapter);
  const savedMacros = macroRepo.list();
  assert.equal(savedMacros.length, 1);
  assert.equal(savedMacros[0].name, "새 메모 작성 및 저장");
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
  assert.equal(controller.getDemoRepo().list().length, 1);
  assert.equal(macroRepoModule.createMacroRepo(env.adapter).list().length, 1);
});

test("autojs_adapter.ensureDir passes child placeholder to files.ensureDir and resolves consistent cwd paths", function () {
  const prevFiles = global.files;
  const prevEngines = global.engines;
  const ensuredPaths = [];
  const written = {};

  global.engines = {
    myEngine: function () {
      return {
        cwd: function () {
          return "/sdcard/autojs-macro";
        }
      };
    }
  };
  global.files = {
    join: function (a, b) {
      return a.replace(/\/+$/, "") + "/" + b.replace(/^\/+/, "");
    },
    ensureDir: function (p) {
      ensuredPaths.push(p);
      return true;
    },
    write: function (p, content) {
      written[p] = content;
    },
    exists: function (p) {
      return Boolean(written[p]) || p === "/sdcard/autojs-macro/demos";
    },
    read: function (p) {
      return written[p] || "";
    },
    listDir: function (dir) {
      const prefix = dir.replace(/\/+$/, "") + "/";
      return Object.keys(written)
        .filter(function (k) {
          return k.indexOf(prefix) === 0;
        })
        .map(function (k) {
          return k.slice(prefix.length);
        });
    }
  };

  try {
    const adapter = autojsAdapter.createAutoJsAdapter();
    const repo = demoRepoModule.createDemoRepo(adapter);
    repo.save({
      demoSchemaVersion: 1,
      id: "demo_dir_test",
      title: "폴더 생성 테스트",
      userNote: "메모",
      targetPackage: "com.example.dir",
      packages: ["com.example.dir"],
      createdAt: "2026-11-29T03:00:00.000Z",
      steps: [{ seq: 1, eventType: "tap", packageName: "com.example.dir" }]
    });

    assert.ok(ensuredPaths.indexOf("/sdcard/autojs-macro/demos/.keep") !== -1);
    assert.ok(written["/sdcard/autojs-macro/demos/demo_dir_test.json"]);
    assert.equal(repo.list().length, 1);
    assert.equal(repo.list()[0].id, "demo_dir_test");
  } finally {
    if (prevFiles === undefined) {
      delete global.files;
    } else {
      global.files = prevFiles;
    }
    if (prevEngines === undefined) {
      delete global.engines;
    } else {
      global.engines = prevEngines;
    }
  }
});

test("demo_repo falls back to storage mirror when file write throws", function () {
  const adapter = autojsAdapter.createAutoJsAdapter({
    ensureDir: function () {
      return false;
    },
    writeFile: function () {
      throw new Error("EACCES: read-only directory");
    },
    exists: function () {
      return false;
    },
    listFiles: function () {
      return [];
    }
  });

  const repo = demoRepoModule.createDemoRepo(adapter);
  const demo = {
    demoSchemaVersion: 1,
    id: "demo_fallback_1",
    title: "스토리지 폴백 녹화",
    userNote: "메모",
    targetPackage: "com.example.fallback",
    packages: ["com.example.fallback"],
    createdAt: "2026-11-29T04:00:00.000Z",
    steps: [{ seq: 1, eventType: "tap", packageName: "com.example.fallback" }]
  };

  const saved = repo.save(demo);
  assert.equal(saved.ok, true);
  assert.equal(saved.persistedToFile, false);
  assert.equal(saved.persistedToStorage, true);
  assert.equal(repo.exists("demo_fallback_1"), true);
  assert.equal(repo.get("demo_fallback_1").title, "스토리지 폴백 녹화");
  assert.equal(repo.list().length, 1);
  assert.equal(repo.remove("demo_fallback_1"), true);
  assert.equal(repo.list().length, 0);
});

test("stopDemoRecording persists demo and macro immediately even if AI summary fails or cancels", function () {
  const screenTree = {
    packageName: "com.example.instant",
    children: [{ id: "btn_next", text: "다음", clickable: true, bounds: [0, 0, 120, 60] }]
  };
  let workerRan = false;
  const env = createMemoryFileAdapter({
    getWindows: function () {
      return [screenTree];
    },
    getCurrentPackage: function () {
      return "com.example.instant";
    },
    startThread: function (fn) {
      // Simulate deferred worker that throws/cancels during AI summary
      workerRan = true;
      fn();
      return { interrupt: function () {} };
    }
  });

  const controller = floatingService.createFloatingServiceController(env.adapter, {
    createGeminiClient: function () {
      return {
        generateJson: function () {
          const cancelErr = new Error("cancelled during AI summary");
          cancelErr.isCancelledError = true;
          throw cancelErr;
        }
      };
    },
    createConfirmDialog: function () {
      return {
        requestUserInput: function () {
          return { submitted: false, cancelled: true, values: {} };
        }
      };
    }
  });

  controller.start();
  controller.startDemoRecording();
  env.emitAccessibility({
    eventType: 1,
    packageName: "com.example.instant",
    timestamp: 4000,
    source: { id: "btn_next", text: "다음", clickable: true, bounds: [0, 0, 120, 60] }
  });
  const stopRes = controller.stopDemoRecording();

  assert.equal(stopRes.ok, true);
  assert.equal(workerRan, true);
  assert.equal(controller.getDemoRepo().list().length, 1);
  assert.equal(macroRepoModule.createMacroRepo(env.adapter).list().length, 1);
});

test("floating_service saves compiled macro on stopped_before_pay", function () {
  const prevFloaty = Object.getOwnPropertyDescriptor(globalThis, "floaty");
  const prevAndroid = Object.getOwnPropertyDescriptor(globalThis, "android");
  let stepCall = 0;

  try {
    const env = createMemoryFileAdapter({
      getWindows: function () {
        return [
          {
            packageName: "com.example.payapp",
            children: [
              { id: "btn_cart", text: "장바구니", clickable: true, bounds: [10, 10, 200, 70] },
              { id: "btn_pay", text: "결제하기", clickable: true, bounds: [10, 100, 200, 160] }
            ]
          }
        ];
      },
      getCurrentPackage: function () {
        return "com.example.payapp";
      },
      clickCoord: function () {
        return true;
      }
    });

    const settingsStore = require("../src/config/settings").createSettingsStore(env.adapter);
    settingsStore.setApiKey("test-api-key-123");
    settingsStore.updateConfig({ stopBeforePay: true });

    const controller = floatingService.createFloatingServiceController(env.adapter, {
      createGeminiClient: function () {
        return {
          generateJson: function () {
            stepCall += 1;
            const action =
              stepCall === 1
                ? { type: "tap", selector: { nodeIndex: 1 } }
                : { type: "tap", selector: { nodeIndex: 2 } };
            return {
              ok: true,
              data: {
                thought: "진행",
                action: action
              },
              attempts: 1
            };
          }
        };
      }
    });
    controller.handleCommand("결제 직전까지 진행해줘");

    const savedMacros = macroRepoModule.createMacroRepo(env.adapter).list();
    assert.equal(stepCall, 2);
    assert.equal(savedMacros.length, 1);
    assert.equal(savedMacros[0].steps.length, 1);
    assert.deepEqual(savedMacros[0].steps[0].selector, { id: "btn_cart" });
  } finally {
    if (prevFloaty) Object.defineProperty(globalThis, "floaty", prevFloaty);
    if (prevAndroid) Object.defineProperty(globalThis, "android", prevAndroid);
  }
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
    sourceDemoId: demo.id,
    aiGuidance: "테스트 지침",
    now: 1700000099000
  });
  assert.equal(compiled.sourceDemoId, "demo_anchors");
  assert.equal(compiled.aiGuidance, "테스트 지침");
  assert.deepEqual(compiled.steps[1].expectedScreenAnchors, ["장바구니", "주문하기"]);
  assert.deepEqual(compiled.steps[1].expectedNextScreenAnchors, ["결제수단", "총 결제금액"]);
});
