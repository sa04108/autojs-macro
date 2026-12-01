"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const geminiClientModule = require("../src/ai/gemini_client");
const decisionRouter = require("../src/ai/decision_router");
const schemas = require("../src/ai/schemas");
const agentRunner = require("../src/core/agent_runner");
const settingsModule = require("../src/config/settings");

function makeSampleScreen() {
  return {
    packageName: "com.example.app",
    screenHash: "abc12345",
    hasLoadingIndicator: false,
    tree: [
      { nodeIndex: 1, className: "TextView", bounds: [0, 0, 1080, 120], text: "홈 화면" },
      {
        nodeIndex: 2,
        className: "Button",
        bounds: [40, 200, 500, 300],
        text: "다음",
        id: "com.example.app:id/btn_next",
        clickable: true
      },
      {
        nodeIndex: 3,
        className: "EditText",
        bounds: [40, 340, 1000, 440],
        text: "금액 입력",
        id: "com.example.app:id/et_amount",
        editable: true,
        clickable: true
      },
      {
        nodeIndex: 4,
        className: "Button",
        bounds: [40, 500, 500, 600],
        text: "비활성 버튼",
        clickable: true,
        enabled: false
      }
    ]
  };
}

test("gemini_client buildDecisionRequest and decide() call v1beta/decisions with x-goog-api-key", () => {
  const reqText = geminiClientModule.buildDecisionRequest({
    apiKey: "test-key",
    input: "hello state",
    questions: { q1: { type: "noul", instructions: "Is ok?" } }
  });
  assert.equal(reqText.url, "https://generativelanguage.googleapis.com/v1beta/decisions");
  assert.equal(reqText.headers["x-goog-api-key"], "test-key");
  assert.equal(reqText.body.model, "gemini-decision-1");
  assert.equal(reqText.body.input, "hello state");

  const reqImg = geminiClientModule.buildDecisionRequest({
    apiKey: "test-key",
    input: "screen state",
    imageBase64: "AAA=",
    imageMimeType: "image/jpeg",
    imageResolution: "low",
    questions: { q1: { type: "noul", instructions: "Is ok?" } }
  });
  assert.ok(Array.isArray(reqImg.body.input));
  assert.equal(reqImg.body.input[1].type, "image");
  assert.equal(reqImg.body.input[1].resolution, "low");

  let callCount = 0;
  const client = geminiClientModule.createGeminiClient({
    apiKey: "test-key",
    maxRetries: 1,
    baseDelayMs: 0,
    transport: function (req) {
      callCount += 1;
      assert.equal(req.url, "https://generativelanguage.googleapis.com/v1beta/decisions");
      if (callCount === 1) {
        return { status: 429, body: '{"error":{"message":"rate limit"}}' };
      }
      return {
        status: 200,
        body: JSON.stringify({
          answers: {
            next_action: { type: "choice", choice: "tap_node_2", confidence: 0.91 }
          },
          usage: { total_input_tokens: 420, total_output_tokens: 0, total_tokens: 420 }
        })
      };
    }
  });

  const res = client.decide({
    input: "state",
    questions: {
      next_action: { type: "choice", instructions: "pick", criteria: { tap_node_2: "next", back: "back" } }
    }
  });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 2);
  assert.equal(res.answers.next_action.choice, "tap_node_2");
  assert.equal(res.usage.totalInputTokens, 420);
  assert.equal(res.usage.totalOutputTokens, 0);
});

test("decision_router builds valid candidates and maps high-confidence choices to valid Action DSL", () => {
  const screen = makeSampleScreen();
  const candidates = decisionRouter.buildActionCandidates(screen);

  // Disabled node 4 must be excluded; nodes 2 and 3 included + 6 control choices = 8
  assert.equal(candidates.interactiveCount, 2);
  assert.ok(candidates.criteria.tap_node_2);
  assert.ok(candidates.criteria.tap_node_3);
  assert.equal(candidates.criteria.tap_node_4, undefined);
  assert.equal(candidates.optionCount, 8);

  const tapRouted = decisionRouter.routeDecisionResult(
    {
      answers: {
        next_action: { type: "choice", choice: "tap_node_2", confidence: 0.92 },
        is_goal_done: { type: "noul", noul: 0.05 },
        is_irreversible: { type: "noul", noul: 0.02 },
        needs_llm_fallback: { type: "noul", noul: 0.1 }
      }
    },
    candidates
  );
  assert.equal(tapRouted.useFallback, false);
  assert.equal(tapRouted.agentOutput.action.type, "tap");
  assert.equal(tapRouted.agentOutput.action.selector.nodeIndex, 2);
  assert.equal(tapRouted.agentOutput.action.selector.id, "com.example.app:id/btn_next");
  assert.equal(schemas.validateAgentResponse(tapRouted.agentOutput).valid, true);

  // scroll_down -> swipe direction "up", scroll_up -> swipe direction "down", back -> back
  const scrollDown = decisionRouter.routeDecisionResult(
    { answers: { next_action: { choice: "scroll_down", confidence: 0.88 } } },
    candidates
  );
  assert.equal(scrollDown.agentOutput.action.type, "swipe");
  assert.equal(scrollDown.agentOutput.action.direction, "up");
  assert.equal(schemas.validateAgentResponse(scrollDown.agentOutput).valid, true);

  const scrollUp = decisionRouter.routeDecisionResult(
    { answers: { next_action: { choice: "scroll_up", confidence: 0.88 } } },
    candidates
  );
  assert.equal(scrollUp.agentOutput.action.type, "swipe");
  assert.equal(scrollUp.agentOutput.action.direction, "down");
  assert.equal(schemas.validateAgentResponse(scrollUp.agentOutput).valid, true);

  const backRes = decisionRouter.routeDecisionResult(
    { answers: { next_action: { choice: "back", confidence: 0.9 } } },
    candidates
  );
  assert.equal(backRes.agentOutput.action.type, "back");
  assert.equal(schemas.validateAgentResponse(backRes.agentOutput).valid, true);
});

test("decision_router enforces irreversible safety override and escalates low-confidence / editable / generative cases", () => {
  const candidates = decisionRouter.buildActionCandidates(makeSampleScreen());

  // Safety override: even if choice is tap_node_2, is_irreversible >= 0.70 forces confirm_user
  const irrev = decisionRouter.routeDecisionResult(
    {
      answers: {
        next_action: { choice: "tap_node_2", confidence: 0.9 },
        is_irreversible: { noul: 0.85 }
      }
    },
    candidates,
    { goal: "송금하기" }
  );
  assert.equal(irrev.useFallback, false);
  assert.equal(irrev.agentOutput.action.type, "confirm_user");
  assert.equal(schemas.validateAgentResponse(irrev.agentOutput).valid, true);

  // Low confidence -> fallback
  const lowConf = decisionRouter.routeDecisionResult(
    { answers: { next_action: { choice: "tap_node_2", confidence: 0.52 } } },
    candidates,
    { confidenceThreshold: 0.75 }
  );
  assert.equal(lowConf.useFallback, true);
  assert.equal(lowConf.reason, "low_confidence");

  // Editable node selected -> fallback so generative LLM supplies input text
  const editable = decisionRouter.routeDecisionResult(
    { answers: { next_action: { choice: "tap_node_3", confidence: 0.95 } } },
    candidates
  );
  assert.equal(editable.useFallback, true);
  assert.equal(editable.reason, "editable_node_selected");

  // needs_llm_fallback >= 0.75 -> fallback
  const genNeeded = decisionRouter.routeDecisionResult(
    {
      answers: {
        next_action: { choice: "tap_node_2", confidence: 0.9 },
        needs_llm_fallback: { noul: 0.82 }
      }
    },
    candidates
  );
  assert.equal(genNeeded.useFallback, true);
  assert.equal(genNeeded.reason, "needs_generative_action");
});

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");

test("agent_runner uses Decision 1 fast path and falls back to generative Gemini on low confidence or error", () => {
  let stepScreen = 0;
  let clicked = false;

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
              id: "com.example.app:id/btn_next",
              text: "다음",
              bounds: [40, 200, 500, 300],
              clickable: true,
              enabled: true,
              click: function () {
                clicked = true;
                stepScreen = 1;
                return true;
              }
            }
          ]
        }
      ];
    }
  });

  let decideCalls = 0;
  let genCalls = 0;
  const mockGeminiClient = {
    decide: function () {
      decideCalls += 1;
      if (decideCalls === 1) {
        // Step 1: high-confidence tap handled directly by Decision 1
        return {
          ok: true,
          attempts: 1,
          durationMs: 120,
          answers: {
            next_action: { type: "choice", choice: "tap_node_1", confidence: 0.94 },
            is_goal_done: { type: "noul", noul: 0.02 },
            is_irreversible: { type: "noul", noul: 0.01 },
            needs_llm_fallback: { type: "noul", noul: 0.05 }
          },
          usage: { totalInputTokens: 350, totalOutputTokens: 0 }
        };
      }
      // Step 2: low confidence -> triggers fallback to generateJson
      return {
        ok: true,
        attempts: 1,
        durationMs: 110,
        answers: {
          next_action: { type: "choice", choice: "tap_node_1", confidence: 0.45 },
          is_goal_done: { type: "noul", noul: 0.4 },
          is_irreversible: { type: "noul", noul: 0.01 },
          needs_llm_fallback: { type: "noul", noul: 0.2 }
        },
        usage: { totalInputTokens: 350, totalOutputTokens: 0 }
      };
    },
    generateJson: function () {
      genCalls += 1;
      return {
        ok: true,
        attempts: 1,
        durationMs: 900,
        data: {
          thought: "Fallback finish",
          action: { type: "finish", resultMessage: "완료" }
        }
      };
    }
  };

  const events = [];
  const res = agentRunner.runAgentTask({
    goal: "다음 버튼 누르고 완료해줘",
    adapter: mockAdapter,
    geminiClient: mockGeminiClient,
    config: {
      model: "gemini-2.5-flash",
      useDecisionRouter: true,
      decisionConfidenceThreshold: 0.75,
      maxSteps: 5,
      maxApiCalls: 10
    },
    settleOptions: { timeoutMs: 10, intervalMs: 1 },
    onProgress: function (ev) {
      events.push(ev);
    }
  });

  assert.equal(res.ok, true);
  assert.equal(res.status, "finished");
  assert.equal(clicked, true);
  assert.equal(decideCalls, 2);
  assert.equal(genCalls, 1);
  assert.equal(stepScreen, 1);
  assert.ok(events.some((e) => e.phase === "think_done" && e.route === "decision"));
  assert.ok(events.some((e) => e.phase === "decision_fallback" && e.reason === "low_confidence"));
  assert.ok(events.some((e) => e.phase === "think_done" && e.route === "fallback_llm"));
});

test("settings store persists useDecisionRouter and clamps decisionConfidenceThreshold", () => {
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
  assert.equal(store.getConfig().useDecisionRouter, true);
  assert.equal(store.getConfig().decisionModel, "gemini-decision-1");
  assert.equal(store.getConfig().decisionConfidenceThreshold, 0.75);

  const updated = store.updateConfig({
    useDecisionRouter: false,
    decisionConfidenceThreshold: 0.82
  });
  assert.equal(updated.useDecisionRouter, false);
  assert.equal(updated.decisionConfidenceThreshold, 0.82);

  const clamped = store.updateConfig({ decisionConfidenceThreshold: 5.0 });
  assert.equal(clamped.decisionConfidenceThreshold, 0.99);
});
