"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { createCancellationToken } = require("../src/safety/guardrails");
const {
  supportsThinkingConfig,
  buildGenerateContentRequest,
  extractJsonFromGeminiResponse,
  createGeminiClient
} = require("../src/ai/gemini_client");

function makeGeminiSuccessBody(obj, fenced) {
  const rawJson = JSON.stringify(obj);
  const text = fenced ? "```json\n" + rawJson + "\n```" : rawJson;
  return JSON.stringify({
    candidates: [
      {
        content: {
          parts: [{ text }]
        }
      }
    ]
  });
}

test("buildGenerateContentRequest authenticates strictly via x-goog-api-key header (never ?key= query) and sets thinkingConfig only on 2.5 models", () => {
  assert.equal(supportsThinkingConfig("gemini-2.5-flash"), true);
  assert.equal(supportsThinkingConfig("gemini-2.5-pro"), true);
  assert.equal(supportsThinkingConfig("gemini-2.0-flash"), false);

  const req25 = buildGenerateContentRequest({
    apiKey: "AIzaSyDummyHeaderOnlyKey1234567890",
    model: "gemini-2.5-flash",
    userPrompt: "analyze screen",
    thinkingBudget: 0
  });

  assert.equal(req25.url.includes("?key="), false);
  assert.equal(req25.url.includes("AIzaSy"), false);
  assert.equal(req25.headers["x-goog-api-key"], "AIzaSyDummyHeaderOnlyKey1234567890");
  assert.equal(req25.body.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(req25.body.generationConfig.thinkingConfig, { thinkingBudget: 0 });

  const req20 = buildGenerateContentRequest({
    apiKey: "AIzaSyDummyHeaderOnlyKey1234567890",
    model: "gemini-2.0-flash",
    userPrompt: "analyze screen",
    thinkingBudget: 0
  });
  assert.equal(req20.body.generationConfig.thinkingConfig, undefined);
});

test("extractJsonFromGeminiResponse strips markdown code fences and parses structured JSON", () => {
  const fencedBody = makeGeminiSuccessBody(
    { thought: "click next", action: { type: "tap", selector: { text: "다음" } } },
    true
  );
  const parsed = extractJsonFromGeminiResponse(fencedBody);
  assert.equal(parsed.thought, "click next");
  assert.equal(parsed.action.type, "tap");
});

test("createGeminiClient retries with exponential backoff on 429 and 503 and succeeds", () => {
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
      return { status: 200, body: makeGeminiSuccessBody({ ok: true }, false) };
    }
  });

  const res = client.generateJson({ userPrompt: "hi" });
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
    () => client.generateJson({ userPrompt: "hi" }),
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
    () => client.generateJson({ userPrompt: "hi" }),
    (err) => err && err.status === 503
  );
  assert.equal(calls, 3); // initial + 2 retries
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
      // Simulate user pressing STOP during HTTP request
      token.cancel("emergency_stop");
      throw new Error("Socket closed due to cancel");
    }
  });

  assert.throws(
    () => client.generateJson({ userPrompt: "hi", token }),
    (err) => err && err.isCancelledError === true && err.code === "CANCELLED"
  );
  assert.equal(callCancelled, true);
});
