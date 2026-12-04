"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const decisionRouter = require("../src/ai/decision_router");
const schemas = require("../src/ai/schemas");
const agentRunner = require("../src/core/agent_runner");
const settingsModule = require("../src/config/settings");
const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");

function makeSampleScreen() {
  return {
    packageName: "com.example.app",
    screenHash: "abc12345",
    hasLoadingIndicator: false,
    tree: [
      { nodeIndex: 1, className: "TextView", bounds: [0, 0, 1080, 120], text: "Promo Popup" },
      {
        nodeIndex: 2,
        className: "Button",
        bounds: [40, 200, 500, 300],
        text: "Close",
        id: "com.example.app:id/btn_close",
        clickable: true
      },
      {
        nodeIndex: 3,
        className: "EditText",
        bounds: [40, 340, 1000, 440],
        text: "Enter amount",
        id: "com.example.app:id/et_amount",
        editable: true,
        clickable: true
      },
      {
        nodeIndex: 4,
        className: "Button",
        bounds: [40, 500, 500, 600],
        text: "Disabled",
        clickable: true,
        enabled: false
      }
    ]
  };
}

test("decision_router builds English recovery prompts, candidates, and maps popup dismissal vs replaced tap/input", () => {
  const screen = makeSampleScreen();
  const failedTap = { type: "tap", selector: { text: "Proceed" } };
  const candidates = decisionRouter.buildRecoveryCandidates(screen, failedTap);

  // Disabled node 4 excluded; nodes 2 & 3 + 5 control choices = 7
  assert.equal(candidates.interactiveCount, 2);
  assert.ok(candidates.criteria.tap_node_2);
  assert.ok(candidates.criteria.tap_node_3);
  assert.equal(candidates.criteria.tap_node_4, undefined);
  assert.equal(candidates.optionCount, 7);

  // Prompt & questions are in English
  const stateText = decisionRouter.buildRecoveryStateText({
    goal: "Checkout Flow",
    failedStep: failedTap,
    failureReason: "node_not_found",
    healAttempt: 1,
    maxHealAttempts: 3,
    screenDump: screen
  });
  assert.ok(stateText.includes("Task: Recover a failed deterministic Android macro step"));
  assert.ok(stateText.includes("[Failed Macro Step]"));
  const questions = decisionRouter.buildRecoveryQuestions(candidates.criteria);
  assert.ok(questions.recovery_action.instructions.includes("Select the single best recovery action"));
  assert.equal(questions.replaces_failed_step.type, "noul");
  assert.equal(questions.is_irreversible.type, "noul");

  // Case 1: Popup dismissal -> replacesFailedStep = false
  const dismissRouted = decisionRouter.routeRecoveryDecision(
    {
      answers: {
        recovery_action: { type: "choice", choice: "tap_node_2", confidence: 0.92 },
        replaces_failed_step: { type: "noul", noul: 0.1 },
        is_irreversible: { type: "noul", noul: 0.02 }
      }
    },
    candidates,
    { failedStep: failedTap }
  );
  assert.equal(dismissRouted.ok, true);
  assert.equal(dismissRouted.replacesFailedStep, false);
  assert.equal(dismissRouted.action.type, "tap");
  assert.equal(dismissRouted.action.selector.id, "com.example.app:id/btn_close");
  assert.equal(schemas.validateAction(dismissRouted.action).valid, true);

  // Case 2: Renamed/moved button -> replacesFailedStep = true
  const replaceRouted = decisionRouter.routeRecoveryDecision(
    {
      answers: {
        recovery_action: { type: "choice", choice: "tap_node_2", confidence: 0.89 },
        replaces_failed_step: { type: "noul", noul: 0.88 },
        is_irreversible: { type: "noul", noul: 0.05 }
      }
    },
    candidates,
    { failedStep: failedTap }
  );
  assert.equal(replaceRouted.ok, true);
  assert.equal(replaceRouted.replacesFailedStep, true);

  // Case 3: Failed input step -> editable node mapped to input_node_3 with recorded value
  const failedInput = {
    type: "input",
    selector: { id: "com.example.app:id/old_amount" },
    value: "50000",
    inputMethod: "keyboard"
  };
  const inputCandidates = decisionRouter.buildRecoveryCandidates(screen, failedInput);
  assert.ok(inputCandidates.criteria.input_node_3);
  const inputRouted = decisionRouter.routeRecoveryDecision(
    {
      answers: {
        recovery_action: { type: "choice", choice: "input_node_3", confidence: 0.94 },
        replaces_failed_step: { type: "noul", noul: 0.9 },
        is_irreversible: { type: "noul", noul: 0.01 }
      }
    },
    inputCandidates,
    { failedStep: failedInput }
  );
  assert.equal(inputRouted.ok, true);
  assert.equal(inputRouted.replacesFailedStep, true);
  assert.equal(inputRouted.action.type, "input");
  assert.equal(inputRouted.action.value, "50000");
  assert.equal(inputRouted.action.inputMethod, "keyboard");
  assert.equal(schemas.validateAction(inputRouted.action).valid, true);
});

test("decision_router enforces irreversible safety override and rejects low-confidence or abort without generative fallback", () => {
  const failedTap = { type: "tap", selector: { text: "Next" } };
  const candidates = decisionRouter.buildRecoveryCandidates(makeSampleScreen(), failedTap);

  // Safety override: is_irreversible >= 0.70 forces confirm_user
  const irrev = decisionRouter.routeRecoveryDecision(
    {
      answers: {
        recovery_action: { choice: "tap_node_2", confidence: 0.95 },
        is_irreversible: { noul: 0.85 }
      }
    },
    candidates,
    { goal: "송금 매크로", failedStep: failedTap }
  );
  assert.equal(irrev.ok, true);
  assert.equal(irrev.action.type, "confirm_user");
  assert.equal(schemas.validateAction(irrev.action).valid, true);

  // Low confidence -> fails cleanly (no generative fallback)
  const lowConf = decisionRouter.routeRecoveryDecision(
    { answers: { recovery_action: { choice: "tap_node_2", confidence: 0.52 } } },
    candidates,
    { confidenceThreshold: 0.75, failedStep: failedTap }
  );
  assert.equal(lowConf.ok, false);
  assert.equal(lowConf.reason, "low_confidence");

  // Explicit abort -> fails cleanly
  const aborted = decisionRouter.routeRecoveryDecision(
    { answers: { recovery_action: { choice: "abort", confidence: 0.9 } } },
    candidates,
    { failedStep: failedTap }
  );
  assert.equal(aborted.ok, false);
  assert.equal(aborted.reason, "decision_aborted");
});

test("agent_runner.healStep uses Decision 1 exclusively and attaches screenshot only when UI tree is insufficient", () => {
  let clicked = false;
  let capturedCount = 0;
  const mockAdapter = createAutoJsAdapter({
    sleep: function () {},
    getWindows: function () {
      return [
        {
          packageName: "com.example.app",
          className: "android.widget.FrameLayout",
          bounds: [0, 0, 1080, 1920],
          children: [
            {
              packageName: "com.example.app",
              className: "android.widget.Button",
              id: "com.example.app:id/btn_close_popup",
              text: "Close",
              bounds: [40, 200, 500, 300],
              clickable: true,
              enabled: true,
              click: function () {
                clicked = true;
                return true;
              }
            }
          ]
        }
      ];
    }
  });

  let receivedImage = "unset";
  const mockDecisionClient = {
    decide: function (opts) {
      receivedImage = opts.imageBase64;
      return {
        ok: true,
        attempts: 1,
        durationMs: 120,
        answers: {
          recovery_action: { type: "choice", choice: "tap_node_1", confidence: 0.91 },
          replaces_failed_step: { type: "noul", noul: 0.1 },
          is_irreversible: { type: "noul", noul: 0.01 }
        },
        usage: { totalInputTokens: 280, totalOutputTokens: 0 }
      };
    }
  };

  const healRes = agentRunner.healStep({
    goal: "Sample Macro",
    failedStep: { type: "tap", selector: { text: "Submit" } },
    failureReason: "node_not_found",
    adapter: mockAdapter,
    geminiClient: mockDecisionClient,
    visionCapture: {
      captureScreenBase64: function () {
        capturedCount += 1;
        return { ok: true, base64: "IMG", mimeType: "image/jpeg" };
      }
    },
    config: { decisionModel: "gemini-decision-1", decisionConfidenceThreshold: 0.75 },
    settleOptions: { timeoutMs: 10, intervalMs: 1 }
  });

  assert.equal(healRes.ok, true);
  assert.equal(clicked, true);
  assert.equal(healRes.replacesFailedStep, false);
  // Labeled UI tree is sufficient -> screenshot must NOT be captured
  assert.equal(capturedCount, 0);
  assert.equal(receivedImage, null);
});

test("settings store persists decisionModel, decisionConfidenceThreshold, and maxHealAttempts", () => {
  const mem = {};
  const adapter = {
    createStorage: function (name) {
      mem[name] = mem[name] || {};
      return {
        contains: function (k) { return Object.prototype.hasOwnProperty.call(mem[name], k); },
        get: function (k, d) { return Object.prototype.hasOwnProperty.call(mem[name], k) ? mem[name][k] : d; },
        put: function (k, v) { mem[name][k] = v; },
        remove: function (k) { delete mem[name][k]; },
        clear: function () { mem[name] = {}; }
      };
    }
  };

  const store = settingsModule.createSettingsStore(adapter);
  assert.equal(store.getConfig().decisionModel, "gemini-decision-1");
  assert.equal(store.getConfig().decisionConfidenceThreshold, 0.75);
  assert.equal(store.getConfig().maxHealAttempts, 3);

  const updated = store.updateConfig({
    decisionConfidenceThreshold: 0.82,
    maxHealAttempts: 5
  });
  assert.equal(updated.decisionConfidenceThreshold, 0.82);
  assert.equal(updated.maxHealAttempts, 5);

  const clamped = store.updateConfig({ decisionConfidenceThreshold: 5.0, maxHealAttempts: 99 });
  assert.equal(clamped.decisionConfidenceThreshold, 0.99);
  assert.equal(clamped.maxHealAttempts, 10);
});

test("decision_router enriches label-less clickable containers with child labels and builds raw_gesture_upgrade prompt", () => {
  const screenDump = {
    packageName: "com.korail.talk",
    hasLoadingIndicator: false,
    tree: [
      {
        nodeIndex: 1,
        className: "View",
        clickable: true,
        bounds: [60, 1046, 1020, 1190],
        children: [
          {
            nodeIndex: 2,
            className: "TextView",
            text: "열차 조회",
            bounds: [452, 1089, 629, 1147]
          }
        ]
      }
    ]
  };
  const rawStep = {
    type: "tap",
    selector: { bounds: [516, 1094, 564, 1142] },
    recordedPoint: [540, 1118],
    needsUiUpgrade: true,
    expectedScreenAnchors: ["어디로 떠나볼까요?"]
  };

  const candidates = decisionRouter.buildRecoveryCandidates(screenDump, rawStep);
  assert.equal(candidates.criteria.tap_node_1.includes('"열차 조회"'), true);

  const sel = decisionRouter.buildNodeSelector(candidates.nodeMap.tap_node_1);
  assert.equal(sel.text, "열차 조회");
  assert.deepEqual(sel.bounds, [60, 1046, 1020, 1190]);

  const stateText = decisionRouter.buildRecoveryStateText({
    goal: "코레일톡 예매",
    failedStep: rawStep,
    failureReason: "raw_gesture_upgrade",
    screenDump: screenDump
  });
  assert.equal(stateText.includes("Upgrade a raw user touch step"), true);
  assert.equal(stateText.includes("recordedPoint=(540,1118)"), true);
  assert.equal(stateText.includes("(raw_touch_needs_ui_upgrade)"), true);
});

test("decision_router enriches Jetpack Compose sibling labels, tags contains recordedPoint, and exposes non-clickable labeled fallback", () => {
  const siblingDump = {
    packageName: "com.korail.talk",
    hasLoadingIndicator: false,
    tree: [
      {
        nodeIndex: 1,
        className: "ScrollView",
        scrollable: true,
        bounds: [0, 266, 1080, 2097],
        children: [
          {
            nodeIndex: 7,
            className: "View",
            clickable: true,
            bounds: [108, 506, 468, 650]
          },
          {
            nodeIndex: 8,
            className: "View",
            desc: "출발역 서울 선택됨",
            bounds: [108, 506, 468, 650]
          },
          {
            nodeIndex: 19,
            className: "View",
            clickable: true,
            bounds: [60, 1046, 1020, 1190]
          },
          {
            nodeIndex: 20,
            className: "TextView",
            text: "열차 조회",
            bounds: [452, 1089, 629, 1147]
          }
        ]
      }
    ]
  };

  const rawStep = {
    type: "tap",
    selector: { bounds: [516, 1094, 564, 1142] },
    recordedPoint: [540, 1118],
    needsUiUpgrade: true
  };

  const candidates = decisionRouter.buildRecoveryCandidates(siblingDump, rawStep, {
    failureReason: "raw_gesture_upgrade"
  });
  assert.equal(candidates.criteria.tap_node_7.includes('desc="출발역 서울 선택됨"'), true);
  assert.equal(candidates.criteria.tap_node_19.includes('"열차 조회"'), true);
  assert.equal(candidates.criteria.tap_node_19.includes("(contains recordedPoint)"), true);
  assert.equal(candidates.criteria.tap_node_7.includes("(contains recordedPoint)"), false);

  const routed = decisionRouter.routeRecoveryDecision(
    {
      ok: true,
      answers: {
        recovery_action: { choice: "tap_node_19", confidence: 0.94 },
        replaces_failed_step: { noul: 0.95 },
        is_irreversible: { noul: 0.02 }
      }
    },
    candidates,
    { failedStep: rawStep, confidenceThreshold: 0.75 }
  );
  assert.equal(routed.ok, true);
  assert.equal(routed.action.selector.text, "열차 조회");
  assert.deepEqual(routed.action.selector.bounds, [60, 1046, 1020, 1190]);
  assert.equal(routed.action.selector.nodeIndex, undefined);

  // Non-clickable labeled node fallback when no interactive node encloses recordedPoint
  const nonClickableDump = {
    packageName: "com.korail.talk",
    tree: [
      {
        nodeIndex: 5,
        className: "TextView",
        text: "정기권",
        clickable: false,
        bounds: [175, 1627, 298, 1685]
      }
    ]
  };
  const nonClickStep = {
    type: "tap",
    selector: { bounds: [210, 1632, 258, 1680] },
    recordedPoint: [234, 1656],
    needsUiUpgrade: true
  };
  const ncCandidates = decisionRouter.buildRecoveryCandidates(nonClickableDump, nonClickStep, {
    failureReason: "raw_gesture_upgrade"
  });
  assert.equal(Boolean(ncCandidates.criteria.tap_node_5), true);
  assert.equal(ncCandidates.criteria.tap_node_5.includes('"정기권"'), true);
  assert.equal(ncCandidates.criteria.tap_node_5.includes("(contains recordedPoint)"), true);
});
