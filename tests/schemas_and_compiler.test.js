"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { MACRO_SCHEMA_VERSION, validateMacroDefinition } = require("../src/ai/schemas");
const {
  normalizeSelectorFromSnapshot,
  stripVolatileNodeIndex,
  extractTemplateParamNames,
  compileTraceToMacro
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
