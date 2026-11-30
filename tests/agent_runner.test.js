"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { createCancellationToken } = require("../src/safety/guardrails");
const {
  MACRO_SCHEMA_VERSION,
  buildAgentStepResponseSchema,
  validateAction,
  validateMacroDefinition
} = require("../src/ai/schemas");
const {
  summarizeHistory,
  summarizeDemonstration,
  buildAgentStepPrompt
} = require("../src/ai/prompts");
const { createConfirmDialog } = require("../src/ui/confirm_dialog");
const {
  resolveTemplateDeep,
  createStuckDetector,
  runAgentTask,
  healStep
} = require("../src/core/agent_runner");

function makeScriptedGeminiClient(responses) {
  let idx = 0;
  const promptsSeen = [];
  return {
    promptsSeen,
    generateJson: (req) => {
      promptsSeen.push(req);
      const data = responses[idx < responses.length ? idx : responses.length - 1];
      idx += 1;
      return { ok: true, data, status: 200, attempts: 1 };
    }
  };
}

test("schemas validate 13 DSL actions, reject non-whitelisted compute, and forbid nodeIndex in saved macros", () => {
  assert.equal(
    validateAction({ type: "tap", selector: { nodeIndex: 2 } }).valid,
    true
  );
  assert.equal(
    validateAction({ type: "compute", expressionType: "eval_js", saveAs: "x" }).valid,
    false
  );
  assert.equal(
    validateAction({ type: "compute", expressionType: "water_fill_equalize", saveAs: "plan" }).valid,
    true
  );

  // Saved macro with volatile nodeIndex MUST be rejected
  const badMacro = validateMacroDefinition({
    schemaVersion: MACRO_SCHEMA_VERSION,
    id: "m1",
    name: "식권 정산",
    steps: [{ type: "tap", selector: { nodeIndex: 1 } }]
  });
  assert.equal(badMacro.valid, false);

  // Saved macro with stable selector passes
  const goodMacro = validateMacroDefinition({
    schemaVersion: MACRO_SCHEMA_VERSION,
    id: "m1",
    name: "식권 정산",
    params: [{ name: "totalAmount", type: "number", required: true }],
    steps: [{ type: "tap", selector: { id: "btn_start" }, onFailure: "ai_heal" }]
  });
  assert.equal(goodMacro.valid, true);
});

test("prompts apply sliding window history and inject vars summary and stuckFeedback", () => {
  const history = [];
  for (let i = 1; i <= 12; i += 1) {
    history.push({ step: i, action: { type: "tap", selector: { text: `btn_${i}` } }, ok: true });
  }
  const summary = summarizeHistory(history, 4);
  assert.ok(summary.includes("8 earlier steps omitted"));
  assert.ok(summary.includes("Step 12:"));
  assert.equal(summary.includes("Step 1:"), false);

  const prompt = buildAgentStepPrompt({
    goal: "정산 실행",
    screenDump: { packageName: "com.example.meal", screenHash: "abcd1234", tree: [] },
    history,
    vars: { totalAmount: 10000 },
    stuckFeedback: "Change strategy now"
  });
  assert.ok(prompt.userPrompt.includes("totalAmount"));
  assert.ok(prompt.userPrompt.includes("Change strategy now"));
});

test("runAgentTask executes multi-step flow and records resolvedNodeSnapshot in trace", () => {
  let screen = 1;
  const adapter = createAutoJsAdapter({
    now: () => 1000,
    getWindows: () => {
      if (screen === 1) {
        return [
          {
            packageName: "com.example.meal",
            children: [
              {
                packageName: "com.example.meal",
                id: "com.example.meal:id/btn_go",
                text: "정산 시작",
                clickable: true,
                bounds: [100, 500, 500, 600],
                click: () => {
                  screen = 2;
                  return true;
                }
              }
            ]
          }
        ];
      }
      return [
        {
          packageName: "com.example.meal",
          children: [
            {
              packageName: "com.example.meal",
              text: "정산 완료 화면",
              bounds: [100, 200, 600, 300]
            }
          ]
        }
      ];
    }
  });

  const gemini = makeScriptedGeminiClient([
    { thought: "Tap start button", action: { type: "tap", selector: { nodeIndex: 1 } } },
    { thought: "Done", action: { type: "finish", resultMessage: "완료되었습니다" } }
  ]);

  const res = runAgentTask({
    goal: "정산 시작 눌러줘",
    adapter,
    geminiClient: gemini,
    config: { maxSteps: 10, maxApiCalls: 10, piiMaskingEnabled: true }
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, "finished");
  assert.equal(res.trace.length, 2);
  assert.equal(res.trace[0].resolvedNodeSnapshot.id, "com.example.meal:id/btn_go");
  assert.equal(res.trace[0].resolvedNodeSnapshot.text, "정산 시작");
});

test("runAgentTask enforces maxSteps and maxApiCalls limits", () => {
  const adapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [{ packageName: "com.example.meal", text: "대기", clickable: true, click: () => true }]
      }
    ]
  });

  const loopingGemini = makeScriptedGeminiClient([
    { thought: "loop", action: { type: "back", count: 1 } }
  ]);

  const budgetRes = runAgentTask({
    goal: "loop",
    adapter: createAutoJsAdapter({
      getWindows: adapter.getWindows,
      back: () => true
    }),
    geminiClient: loopingGemini,
    config: { maxSteps: 10, maxApiCalls: 2 }
  });
  assert.equal(budgetRes.ok, false);
  assert.equal(budgetRes.status, "budget_exceeded");
  assert.equal(budgetRes.apiCalls, 2);
});

test("Stuck detector injects feedback on 3rd repeat and aborts on 2nd consecutive recovery failure", () => {
  const detector = createStuckDetector({ threshold: 3, maxRecoveryFailures: 2 });
  const act = { type: "tap", selector: { text: "안눌리는버튼" } };

  assert.equal(detector.record("hash1", act).isStuck, false);
  assert.equal(detector.record("hash1", act).isStuck, false);
  const firstStuck = detector.record("hash1", act);
  assert.equal(firstStuck.isStuck, true);
  assert.equal(firstStuck.shouldAbort, false);
  assert.ok(firstStuck.feedback.length > 0);

  assert.equal(detector.record("hash1", act).isStuck, false);
  assert.equal(detector.record("hash1", act).isStuck, false);
  const secondStuck = detector.record("hash1", act);
  assert.equal(secondStuck.isStuck, true);
  assert.equal(secondStuck.shouldAbort, true);
});

test("runAgentTask stops before pay on sensitive tap and blocks blockedPackages", () => {
  let payClicked = false;
  const adapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [
          {
            packageName: "com.example.meal",
            text: "최종 결제하기",
            clickable: true,
            bounds: [100, 1800, 900, 1950],
            click: () => {
              payClicked = true;
              return true;
            }
          }
        ]
      }
    ]
  });

  const confirmDialog = createConfirmDialog({
    uiPresenter: {
      presentApproval: (req) => ({
        approved: false,
        stoppedBeforePay: Boolean(req.stopBeforePay),
        reason: "stop_before_pay"
      })
    }
  });

  const gemini = makeScriptedGeminiClient([
    { thought: "Tap pay", action: { type: "tap", selector: { text: "최종 결제하기" } } }
  ]);

  const stopRes = runAgentTask({
    goal: "결제해줘",
    adapter,
    geminiClient: gemini,
    confirmDialog,
    config: { stopBeforePay: true }
  });

  assert.equal(stopRes.ok, false);
  assert.equal(stopRes.status, "stopped_before_pay");
  assert.equal(payClicked, false);

  // Blocked package immediately halts before calling Gemini
  const blockedAdapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.kakaobank.channel",
        children: [{ packageName: "com.kakaobank.channel", text: "이체" }]
      }
    ]
  });
  const blockedGemini = makeScriptedGeminiClient([]);
  const blockedRes = runAgentTask({
    goal: "이체해줘",
    adapter: blockedAdapter,
    geminiClient: blockedGemini,
    config: { blockedPackages: ["com.kakaobank.channel"] }
  });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.status, "blocked");
  assert.equal(blockedGemini.promptsSeen.length, 0);
});

test("runAgentTask E2E: ask_user -> scan_scroll_list -> compute(water_fill_equalize) -> apply_scroll_inputs -> finish", () => {
  const inputValues = {};
  let clock = 1000;

  const adapter = createAutoJsAdapter({
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
    },
    getWindows: () => {
      const sum = (Number(inputValues["김철수::개발팀"]) || 0) + (Number(inputValues["이영희::기획팀"]) || 0);
      return [
        {
          packageName: "com.example.meal",
          children: [
            {
              packageName: "com.example.meal",
              id: "com.example.meal:id/rv_list",
              scrollable: true,
              bounds: [0, 200, 1080, 1200],
              scrollForward: () => false,
              scrollBackward: () => false,
              children: [
                {
                  packageName: "com.example.meal",
                  bounds: [0, 200, 1080, 400],
                  children: [
                    { packageName: "com.example.meal", id: "com.example.meal:id/tv_name", text: "김철수" },
                    { packageName: "com.example.meal", id: "com.example.meal:id/tv_dept", text: "개발팀" },
                    { packageName: "com.example.meal", id: "com.example.meal:id/tv_balance", text: "15,000원" },
                    {
                      packageName: "com.example.meal",
                      id: "com.example.meal:id/et_amount",
                      editable: true,
                      text: inputValues["김철수::개발팀"] || "",
                      bounds: [600, 220, 1000, 360],
                      performAction: () => true,
                      setText: (v) => {
                        inputValues["김철수::개발팀"] = v;
                        return true;
                      }
                    }
                  ]
                },
                {
                  packageName: "com.example.meal",
                  bounds: [0, 420, 1080, 620],
                  children: [
                    { packageName: "com.example.meal", id: "com.example.meal:id/tv_name", text: "이영희" },
                    { packageName: "com.example.meal", id: "com.example.meal:id/tv_dept", text: "기획팀" },
                    { packageName: "com.example.meal", id: "com.example.meal:id/tv_balance", text: "11,000원" },
                    {
                      packageName: "com.example.meal",
                      id: "com.example.meal:id/et_amount",
                      editable: true,
                      text: inputValues["이영희::기획팀"] || "",
                      bounds: [600, 440, 1000, 580],
                      performAction: () => true,
                      setText: (v) => {
                        inputValues["이영희::기획팀"] = v;
                        return true;
                      }
                    }
                  ]
                }
              ]
            },
            {
              packageName: "com.example.meal",
              id: "com.example.meal:id/tv_total",
              text: `합계: ${sum}원`,
              bounds: [0, 1300, 1080, 1400]
            }
          ]
        }
      ];
    }
  });

  const confirmDialog = createConfirmDialog({
    uiPresenter: {
      presentInput: () => ({
        submitted: true,
        values: { totalAmount: "10000" }
      })
    }
  });

  const itemRule = {
    fields: { name: { id: "tv_name" }, dept: { id: "tv_dept" }, balance: { id: "tv_balance" } },
    keyFields: ["name", "dept"],
    valueField: "balance",
    inputSelector: { id: "et_amount" }
  };

  const gemini = makeScriptedGeminiClient([
    {
      thought: "Ask total amount",
      action: { type: "ask_user", promptMessage: "총 결제 금액?", fields: [{ name: "totalAmount" }] }
    },
    {
      thought: "Scan balances",
      action: {
        type: "scan_scroll_list",
        containerSelector: { id: "rv_list" },
        itemRule,
        saveAs: "scannedBalances"
      }
    },
    {
      thought: "Compute equalized payments",
      action: {
        type: "compute",
        expressionType: "water_fill_equalize",
        inputVars: { balances: "scannedBalances", totalAmount: "{{totalAmount}}" },
        params: { unit: 100 },
        saveAs: "paymentPlan"
      }
    },
    {
      thought: "Apply payments to scroll inputs",
      action: {
        type: "apply_scroll_inputs",
        containerSelector: { id: "rv_list" },
        itemRule,
        dataVar: "paymentPlan",
        totalSummarySelector: { id: "tv_total" },
        expectedTotal: "{{totalAmount}}"
      }
    },
    {
      thought: "All inputs applied and verified",
      action: { type: "finish", resultMessage: "식권 정산 입력 완료" }
    }
  ]);

  const res = runAgentTask({
    goal: "식권 잔액 균등 정산",
    adapter,
    geminiClient: gemini,
    confirmDialog,
    config: { maxSteps: 10, maxApiCalls: 10 },
    settleOptions: { intervalMs: 10, timeoutMs: 100 }
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, "finished");
  // 15000 & 11000 draining 10000 -> 7000 & 3000 (both left with 8000!)
  assert.equal(inputValues["김철수::개발팀"], "7000");
  assert.equal(inputValues["이영희::기획팀"], "3000");
});

test("runAgentTask respects CancellationToken and healStep recovers from unexpected popup", () => {
  const token = createCancellationToken();
  token.cancel("stop_button");

  assert.throws(
    () =>
      runAgentTask({
        goal: "test cancel",
        adapter: createAutoJsAdapter({ getWindows: () => [] }),
        geminiClient: makeScriptedGeminiClient([]),
        token
      }),
    (err) => err && err.isCancelledError === true
  );

  // healStep dismisses popup
  let popupClosed = false;
  const popupAdapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [
          {
            packageName: "com.example.meal",
            text: "닫기",
            clickable: true,
            bounds: [400, 1000, 600, 1100],
            click: () => {
              popupClosed = true;
              return true;
            }
          }
        ]
      }
    ]
  });

  const healRes = healStep({
    goal: "정산 진행",
    failedStep: { type: "tap", selector: { id: "btn_next" } },
    failureReason: "node_not_found",
    adapter: popupAdapter,
    geminiClient: makeScriptedGeminiClient([
      { thought: "Dismiss ad popup", action: { type: "tap", selector: { text: "닫기" } } }
    ])
  });

  assert.equal(healRes.ok, true);
  assert.equal(popupClosed, true);
  assert.deepEqual(resolveTemplateDeep({ a: "{{x}}", b: "total={{x}}" }, { x: 500 }), {
    a: 500,
    b: "total=500"
  });
});

test("buildAgentStepResponseSchema includes complex action fields and normalizes *Json strings", () => {
  const schema = buildAgentStepResponseSchema();
  const actProps = schema.properties.action.properties;
  assert.ok(actProps.containerSelector);
  assert.ok(actProps.totalSummarySelector);
  assert.ok(actProps.scrollToTop);
  assert.ok(actProps.expectedTotal);
  assert.ok(actProps.fields);
  assert.equal(actProps.itemRuleJson.type, "STRING");
  assert.equal(actProps.inputVarsJson.type, "STRING");
  assert.equal(actProps.paramsJson.type, "STRING");

  const action = {
    type: "compute",
    expressionType: "water_fill_equalize",
    inputVarsJson: JSON.stringify({ balances: "scanned", totalAmount: 10000 }),
    paramsJson: JSON.stringify({ unit: 100 }),
    saveAs: "plan"
  };
  const validRes = validateAction(action);
  assert.equal(validRes.valid, true);
  assert.deepEqual(action.inputVars, { balances: "scanned", totalAmount: 10000 });
  assert.deepEqual(action.params, { unit: 100 });

  const badJsonRes = validateAction({
    type: "scan_scroll_list",
    saveAs: "rows",
    itemRuleJson: "{not-valid-json"
  });
  assert.equal(badJsonRes.valid, false);
});

test("healStep blocks blockedPackages before calling Gemini API", () => {
  const blockedAdapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "viva.republica.toss",
        children: [{ packageName: "viva.republica.toss", text: "송금" }]
      }
    ]
  });
  const gemini = makeScriptedGeminiClient([
    { thought: "should never run", action: { type: "back" } }
  ]);

  const res = healStep({
    goal: "복구",
    failedStep: { type: "tap", selector: { text: "확인" } },
    adapter: blockedAdapter,
    geminiClient: gemini,
    config: { blockedPackages: ["viva.republica.toss"] }
  });

  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
  assert.equal(res.reason, "blocked_package");
  assert.equal(gemini.promptsSeen.length, 0);
});

test("runAgentTask emits onProgress phases (observe, think, think_status, think_done, act, step_done)", () => {
  const events = [];
  const adapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [{ packageName: "com.example.meal", text: "완료" }]
      }
    ]
  });
  const baseGemini = makeScriptedGeminiClient([
    { thought: "Finish immediately", action: { type: "finish", resultMessage: "done" } }
  ]);
  const gemini = {
    generateJson: (opts) => {
      if (typeof opts.onStatus === "function") {
        opts.onStatus({ type: "request_start", model: "gemini-2.5-flash", attempt: 1, maxAttempts: 4 });
        opts.onStatus({ type: "request_done", model: "gemini-2.5-flash", attempt: 1, status: 200, durationMs: 320 });
      }
      return baseGemini.generateJson(opts);
    }
  };

  const res = runAgentTask({
    goal: "테스트",
    adapter,
    geminiClient: gemini,
    config: { maxSteps: 5, maxApiCalls: 5, model: "gemini-2.5-flash" },
    onProgress: (evt) => events.push(evt)
  });

  assert.equal(res.ok, true);
  assert.deepEqual(
    events.map((e) => e.phase),
    ["observe", "think", "think_status", "think_status", "think_done", "act", "step_done"]
  );
  assert.equal(events[0].source, "agent");
  assert.equal(events[0].nodeCount, 1);
  assert.equal(events[2].apiEvent.type, "request_start");
  assert.equal(events[3].apiEvent.type, "request_done");
  assert.equal(events[4].valid, true);
  assert.equal(events[6].ok, true);
});

test("ask_user schema, systemInstruction, and confirm_dialog multiple-choice dialogs.select work end-to-end", () => {
  const schema = buildAgentStepResponseSchema();
  const actionProps = schema.properties.action.properties;
  assert.ok(actionProps.askPurpose, "responseSchema should expose askPurpose");
  assert.deepEqual(actionProps.askPurpose.enum, ["clarify_once", "runtime_param"]);
  assert.ok(actionProps.fields.items.properties.options, "responseSchema fields should expose options");

  assert.equal(
    validateAction({
      type: "ask_user",
      promptMessage: "어떤 메뉴를 누를까요?",
      askPurpose: "clarify_once",
      fields: [{ name: "menu", options: ["점심식권", "저녁식권"] }]
    }).valid,
    true
  );
  assert.equal(
    validateAction({
      type: "ask_user",
      promptMessage: "질문",
      askPurpose: "invalid_purpose"
    }).valid,
    false
  );

  const prompt = buildAgentStepPrompt({
    goal: "식권 결제",
    screenDump: { packageName: "com.example.meal", screenHash: "h1", tree: [] },
    history: [],
    vars: {}
  });
  assert.equal(prompt.systemInstruction.includes("ask_user"), true);
  assert.equal(prompt.systemInstruction.includes("clarify_once"), true);
  assert.equal(prompt.systemInstruction.includes("options"), true);

  // Test native dialogs.select path in confirm_dialog.requestUserInput
  const prevDialogs = global.dialogs;
  const selectCalls = [];
  const rawCalls = [];
  try {
    global.dialogs = {
      select: (title, items) => {
        selectCalls.push({ title, items });
        return 1; // choose second option
      },
      rawInput: (title, defVal) => {
        rawCalls.push({ title, defVal });
        return "35000";
      }
    };

    const dlg = createConfirmDialog({});
    const res = dlg.requestUserInput({
      promptMessage: "확인 필요",
      fields: [
        { name: "menu", label: "식권 종류", options: ["점심식권", "저녁식권"] },
        { name: "amount", label: "결제 금액", default: "10000" }
      ]
    });

    assert.equal(res.submitted, true);
    assert.deepEqual(res.values, { menu: "저녁식권", amount: "35000" });
    assert.equal(selectCalls.length, 1);
    assert.equal(selectCalls[0].title.includes("확인 필요"), true);
    assert.deepEqual(selectCalls[0].items, ["점심식권", "저녁식권"]);
    assert.equal(rawCalls.length, 1);

    // Cancelled selection returns cancelled: true
    global.dialogs.select = () => -1;
    const cancelRes = dlg.requestUserInput({
      promptMessage: "선택",
      fields: [{ name: "menu", options: ["A", "B"] }]
    });
    assert.equal(cancelRes.submitted, false);
    assert.equal(cancelRes.cancelled, true);
  } finally {
    if (prevDialogs === undefined) {
      delete global.dialogs;
    } else {
      global.dialogs = prevDialogs;
    }
  }
});

test("runAgentTask and healStep automatically escalate to vision capture after node_not_found even on labeled screens, and summarizeDemonstration includes bounds", () => {
  let captureCalls = 0;
  let step2ImageAttached = false;
  const visionCapture = {
    captureScreenBase64: () => {
      captureCalls += 1;
      return { ok: true, base64: "ZmFrZV9pbWFnZQ==", mimeType: "image/jpeg" };
    }
  };

  let clickedSearch = false;
  const adapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [
          { packageName: "com.example.meal", text: "식권 목록", bounds: [20, 40, 200, 90] },
          {
            packageName: "com.example.meal",
            className: "ImageView",
            clickable: true,
            bounds: [900, 40, 980, 100],
            click: () => {
              clickedSearch = true;
              return true;
            }
          }
        ]
      }
    ]
  });

  let turn = 0;
  const geminiClient = {
    generateJson: (req) => {
      turn += 1;
      if (turn === 1) {
        assert.equal(Boolean(req.imageBase64), false);
        return {
          ok: true,
          data: {
            thought: "Try clicking text 검색 without needVision",
            action: { type: "tap", selector: { text: "검색" } }
          }
        };
      }
      if (turn === 2) {
        step2ImageAttached = Boolean(req.imageBase64);
        return {
          ok: true,
          data: {
            thought: "Saw search icon in screenshot, tap by bounds",
            action: { type: "tap", selector: { className: "ImageView", bounds: [900, 40, 980, 100] } }
          }
        };
      }
      return {
        ok: true,
        data: {
          thought: "Done",
          action: { type: "finish", resultMessage: "검색 진입 완료" }
        }
      };
    }
  };

  const agentRes = runAgentTask({
    goal: "검색 아이콘 누르기",
    adapter,
    geminiClient,
    visionCapture,
    demonstration: {
      demoSchemaVersion: 1,
      id: "demo_search_icon",
      title: "검색 시범",
      targetPackage: "com.example.meal",
      steps: [
        {
          seq: 1,
          eventType: "tap",
          targetSnapshot: { className: "ImageView", bounds: [900, 40, 980, 100] }
        }
      ]
    },
    config: { maxSteps: 5, maxApiCalls: 5 }
  });

  assert.equal(agentRes.ok, true);
  assert.equal(clickedSearch, true);
  assert.equal(step2ImageAttached, true);
  assert.equal(captureCalls >= 1, true);

  // summarizeDemonstration includes bounds
  const demoSummary = summarizeDemonstration({
    title: "아이콘 시범",
    steps: [{ seq: 1, eventType: "tap", targetSnapshot: { className: "ImageView", bounds: [10, 20, 50, 60] } }]
  });
  assert.equal(demoSummary.includes("bounds=[10,20,50,60]"), true);

  // healStep also captures vision automatically on node_not_found even when screen has labeled text
  let healImageAttached = false;
  const healRes = healStep({
    goal: "검색 아이콘 복구",
    failedStep: { type: "tap", selector: { text: "검색" } },
    failureReason: "node_not_found",
    adapter,
    visionCapture,
    geminiClient: {
      generateJson: (req) => {
        healImageAttached = Boolean(req.imageBase64);
        return {
          ok: true,
          data: {
            thought: "Tap search icon via bounds",
            replacesFailedStep: true,
            continueHealing: false,
            action: { type: "tap", selector: { className: "ImageView", bounds: [900, 40, 980, 100] } }
          }
        };
      }
    }
  });
  assert.equal(healRes.ok, true);
  assert.equal(healImageAttached, true);
});


test("runAgentTask pauses on user input during think and re-observes instead of executing stale action", () => {
  const token = createCancellationToken();
  let llmCalls = 0;
  let tapCalls = 0;
  let pauseSleeps = 0;

  const adapter = createAutoJsAdapter({
    sleep: () => {
      if (token.isPaused()) {
        pauseSleeps += 1;
        if (pauseSleeps === 2) {
          token.resume();
        }
      }
    },
    getRootNode: () => ({
      packageName: "com.example.app",
      bounds: [0, 0, 1080, 2400],
      children: [
        {
          text: "확인",
          id: "btn_ok",
          className: "android.widget.Button",
          clickable: true,
          bounds: [10, 10, 200, 100],
          click: () => {
            tapCalls += 1;
            return true;
          }
        }
      ]
    })
  });

  const geminiClient = {
    generateJson: () => {
      llmCalls += 1;
      if (llmCalls === 1) {
        // User touches screen while LLM is thinking on step 1
        token.pause("user_input");
        return {
          ok: true,
          data: {
            thought: "Stale tap before user intervened",
            action: { type: "tap", selector: { id: "btn_ok" } }
          }
        };
      }
      return {
        ok: true,
        data: {
          thought: "User already handled it, finish now",
          action: { type: "finish", resultMessage: "완료" }
        }
      };
    }
  };

  const res = runAgentTask({
    goal: "확인 누르기",
    adapter,
    geminiClient,
    token,
    config: { maxSteps: 5, piiMaskingEnabled: false }
  });

  assert.equal(res.ok, true);
  assert.equal(pauseSleeps, 2);
  assert.equal(llmCalls, 2);
  assert.equal(tapCalls, 0); // stale tap was skipped after pause/resume
});
