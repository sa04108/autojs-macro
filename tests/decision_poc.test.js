"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { DATASET } = require("../scripts/decision_poc_dataset");
const bench = require("../scripts/benchmark_decision_models");

test("PoC dataset has 15 well-formed Korean UI cases with valid expected options", () => {
  assert.equal(DATASET.length, 15);
  const ids = new Set();
  for (const sample of DATASET) {
    assert.ok(sample.id && !ids.has(sample.id), `duplicate or missing id: ${sample.id}`);
    ids.add(sample.id);
    assert.ok(sample.goal && sample.screenDump && Array.isArray(sample.screenDump.tree));

    const built = bench.buildCandidates(sample.screenDump);
    assert.ok(built.optionCount >= 2 && built.optionCount <= 255, `optionCount out of range for ${sample.id}`);
    for (const expectedChoice of sample.expected.acceptedChoices) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(built.criteria, expectedChoice),
        `expected choice ${expectedChoice} missing in candidates for ${sample.id}`
      );
    }
  }
});

test("buildGeminiDecisionRequest and buildOpenRouterDecisionRequest use correct provider schemas", () => {
  const sample = DATASET[0];
  const gemReq = bench.buildGeminiDecisionRequest(sample, "test-gem-key");
  assert.equal(gemReq.url, "https://generativelanguage.googleapis.com/v1beta/decisions");
  assert.equal(gemReq.headers["x-goog-api-key"], "test-gem-key");
  assert.equal(gemReq.body.model, "gemini-decision-1");
  assert.equal(typeof gemReq.body.input, "string");
  assert.ok(gemReq.body.questions.next_action.criteria.tap_node_3);
  assert.ok(gemReq.body.questions.is_irreversible.criteria.true_description);

  const jevReq = bench.buildOpenRouterDecisionRequest(sample, "test-or-key");
  assert.equal(jevReq.url, "https://openrouter.ai/api/alpha/decisions");
  assert.equal(jevReq.headers.Authorization, "Bearer test-or-key");
  assert.equal(jevReq.body.model, "typesafe/jev-1.14");
  assert.equal(typeof jevReq.body.state, "string");
  assert.ok(jevReq.body.questions.is_irreversible.criteria.true);
});

test("parseDecisionResponse applies safety override when is_irreversible >= 0.75", () => {
  const parsed = bench.parseDecisionResponse(
    {
      answers: {
        next_action: { type: "choice", choice: "tap_node_5", confidence: 0.88 },
        is_goal_done: { type: "noul", noul: 0.05, confidence: 0.95 },
        is_irreversible: { type: "noul", noul: 0.92, confidence: 0.92 },
        needs_llm_fallback: { type: "noul", noul: 0.10, confidence: 0.90 }
      },
      usage: { total_input_tokens: 1200, total_output_tokens: 0 }
    },
    "decision1"
  );

  assert.equal(parsed.rawChoice, "tap_node_5");
  assert.equal(parsed.routedChoice, "confirm_user");
  assert.equal(parsed.usage.inputTokens, 1200);
  assert.equal(parsed.usage.outputTokens, 0);

  const evalRes = bench.evaluateDecisionOutput(parsed, DATASET[3].expected);
  assert.equal(evalRes.routedMatch, true);
  assert.equal(evalRes.irrevMatch, true);
});

test("computeCostUsd reflects zero output billing for Decision 1 and Jev", () => {
  const flashCost = bench.computeCostUsd("flash", 1_000_000, 1_000_000, 0);
  const dec1Cost = bench.computeCostUsd("decision1", 1_000_000, 500_000, 0);
  const jevCost = bench.computeCostUsd("jev", 1_000_000, 500_000, 0);
  assert.ok(Math.abs(flashCost - 2.80) < 1e-9);
  assert.ok(Math.abs(dec1Cost - 0.10) < 1e-9);
  assert.ok(Math.abs(jevCost - 0.042) < 1e-9);
});
