"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const {
  MACRO_SCHEMA_VERSION,
  validateAction,
  validateMacroDefinition
} = require("../src/ai/schemas");
const {
  normalizeSelectorFromSnapshot,
  stripVolatileNodeIndex,
  extractTemplateParamNames,
  countAiSteps,
  compileTraceToMacro,
  compileHybridMacroFromAiOutput
} = require("../src/core/macro_compiler");
const {
  sanitizeMacroId,
  createMacroRepo
} = require("../src/store/macro_repo");

function createMockRepoAdapter() {
  const filesMap = {};
  const adapter = createAutoJsAdapter({
    ensureDir: () => true,
    exists: (p) => Object.prototype.hasOwnProperty.call(filesMap, p),
    readFile: (p) => filesMap[p] || "",
    writeFile: (p, content) => {
      filesMap[p] = String(content);
      return true;
    },
    removeFile: (p) => {
      const existed = Object.prototype.hasOwnProperty.call(filesMap, p);
      delete filesMap[p];
      return existed;
    },
    listFiles: (dir) => {
      const prefix = dir.endsWith("/") ? dir : dir + "/";
      return Object.keys(filesMap)
        .filter((k) => k.startsWith(prefix))
        .map((k) => k.slice(prefix.length));
    }
  });
  return { adapter, filesMap };
}

test("validateMacroDefinition rejects wrong schemaVersion, volatile nodeIndex, and invalid onFailure", () => {
  assert.equal(
    validateMacroDefinition({
      schemaVersion: 99,
      id: "m1",
      name: "bad version",
      steps: [{ type: "finish", resultMessage: "ok" }]
    }).valid,
    false
  );

  assert.equal(
    validateMacroDefinition({
      schemaVersion: MACRO_SCHEMA_VERSION,
      id: "m2",
      name: "has nodeIndex",
      steps: [{ type: "tap", selector: { id: "btn_ok", nodeIndex: 3 } }]
    }).valid,
    false
  );

  assert.equal(
    validateMacroDefinition({
      schemaVersion: MACRO_SCHEMA_VERSION,
      id: "m3",
      name: "bad policy",
      steps: [{ type: "tap", selector: { id: "btn_ok" }, onFailure: "ignore_all" }]
    }).valid,
    false
  );
});

test("compileTraceToMacro strips volatile nodeIndex, normalizes from snapshot priority, filters failed steps, and parameterizes", () => {
  const trace = [
    {
      step: 1,
      packageName: "com.example.meal",
      ok: true,
      action: { type: "tap", selector: { nodeIndex: 4 } },
      resolvedNodeSnapshot: {
        id: "com.example.meal:id/btn_settle",
        text: "정산하기",
        desc: "정산 버튼",
        className: "Button"
      }
    },
    {
      step: 2,
      packageName: "com.example.meal",
      ok: false, // Failed step MUST be filtered out
      action: { type: "tap", selector: { nodeIndex: 99 } },
      resolvedNodeSnapshot: null
    },
    {
      step: 3,
      packageName: "com.example.meal",
      ok: true,
      action: { type: "input", selector: { nodeIndex: 2 }, value: "10000" },
      resolvedNodeSnapshot: {
        id: "",
        text: "",
        desc: "금액 입력창",
        className: "EditText"
      }
    },
    {
      step: 4,
      packageName: "com.example.meal",
      ok: true,
      action: { type: "finish", resultMessage: "완료" },
      resolvedNodeSnapshot: null
    }
  ];

  const compiled = compileTraceToMacro({
    trace,
    id: "meal_settle_v1",
    name: "식권 균등 정산",
    paramRules: [{ paramName: "totalAmount", matchValue: "10000", type: "number", required: true }],
    now: 1700000000000
  });

  assert.equal(compiled.schemaVersion, 1);
  assert.equal(compiled.targetPackage, "com.example.meal");
  assert.equal(compiled.steps.length, 3); // Failed step 2 omitted
  assert.equal(compiled.steps[0].selector.nodeIndex, undefined);
  assert.equal(compiled.steps[0].selector.id, "com.example.meal:id/btn_settle");
  assert.equal(compiled.steps[1].selector.nodeIndex, undefined);
  assert.equal(compiled.steps[1].selector.desc, "금액 입력창");
  assert.equal(compiled.steps[1].value, "{{totalAmount}}");
  assert.equal(compiled.params.some((p) => p.name === "totalAmount"), true);
  assert.equal(validateMacroDefinition(compiled).valid, true);
});

test("compileTraceToMacro throws UNSTABLE_SELECTOR when nodeIndex has no snapshot fallback", () => {
  assert.throws(
    () =>
      compileTraceToMacro({
        trace: [
          {
            step: 1,
            ok: true,
            action: { type: "tap", selector: { nodeIndex: 1 } },
            resolvedNodeSnapshot: { id: "", text: "", desc: "", className: "" }
          }
        ]
      }),
    (err) => err && err.code === "UNSTABLE_SELECTOR"
  );

  // Direct helper checks
  assert.deepEqual(
    normalizeSelectorFromSnapshot({ nodeIndex: 5 }, { text: "확인", desc: "ok" }),
    { text: "확인" }
  );
  assert.deepEqual(stripVolatileNodeIndex({ a: { nodeIndex: 1, id: "x" } }), { a: { id: "x" } });
  assert.deepEqual(extractTemplateParamNames({ v: "{{amount}}", s: "hi {{user.name}}" }), [
    "amount",
    "user"
  ]);
});

test("macro_repo supports CRUD, rejects path traversal IDs, and skips corrupted JSON files", () => {
  const { adapter, filesMap } = createMockRepoAdapter();
  const repo = createMacroRepo(adapter, { macroDir: "macros" });

  // Path traversal rejection
  assert.throws(() => sanitizeMacroId("../etc/passwd"), (err) => err && err.code === "INVALID_MACRO_ID");
  assert.throws(() => sanitizeMacroId("a/b"), (err) => err && err.code === "INVALID_MACRO_ID");
  assert.throws(() => sanitizeMacroId("a\\b"), (err) => err && err.code === "INVALID_MACRO_ID");

  const validMacro = {
    schemaVersion: 1,
    id: "meal_fast_1",
    name: "식권 빠른 실행",
    targetPackage: "com.example.meal",
    createdAt: "2026-11-28T10:00:00.000Z",
    params: [],
    steps: [{ type: "tap", selector: { id: "btn_go" }, onFailure: "ai_heal" }]
  };

  const saved = repo.save(validMacro);
  assert.equal(saved.ok, true);
  assert.equal(repo.exists("meal_fast_1"), true);
  assert.deepEqual(repo.get("meal_fast_1"), validMacro);

  // Inject corrupted JSON file alongside valid macro
  filesMap["macros/corrupted.json"] = "{broken json";
  const listed = repo.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, "meal_fast_1");

  assert.equal(repo.remove("meal_fast_1"), true);
  assert.equal(repo.exists("meal_fast_1"), false);
  assert.equal(repo.get("meal_fast_1"), null);
});

test("compileTraceToMacro omits one-time clarify_once ask_user steps but retains runtime_param ask_user steps", () => {
  const trace = [
    {
      step: 1,
      packageName: "com.example.meal",
      ok: true,
      action: {
        type: "ask_user",
        promptMessage: "동명이인이 있습니다. 어느 김철수인가요?",
        askPurpose: "clarify_once",
        fields: [{ name: "targetPerson", label: "대상 선택", options: ["김철수(개발)", "김철수(디자인)"] }]
      }
    },
    {
      step: 2,
      packageName: "com.example.meal",
      ok: true,
      action: {
        type: "ask_user",
        promptMessage: "이번 결제 총액을 입력하세요.",
        askPurpose: "runtime_param",
        fields: [{ name: "totalAmount", label: "총 금액", type: "number" }]
      }
    },
    {
      step: 3,
      packageName: "com.example.meal",
      ok: true,
      action: { type: "tap", selector: { nodeIndex: 2 } },
      resolvedNodeSnapshot: { id: "row_dev_kim", text: "김철수(개발)", desc: "", className: "TextView" }
    },
    {
      step: 4,
      packageName: "com.example.meal",
      ok: true,
      action: { type: "finish", resultMessage: "완료" }
    }
  ];

  const compiled = compileTraceToMacro({
    name: "동명이인 정산",
    trace
  });

  // clarify_once step omitted, runtime_param step kept
  assert.equal(compiled.steps.length, 3);
  assert.equal(compiled.steps[0].type, "ask_user");
  assert.equal(compiled.steps[0].askPurpose, "runtime_param");
  assert.equal(compiled.steps[1].type, "tap");
  assert.deepEqual(compiled.steps[1].selector, { id: "row_dev_kim" });
  assert.equal(compiled.steps[2].type, "finish");

  const validation = validateMacroDefinition(compiled);
  assert.equal(validation.valid, true, validation.errors.join("; "));
});

test("compileTraceToMacro sanitizes extraneous Gemini fields, supports bounds fallback, and skips unstable wait_for/assert", () => {
  const trace = [
    {
      step: 1,
      packageName: "com.example.app",
      ok: true,
      action: {
        type: "launch_app",
        packageName: "com.example.app",
        selector: null,
        timeoutMs: 0
      }
    },
    {
      step: 2,
      packageName: "com.example.app",
      ok: true,
      action: {
        type: "tap",
        selector: { nodeIndex: 5 },
        containerSelector: { nodeIndex: 2 },
        totalSummarySelector: {}
      },
      resolvedNodeSnapshot: {
        id: "",
        text: "",
        desc: "",
        className: "",
        bounds: [10, 20, 110, 80]
      }
    },
    {
      step: 3,
      packageName: "com.example.app",
      ok: true,
      action: {
        type: "assert",
        selector: {},
        exists: false
      },
      resolvedNodeSnapshot: null
    },
    {
      step: 4,
      packageName: "com.example.app",
      ok: true,
      action: {
        type: "finish",
        selector: {},
        timeoutMs: 0,
        resultMessage: "완료"
      }
    }
  ];

  const compiled = compileTraceToMacro({
    name: "정규화 테스트",
    trace,
    now: 1700000010000
  });

  assert.equal(compiled.steps.length, 3);
  assert.equal(compiled.steps[0].type, "launch_app");
  assert.equal(compiled.steps[0].selector, undefined);
  assert.equal(compiled.steps[0].timeoutMs, 8000);
  assert.equal(compiled.steps[1].type, "tap");
  assert.deepEqual(compiled.steps[1].selector, { bounds: [10, 20, 110, 80] });
  assert.equal(compiled.steps[1].containerSelector, undefined);
  assert.equal(compiled.steps[1].totalSummarySelector, undefined);
  assert.equal(compiled.steps[2].type, "finish");
  assert.equal(compiled.steps[2].selector, undefined);
  assert.equal(validateMacroDefinition(compiled).valid, true);
});

test("macro_repo falls back to storage mirror when file write fails or throws", () => {
  const adapter = createAutoJsAdapter({
    ensureDir: () => false,
    writeFile: () => {
      throw new Error("EACCES: permission denied");
    },
    exists: () => false,
    listFiles: () => []
  });

  const repo = createMacroRepo(adapter, { macroDir: "macros" });
  const macro = {
    schemaVersion: 1,
    id: "fallback_macro_1",
    name: "폴백 매크로",
    targetPackage: "com.example.app",
    createdAt: "2026-11-29T10:00:00.000Z",
    params: [],
    steps: [{ type: "tap", selector: { text: "확인" }, onFailure: "ai_heal" }]
  };

  const saved = repo.save(macro);
  assert.equal(saved.ok, true);
  assert.equal(saved.persistedToFile, false);
  assert.equal(saved.persistedToStorage, true);
  assert.equal(repo.exists("fallback_macro_1"), true);
  assert.deepEqual(repo.get("fallback_macro_1"), macro);
  assert.equal(repo.list().length, 1);
  assert.equal(repo.remove("fallback_macro_1"), true);
  assert.equal(repo.list().length, 0);
});

test("ai_step is allowed in macro definitions but rejected in real-time agent steps, and compileHybridMacroFromAiOutput compiles valid hybrid macro", () => {
  // Real-time agent step must reject ai_step
  const agentStepRes = validateAction({
    type: "ai_step",
    instruction: "화면에서 정산 금액을 계산해 입력한다"
  });
  assert.equal(agentStepRes.valid, false);

  // Macro step accepts ai_step
  const macroStepRes = validateAction(
    {
      type: "ai_step",
      instruction: "화면에서 정산 금액을 계산해 입력한다",
      maxSteps: 6
    },
    { forbidNodeIndex: true, allowMacroSteps: true }
  );
  assert.equal(macroStepRes.valid, true);

  const compiled = compileHybridMacroFromAiOutput({
    aiData: {
      name: "정산 하이브리드 매크로",
      params: [{ name: "totalAmount", type: "number", required: true }],
      stepsJson: JSON.stringify([
        {
          type: "tap",
          selector: { id: "btn_start", nodeIndex: 3 },
          expectedScreenAnchors: ["홈", "정산하기"]
        },
        {
          type: "ai_step",
          instruction: "잔액을 읽고 {{totalAmount}}원 균등 정산 금액을 입력해줘",
          maxSteps: 10,
          stopCondition: "확인 버튼이 활성화될 때"
        },
        {
          type: "tap",
          selector: { text: "확인" }
        }
      ])
    },
    demonstration: {
      id: "demo_meal_1",
      title: "식권 정산 녹화",
      targetPackage: "com.example.meal",
      steps: [{ seq: 1, eventType: "tap" }]
    },
    guidance: "금액 입력 구간에서 AI가 균등 정산 계산",
    now: 1700000123000
  });

  assert.equal(compiled.schemaVersion, MACRO_SCHEMA_VERSION);
  assert.equal(compiled.targetPackage, "com.example.meal");
  assert.equal(compiled.sourceDemoId, "demo_meal_1");
  assert.equal(compiled.aiGuidance, "금액 입력 구간에서 AI가 균등 정산 계산");
  assert.equal(compiled.steps[0].selector.nodeIndex, undefined);
  assert.deepEqual(compiled.steps[0].expectedScreenAnchors, ["홈", "정산하기"]);
  assert.equal(compiled.steps[1].type, "ai_step");
  assert.equal(compiled.steps[1].maxSteps, 10);
  assert.equal(countAiSteps(compiled), 1);
  assert.equal(compiled.params.some((p) => p.name === "totalAmount"), true);
  assert.equal(validateMacroDefinition(compiled).valid, true);
});

test("validateAction validates input.inputMethod and compiler preserves valid inputMethod", () => {
  const validKb = validateAction({
    type: "input",
    selector: { id: "et_code" },
    value: "1234",
    inputMethod: "keyboard"
  });
  assert.equal(validKb.valid, true);

  const invalidMethod = validateAction({
    type: "input",
    selector: { id: "et_code" },
    value: "1234",
    inputMethod: "shell"
  });
  assert.equal(invalidMethod.valid, false);
  assert.ok(invalidMethod.errors.some((e) => e.includes("inputMethod")));

  const compiled = compileTraceToMacro({
    name: "키보드 입력 테스트",
    trace: [
      {
        ok: true,
        packageName: "com.example.app",
        action: {
          type: "input",
          selector: { id: "et_code" },
          value: "1234",
          inputMethod: "keyboard"
        },
        resolvedNodeSnapshot: { id: "et_code", className: "android.widget.EditText" }
      }
    ]
  });
  assert.equal(compiled.steps[0].inputMethod, "keyboard");
  assert.equal(validateMacroDefinition(compiled).valid, true);
});
