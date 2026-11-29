"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { createCancellationToken } = require("../src/safety/guardrails");
const { createConfirmDialog } = require("../src/ui/confirm_dialog");
const { playMacro } = require("../src/core/macro_player");

test("playMacro replays saved macro locally with ZERO Gemini API calls and binds params via confirmDialog", () => {
  let typedValue = "";
  let geminiCalls = 0;

  const adapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [
          {
            packageName: "com.example.meal",
            id: "com.example.meal:id/et_total",
            editable: true,
            text: typedValue,
            bounds: [100, 200, 600, 300],
            performAction: () => true,
            setText: (v) => {
              typedValue = v;
              return true;
            }
          }
        ]
      }
    ]
  });

  const macro = {
    schemaVersion: 1,
    id: "fast_input",
    name: "총액 입력",
    targetPackage: "com.example.meal",
    params: [{ name: "totalAmount", type: "number", required: true }],
    steps: [
      { type: "input", selector: { id: "et_total" }, value: "{{totalAmount}}", onFailure: "abort" },
      { type: "finish", resultMessage: "입력 완료: {{totalAmount}}" }
    ]
  };

  const confirmDialog = createConfirmDialog({
    uiPresenter: {
      presentInput: () => ({ submitted: true, values: { totalAmount: "12000" } })
    }
  });

  const spyGemini = {
    generateJson: () => {
      geminiCalls += 1;
      throw new Error("Should not call Gemini on happy path");
    }
  };

  const res = playMacro({
    macro,
    adapter,
    geminiClient: spyGemini,
    confirmDialog
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, "finished");
  assert.equal(typedValue, "12000");
  assert.equal(geminiCalls, 0);
  assert.equal(res.healedCount, 0);
});

test("playMacro rejects invalid macro definitions with status invalid_macro", () => {
  const res = playMacro({
    macro: {
      schemaVersion: 1,
      id: "bad",
      name: "volatile",
      steps: [{ type: "tap", selector: { nodeIndex: 1 } }]
    },
    adapter: createAutoJsAdapter({ getWindows: () => [] })
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, "invalid_macro");
  assert.ok(res.errors.length > 0);
});

test("playMacro recovers via onFailure: retry when element appears on 2nd attempt", () => {
  let dumpCalls = 0;
  let clicked = false;

  const adapter = createAutoJsAdapter({
    sleep: () => {},
    getWindows: () => {
      dumpCalls += 1;
      if (dumpCalls === 1) {
        return [{ packageName: "com.example.meal", children: [] }];
      }
      return [
        {
          packageName: "com.example.meal",
          children: [
            {
              packageName: "com.example.meal",
              id: "com.example.meal:id/btn_delayed",
              text: "확인",
              clickable: true,
              bounds: [100, 100, 300, 200],
              click: () => {
                clicked = true;
                return true;
              }
            }
          ]
        }
      ];
    }
  });

  const macro = {
    schemaVersion: 1,
    id: "retry_test",
    name: "재시도 테스트",
    steps: [
      {
        type: "tap",
        selector: { id: "btn_delayed" },
        onFailure: "retry",
        retryPolicy: { maxRetries: 2, delayMs: 10 }
      }
    ]
  };

  const res = playMacro({ macro, adapter });
  assert.equal(res.ok, true);
  assert.equal(clicked, true);
});

test("playMacro recovers via onFailure: ai_heal by dismissing unexpected popup and re-running step", () => {
  let popupOpen = true;
  let targetClicked = false;

  const adapter = createAutoJsAdapter({
    getWindows: () => {
      if (popupOpen) {
        return [
          {
            packageName: "com.example.meal",
            children: [
              {
                packageName: "com.example.meal",
                text: "광고 닫기",
                clickable: true,
                bounds: [400, 900, 600, 1000],
                click: () => {
                  popupOpen = false;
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
              id: "com.example.meal:id/btn_next",
              text: "다음",
              clickable: true,
              bounds: [100, 500, 500, 600],
              click: () => {
                targetClicked = true;
                return true;
              }
            }
          ]
        }
      ];
    }
  });

  const mockGemini = {
    generateJson: () => ({
      ok: true,
      data: {
        thought: "Close blocking ad popup",
        action: { type: "tap", selector: { text: "광고 닫기" } }
      }
    })
  };

  const macro = {
    schemaVersion: 1,
    id: "heal_test",
    name: "힐링 테스트",
    steps: [{ type: "tap", selector: { id: "btn_next" }, onFailure: "ai_heal" }]
  };

  const res = playMacro({ macro, adapter, geminiClient: mockGemini });
  assert.equal(res.ok, true);
  assert.equal(targetClicked, true);
  assert.equal(res.healedCount, 1);
});

test("playMacro aborts immediately on onFailure: abort", () => {
  const res = playMacro({
    macro: {
      schemaVersion: 1,
      id: "abort_test",
      name: "중단 테스트",
      steps: [{ type: "tap", selector: { id: "missing_btn" }, onFailure: "abort" }]
    },
    adapter: createAutoJsAdapter({ getWindows: () => [{ packageName: "com.example.meal", children: [] }] })
  });

  assert.equal(res.ok, false);
  assert.equal(res.status, "failed");
  assert.equal(res.failedStepIndex, 0);
});

test("playMacro NEVER retries or ai_heals past Stop-before-pay or blockedPackages", () => {
  let healCalls = 0;
  let payClicks = 0;

  const payAdapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.example.meal",
        children: [
          {
            packageName: "com.example.meal",
            id: "com.example.meal:id/btn_pay",
            text: "최종 결제",
            clickable: true,
            bounds: [100, 1800, 900, 1950],
            click: () => {
              payClicks += 1;
              return true;
            }
          }
        ]
      }
    ]
  });

  const confirmDialog = createConfirmDialog({
    uiPresenter: {
      presentApproval: () => ({ approved: false, stoppedBeforePay: true, reason: "stop_before_pay" })
    }
  });

  const spyGemini = {
    generateJson: () => {
      healCalls += 1;
      return { ok: true, data: { thought: "bypass", action: { type: "back" } } };
    }
  };

  // Even though step.onFailure is "ai_heal", Stop-before-pay MUST halt immediately with 0 heal calls
  const stopRes = playMacro({
    macro: {
      schemaVersion: 1,
      id: "pay_guard",
      name: "결제 보호",
      steps: [{ type: "tap", selector: { id: "btn_pay" }, onFailure: "ai_heal" }]
    },
    adapter: payAdapter,
    geminiClient: spyGemini,
    confirmDialog,
    config: { stopBeforePay: true }
  });

  assert.equal(stopRes.ok, false);
  assert.equal(stopRes.status, "stopped_before_pay");
  assert.equal(payClicks, 0);
  assert.equal(healCalls, 0);

  // Blocked targetPackage MUST also halt immediately
  const blockedRes = playMacro({
    macro: {
      schemaVersion: 1,
      id: "bank_blocked",
      name: "은행 차단",
      targetPackage: "com.kakaobank.channel",
      steps: [{ type: "tap", selector: { text: "이체" }, onFailure: "retry" }]
    },
    adapter: payAdapter,
    config: { blockedPackages: ["com.kakaobank.channel"] }
  });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.status, "blocked");
});

test("playMacro throws CancellationError when CancellationToken is cancelled", () => {
  const token = createCancellationToken();
  token.cancel("user_stop");

  assert.throws(
    () =>
      playMacro({
        macro: {
          schemaVersion: 1,
          id: "cancel_test",
          name: "취소 테스트",
          steps: [{ type: "finish", resultMessage: "done" }]
        },
        adapter: createAutoJsAdapter({ getWindows: () => [] }),
        token
      }),
    (err) => err && err.isCancelledError === true && err.code === "CANCELLED"
  );
});

test("playMacro emits onProgress step and step_done events", () => {
  const events = [];
  const res = playMacro({
    macro: {
      schemaVersion: 1,
      id: "progress_test",
      name: "진행률 테스트",
      steps: [{ type: "finish", resultMessage: "ok" }]
    },
    adapter: createAutoJsAdapter({ getWindows: () => [] }),
    onProgress: (evt) => events.push(evt)
  });

  assert.equal(res.ok, true);
  assert.deepEqual(
    events.map((e) => e.phase),
    ["step", "step_done"]
  );
  assert.equal(events[0].source, "macro");
  assert.equal(events[0].macroName, "진행률 테스트");
  assert.equal(events[1].ok, true);
});
