"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { createCancellationToken } = require("../src/safety/guardrails");
const {
  DEFAULT_DECISION_MODEL,
  buildDecisionRequest,
  parseDecisionResponse,
  createGeminiClient
} = require("../src/ai/gemini_client");

function makeDecisionSuccessBody(answers) {
  return JSON.stringify({
    answers: answers || {
      recovery_action: { type: "choice", choice: "tap_node_1", confidence: 0.92 }
    },
    usage: { total_input_tokens: 300, total_output_tokens: 0, total_tokens: 300 }
  });
}

test("buildDecisionRequest authenticates strictly via x-goog-api-key header (never ?key= query) and targets v1beta/decisions with gemini-decision-1", () => {
  assert.equal(DEFAULT_DECISION_MODEL, "gemini-decision-1");

  const req = buildDecisionRequest({
    apiKey: "AIzaSyDummyHeaderOnlyKey1234567890",
    input: "Recover failed macro step",
    questions: {
      recovery_action: {
        type: "choice",
        instructions: "Choose best action",
        criteria: { tap_node_1: "Tap OK", back: "Press Back" }
      }
    }
  });

  assert.equal(req.url, "https://generativelanguage.googleapis.com/v1beta/decisions");
  assert.equal(req.url.includes("?key="), false);
  assert.equal(req.url.includes("AIzaSy"), false);
  assert.equal(req.headers["x-goog-api-key"], "AIzaSyDummyHeaderOnlyKey1234567890");
  assert.equal(req.body.model, "gemini-decision-1");
  assert.equal(req.body.input, "Recover failed macro step");
});

test("buildDecisionRequest attaches image payload when imageBase64 is provided and parseDecisionResponse extracts answers + usage", () => {
  const req = buildDecisionRequest({
    apiKey: "AIzaSyDummyHeaderOnlyKey1234567890",
    input: "screen state",
    imageBase64: "AAA=",
    imageMimeType: "image/jpeg",
    imageResolution: "medium",
    questions: { q1: { type: "noul", instructions: "Is irreversible?" } }
  });

  assert.ok(Array.isArray(req.body.input));
  assert.equal(req.body.input[0].type, "text");
  assert.equal(req.body.input[1].type, "image");
  assert.equal(req.body.input[1].data, "AAA=");
  assert.equal(req.body.input[1].resolution, "medium");

  const parsed = parseDecisionResponse(makeDecisionSuccessBody());
  assert.equal(parsed.answers.recovery_action.choice, "tap_node_1");
  assert.equal(parsed.usage.totalInputTokens, 300);
  assert.equal(parsed.usage.totalOutputTokens, 0);
});

test("createGeminiClient only exposes decide() and retries with exponential backoff on 429 and 503", () => {
  const sleepDelays = [];
  let calls = 0;

  const adapter = createAutoJsAdapter({
    sleep: (ms) => sleepDelays.push(ms)
  });

  const client = createGeminiClient({
    adapter,
    apiKey: "AIzaSyDummyTestKey1234567890abcd",
    baseDelayMs: 100,
    maxRetries: 3,
    transport: () => {
      calls += 1;
      if (calls === 1) {
        return { status: 429, body: "rate limited" };
      }
      if (calls === 2) {
        return { status: 503, body: "service unavailable" };
      }
      return { status: 200, body: makeDecisionSuccessBody() };
    }
  });

  assert.equal(typeof client.decide, "function");
  assert.equal(client.generateJson, undefined);
  assert.equal(client.listModels, undefined);

  const res = client.decide({
    input: "state",
    questions: { q1: { type: "noul", instructions: "ok?" } }
  });
  assert.equal(res.ok, true);
  assert.equal(res.attempts, 3);
  assert.deepEqual(sleepDelays, [100, 200]);
});

test("createGeminiClient fails immediately without retry on 401/403", () => {
  let calls = 0;
  const client = createGeminiClient({
    adapter: createAutoJsAdapter({ sleep: () => {} }),
    apiKey: "AIzaSyDummyTestKey1234567890abcd",
    maxRetries: 3,
    transport: () => {
      calls += 1;
      return { status: 401, body: "unauthorized" };
    }
  });

  assert.throws(
    () => client.decide({ input: "state", questions: { q1: { type: "noul", instructions: "ok?" } } }),
    (err) => err && err.name === "GeminiError" && err.status === 401 && err.retryable === false
  );
  assert.equal(calls, 1);
});

test("createGeminiClient throws after exhausting retries on persistent 503", () => {
  let calls = 0;
  const client = createGeminiClient({
    adapter: createAutoJsAdapter({ sleep: () => {} }),
    apiKey: "AIzaSyDummyTestKey1234567890abcd",
    baseDelayMs: 10,
    maxRetries: 2,
    transport: () => {
      calls += 1;
      return { status: 503, body: "down" };
    }
  });

  assert.throws(
    () => client.decide({ input: "state", questions: { q1: { type: "noul", instructions: "ok?" } } }),
    (err) => err && err.status === 503
  );
  assert.equal(calls, 3);
});

test("createGeminiClient cancels in-flight Call via CancellationToken", () => {
  const token = createCancellationToken();
  let callCancelled = false;

  const client = createGeminiClient({
    adapter: createAutoJsAdapter({ sleep: () => {} }),
    apiKey: "AIzaSyDummyTestKey1234567890abcd",
    transport: (req, opts) => {
      opts.token.registerCancellable({
        cancel: () => {
          callCancelled = true;
        }
      });
      token.cancel("emergency_stop");
      throw new Error("Socket closed due to cancel");
    }
  });

  assert.throws(
    () =>
      client.decide({
        input: "state",
        questions: { q1: { type: "noul", instructions: "ok?" } },
        token
      }),
    (err) => err && err.isCancelledError === true && err.code === "CANCELLED"
  );
  assert.equal(callCancelled, true);
});

test("createGeminiClient emits onStatus events across request_start, request_retry, and request_done", () => {
  const statusEvents = [];
  let calls = 0;
  let clock = 1000;
  const adapter = createAutoJsAdapter({
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
    }
  });

  const client = createGeminiClient({
    adapter,
    apiKey: "AIzaTestKey12345678901234567890",
    baseDelayMs: 500,
    transport: () => {
      calls += 1;
      clock += 200;
      if (calls === 1) {
        return { status: 429, body: '{"error":"rate limit"}', headers: {} };
      }
      return {
        status: 200,
        body: makeDecisionSuccessBody(),
        headers: {}
      };
    }
  });

  const res = client.decide({
    input: "test",
    questions: { q1: { type: "noul", instructions: "ok?" } },
    onStatus: (evt) => statusEvents.push(evt)
  });

  assert.equal(res.ok, true);
  assert.deepEqual(
    statusEvents.map((e) => e.type),
    ["request_start", "request_retry", "request_start", "request_done"]
  );
  assert.equal(statusEvents[1].code, "HTTP_429");
  assert.equal(statusEvents[1].delayMs, 500);
  assert.equal(statusEvents[3].status, 200);
  assert.equal(statusEvents[3].durationMs, 200);
});
