"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { createAutoJsAdapter } = require("../src/adapters/autojs_adapter");
const { createCancellationToken } = require("../src/safety/guardrails");
const {
  FALLBACK_MODELS,
  supportsThinkingConfig,
  supportsThinkingLevel,
  buildGenerateContentRequest,
  buildListModelsRequest,
  parseListModelsResponse,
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

test("buildGenerateContentRequest authenticates strictly via x-goog-api-key header (never ?key= query) and routes thinkingBudget (2.5) vs thinkingLevel (3/4)", () => {
  assert.equal(supportsThinkingConfig("gemini-2.5-flash"), true);
  assert.equal(supportsThinkingConfig("gemini-2.5-pro"), true);
  assert.equal(supportsThinkingConfig("gemini-4-hydrogen"), false);
  assert.equal(supportsThinkingLevel("gemini-4-hydrogen"), true);
  assert.equal(supportsThinkingLevel("gemini-4-neon"), true);
  assert.equal(supportsThinkingLevel("gemini-4-carbon"), true);
  assert.equal(supportsThinkingLevel("gemini-4-argon"), true);
  assert.equal(supportsThinkingLevel("gemini-2.5-flash"), false);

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

  // Gemini 4 must NOT send thinkingBudget (causes 400); sends thinkingLevel when specified
  const req4Default = buildGenerateContentRequest({
    apiKey: "AIzaSyDummyHeaderOnlyKey1234567890",
    model: "gemini-4-hydrogen",
    userPrompt: "analyze screen",
    thinkingBudget: 0
  });
  assert.equal(req4Default.body.generationConfig.thinkingConfig, undefined);

  const req4Level = buildGenerateContentRequest({
    apiKey: "AIzaSyDummyHeaderOnlyKey1234567890",
    model: "models/gemini-4-neon",
    userPrompt: "analyze screen",
    thinkingLevel: "low",
    thinkingBudget: 0
  });
  assert.equal(req4Level.url.includes("/models/gemini-4-neon:generateContent"), true);
  assert.deepEqual(req4Level.body.generationConfig.thinkingConfig, { thinkingLevel: "low" });
});

test("buildListModelsRequest & parseListModelsResponse filter generateContent Gemini models, strip models/ prefix, and prioritize fallback presets", () => {
  const req = buildListModelsRequest({
    apiKey: "AIzaSyDummyHeaderOnlyKey1234567890",
    pageSize: 50
  });
  assert.equal(req.method, "GET");
  assert.equal(req.url.includes("?key="), false);
  assert.equal(req.headers["x-goog-api-key"], "AIzaSyDummyHeaderOnlyKey1234567890");

  const parsed = parseListModelsResponse(
    JSON.stringify({
      models: [
        { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
        { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-2.0-flash", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-3-flash-preview", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-2.5-flash-lite", supportedGenerationMethods: ["generateContent"] },
        { name: "models/gemini-embedding-001", supportedGenerationMethods: ["embedContent"] }
      ]
    })
  );

  assert.deepEqual(parsed.models, [
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-3-flash-preview",
    "gemini-2.5-pro",
    "gemini-2.0-flash"
  ]);
});

test("createGeminiClient.listModels paginates API results and falls back to Flash-first presets on failure", () => {
  let pageCalls = 0;
  const client = createGeminiClient({
    adapter: createAutoJsAdapter({ sleep: () => {} }),
    apiKey: "AIzaSyDummyTestKey1234567890abcd",
    transport: (req) => {
      pageCalls += 1;
      assert.equal(req.method, "GET");
      if (pageCalls === 1) {
        return {
          status: 200,
          body: JSON.stringify({
            models: [
              { name: "models/gemini-2.5-flash-lite", supportedGenerationMethods: ["generateContent"] }
            ],
            nextPageToken: "page2"
          })
        };
      }
      assert.equal(req.url.includes("pageToken=page2"), true);
      return {
        status: 200,
        body: JSON.stringify({
          models: [
            { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }
          ]
        })
      };
    }
  });

  const okRes = client.listModels();
  assert.equal(okRes.ok, true);
  assert.equal(okRes.source, "api");
  assert.deepEqual(okRes.models, ["gemini-2.5-flash", "gemini-2.5-flash-lite"]);

  // On network/API failure, fallbackOnError returns Flash-first presets
  const failingClient = createGeminiClient({
    adapter: createAutoJsAdapter({ sleep: () => {} }),
    apiKey: "AIzaSyDummyTestKey1234567890abcd",
    maxRetries: 0,
    transport: () => ({ status: 503, body: "unavailable" })
  });
  const fbRes = failingClient.listModels({ fallbackOnError: true });
  assert.equal(fbRes.ok, false);
  assert.equal(fbRes.source, "fallback");
  assert.deepEqual(fbRes.models, FALLBACK_MODELS);
  assert.deepEqual(FALLBACK_MODELS, [
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-3-flash-preview",
    "gemini-2.5-pro"
  ]);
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
        body: JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }]
        }),
        headers: {}
      };
    }
  });

  const res = client.generateJson({
    userPrompt: "test",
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
