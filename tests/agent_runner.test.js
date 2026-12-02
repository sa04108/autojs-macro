"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { createCancellationToken } = require("../src/safety/guardrails");
const { createConfirmDialog } = require("../src/ui/confirm_dialog");
const schemas = require("../src/ai/schemas");
const {
  resolveTemplateString,
  resolveTemplateDeep,
  executeDslAction,
  healStep
} = require("../src/core/agent_runner");

test("schemas validate 13 DSL actions, reject non-whitelisted compute, and forbid nodeIndex in saved macros", () => {
  assert.equal(schemas.validateAction({ type: "tap", selector: { nodeIndex: 1 } }).valid, true);
  assert.equal(
    schemas.validateAction({ type: "tap", selector: { nodeIndex: 1 } }, { forbidNodeIndex: true }).valid,
    false
  );
  assert.equal(
    schemas.validateAction({ type: "compute", expressionType: "water_fill_equalize", saveAs: "plan" }).valid,
    true
  );
  assert.equal(
    schemas.validateAction({ type: "compute", expressionType: "eval_js", saveAs: "bad" }).valid,
    false
  );
  assert.equal(
    schemas.validateAction({
      type: "compute",
      expressionType: "equal_split",
      saveAs: "split",
      inputVarsJson: '{"totalAmount":10000}',
      paramsJson: '{"count":2}'
    }).valid,
    true
  );
});

test("resolveTemplateString and resolveTemplateDeep interpolate vars cleanly", () => {
  const vars = { amount: 25000, user: { name: "김철수" } };
  assert.equal(resolveTemplateString("총액 {{amount}}원", vars), "총액 25000원");
  assert.deepEqual(
    resolveTemplateDeep({ v: "{{amount}}", label: "{{user.name}}님" }, vars),
    { v: 25000, label: "김철수님" }
  );
});

test("executeDslAction enforces Stop-before-pay on sensitive tap and executes compute + ask_user", () => {
  let payClicked = false;
  const adapter = createAutoJsAdapter({
    sleep: () => {},
    getWindows: () => [
      {
        packageName: "com.example.shop",
        children: [
          {
            packageName: "com.example.shop",
            id: "com.example.shop:id/btn_pay",
            text: "최종 결제",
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

  const payRes = executeDslAction(
    { type: "tap", selector: { id: "btn_pay" } },
    { adapter, vars: {}, config: { stopBeforePay: true } }
  );
  assert.equal(payRes.ok, false);
  assert.equal(payRes.stopExecution, true);
  assert.equal(payRes.stoppedBeforePay, true);
  assert.equal(payClicked, false);

  // Whitelisted compute
  const vars = { totalAmount: 30000 };
  const compRes = executeDslAction(
    {
      type: "compute",
      expressionType: "equal_split",
      inputVars: { totalAmount: "{{totalAmount}}" },
      params: { count: 3 },
      saveAs: "splitResult"
    },
    { adapter, vars, config: {} }
  );
  assert.equal(compRes.ok, true);
  assert.deepEqual(vars.splitResult.payments, [10000, 10000, 10000]);

  // ask_user via confirmDialog
  const dialog = createConfirmDialog({
    uiPresenter: {
      presentInput: () => ({ submitted: true, values: { recipient: "홍길동" } })
    }
  });
  const askRes = executeDslAction(
    {
      type: "ask_user",
      promptMessage: "수신자를 선택하세요",
      fields: [{ name: "recipient", label: "수신자", options: ["홍길동", "김영희"] }]
    },
    { adapter, vars, config: {}, confirmDialog: dialog }
  );
  assert.equal(askRes.ok, true);
  assert.equal(vars.recipient, "홍길동");
});

test("healStep uses Decision 1 to dismiss unexpected popup and respects CancellationToken", () => {
  let popupClosed = false;
  const adapter = createAutoJsAdapter({
    sleep: () => {},
    getWindows: () => [
      {
        packageName: "com.example.app",
        children: [
          {
            packageName: "com.example.app",
            id: "com.example.app:id/btn_dismiss",
            text: "닫기",
            clickable: true,
            enabled: true,
            bounds: [400, 900, 600, 1000],
            click: () => {
              popupClosed = true;
              return true;
            }
          }
        ]
      }
    ]
  });

  const decisionClient = {
    decide: () => ({
      ok: true,
      attempts: 1,
      durationMs: 80,
      answers: {
        recovery_action: { type: "choice", choice: "tap_node_1", confidence: 0.93 },
        replaces_failed_step: { type: "noul", noul: 0.1 },
        is_irreversible: { type: "noul", noul: 0.01 }
      }
    })
  };

  const res = healStep({
    goal: "Checkout",
    failedStep: { type: "tap", selector: { id: "btn_next" } },
    failureReason: "node_not_found",
    adapter,
    geminiClient: decisionClient,
    config: { decisionModel: "gemini-decision-1", decisionConfidenceThreshold: 0.75 },
    settleOptions: { timeoutMs: 10, intervalMs: 1 }
  });

  assert.equal(res.ok, true);
  assert.equal(popupClosed, true);
  assert.equal(res.replacesFailedStep, false);

  // Cancelled token throws immediately before calling Decision 1
  const token = createCancellationToken();
  token.cancel("user_stop");
  assert.throws(
    () =>
      healStep({
        goal: "Checkout",
        failedStep: { type: "tap", selector: { id: "btn_next" } },
        adapter,
        geminiClient: decisionClient,
        token
      }),
    (err) => err && err.isCancelledError === true
  );
});

test("healStep blocks blockedPackages before calling Decision 1 API", () => {
  let decideCalls = 0;
  const adapter = createAutoJsAdapter({
    getWindows: () => [
      {
        packageName: "com.kakaobank.channel",
        children: [{ packageName: "com.kakaobank.channel", text: "이체", clickable: true, bounds: [0, 0, 100, 100] }]
      }
    ]
  });

  const res = healStep({
    goal: "Macro",
    failedStep: { type: "tap", selector: { text: "확인" } },
    adapter,
    geminiClient: {
      decide: () => {
        decideCalls += 1;
        return { ok: true, answers: {} };
      }
    },
    config: { blockedPackages: ["com.kakaobank.channel"] }
  });

  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
  assert.equal(res.reason, "blocked_package");
  assert.equal(decideCalls, 0);
});

test("healStep attaches screenshot ONLY when UI tree is insufficient (empty/unlabeled)", () => {
  let capturedCount = 0;
  let receivedImg = null;
  const unlabeledAdapter = createAutoJsAdapter({
    sleep: () => {},
    getWindows: () => [
      {
        packageName: "com.example.canvas",
        className: "android.widget.FrameLayout",
        bounds: [0, 0, 1080, 1920],
        children: [
          {
            packageName: "com.example.canvas",
            className: "android.webkit.WebView",
            bounds: [0, 0, 1080, 1920],
            clickable: true,
            enabled: true
          }
        ]
      }
    ]
  });

  healStep({
    goal: "Canvas App",
    failedStep: { type: "tap", selector: { text: "Next" } },
    failureReason: "node_not_found",
    adapter: unlabeledAdapter,
    geminiClient: {
      decide: (opts) => {
        receivedImg = opts.imageBase64;
        return {
          ok: true,
          answers: {
            recovery_action: { choice: "abort", confidence: 0.9 }
          }
        };
      }
    },
    visionCapture: {
      captureScreenBase64: () => {
        capturedCount += 1;
        return { ok: true, base64: "BASE64_IMG", mimeType: "image/jpeg" };
      }
    },
    config: { decisionModel: "gemini-decision-1" }
  });

  assert.equal(capturedCount, 1);
  assert.equal(receivedImg, "BASE64_IMG");
});
