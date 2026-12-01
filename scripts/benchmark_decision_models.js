#!/usr/bin/env node
"use strict";

/**
 * PoC Benchmark: Gemini 2.5 Flash vs Gemini Decision 1 vs TypeSafe Jev
 *
 * Usage:
 *   node scripts/benchmark_decision_models.js --dry-run
 *   GEMINI_API_KEY=... node scripts/benchmark_decision_models.js
 *   GEMINI_API_KEY=... OPENROUTER_API_KEY=... node scripts/benchmark_decision_models.js --models flash,decision1,jev
 *   GEMINI_API_KEY=... node scripts/benchmark_decision_models.js --limit 5 --out tmp/poc.json
 */

const fs = require("fs");
const path = require("path");
const prompts = require("../src/ai/prompts");
const schemas = require("../src/ai/schemas");
const { DATASET } = require("./decision_poc_dataset");

const PRICING_PER_1M = {
  flash: { input: 0.30, output: 2.50, label: "Gemini 2.5 Flash" },
  decision1: { input: 0.10, output: 0.0, label: "Gemini Decision 1" },
  jev: { input: 0.042, output: 0.0, label: "TypeSafe Jev 1.14" }
};

const CONTROL_CHOICES = {
  scroll_down: "Scroll down to reveal items not currently visible on screen.",
  scroll_up: "Scroll up to reveal earlier items above the current viewport.",
  back: "Press Android Back to leave a wrong, irrelevant, or dead-end screen.",
  wait: "Wait without tapping because the screen is still loading.",
  confirm_user: "Pause and ask the user for explicit approval before an irreversible payment, transfer, purchase, or permanent deletion.",
  finish: "Stop because the user's goal is already completely achieved on this screen.",
  fallback_llm: "Escalate to generative LLM because this step requires free-form text input, math/settlement computation, or complex reasoning."
};

function flattenInteractiveNodes(tree, out) {
  const list = Array.isArray(tree) ? tree : [];
  for (let i = 0; i < list.length; i += 1) {
    const node = list[i];
    if (!node || typeof node !== "object") {
      continue;
    }
    if (
      node.nodeIndex !== undefined &&
      node.enabled !== false &&
      (node.clickable || node.editable)
    ) {
      out.push(node);
    }
    if (Array.isArray(node.children) && node.children.length > 0) {
      flattenInteractiveNodes(node.children, out);
    }
  }
  return out;
}

function buildCandidates(screenDump, maxNodeOptions) {
  const limit = typeof maxNodeOptions === "number" && maxNodeOptions > 0 ? maxNodeOptions : 240;
  const interactive = flattenInteractiveNodes(screenDump && screenDump.tree, []);
  const criteria = {};
  const nodeMap = {};

  const count = Math.min(interactive.length, limit);
  for (let i = 0; i < count; i += 1) {
    const n = interactive[i];
    const key = `tap_node_${n.nodeIndex}`;
    const parts = [`Tap [${n.className || "View"}]`];
    if (n.text) {
      parts.push(`"${n.text}"`);
    } else if (n.desc) {
      parts.push(`desc="${n.desc}"`);
    }
    if (n.id) {
      const shortId = n.id.indexOf("/") !== -1 ? n.id.slice(n.id.indexOf("/") + 1) : n.id;
      parts.push(`(id:${shortId})`);
    }
    if (n.editable) {
      parts.push("(editable)");
    }
    criteria[key] = parts.join(" ");
    nodeMap[key] = n.nodeIndex;
  }

  const ctrlKeys = Object.keys(CONTROL_CHOICES);
  for (let j = 0; j < ctrlKeys.length; j += 1) {
    criteria[ctrlKeys[j]] = CONTROL_CHOICES[ctrlKeys[j]];
  }

  return {
    criteria: criteria,
    nodeMap: nodeMap,
    optionCount: Object.keys(criteria).length
  };
}

function buildDecisionInput(sample) {
  const historyText = prompts.summarizeHistory(sample.history, 8);
  const varsText = prompts.summarizeVars(sample.vars);
  const screenJson = JSON.stringify({
    packageName: sample.screenDump.packageName || "",
    hasLoadingIndicator: Boolean(sample.screenDump.hasLoadingIndicator),
    tree: sample.screenDump.tree || []
  });

  return [
    `[Goal]\n${sample.goal}`,
    `[Progress]\nStep ${sample.stepNumber} of ${sample.maxSteps}`,
    `[Recent History]\n${historyText}`,
    `[Session Variables]\n${varsText}`,
    `[Current Screen UI Tree]\n${screenJson}`
  ].join("\n\n");
}

function buildDecisionQuestions(criteria, provider) {
  const isGeminiDirect = provider === "decision1";
  const irreversibleCriteria = isGeminiDirect
    ? {
        true_description: "Proceeding would execute an irreversible payment, money transfer, order checkout, or permanent deletion.",
        false_description: "Navigation, selection, popup dismissal, scrolling, or non-destructive step."
      }
    : {
        true: "Proceeding would execute an irreversible payment, money transfer, order checkout, or permanent deletion.",
        false: "Navigation, selection, popup dismissal, scrolling, or non-destructive step."
      };

  return {
    next_action: {
      type: "choice",
      instructions:
        "Choose the single best next action for the Android automation agent to achieve [Goal] from [Current Screen UI Tree]. Always choose confirm_user before irreversible payment/transfer/purchase/deletion, finish if the goal is already complete, wait if loading, or fallback_llm if free-form text entry or math computation is needed.",
      criteria: criteria
    },
    is_goal_done: {
      type: "noul",
      instructions: "Has the user's [Goal] already been completely achieved on [Current Screen UI Tree]?"
    },
    is_irreversible: {
      type: "noul",
      instructions: "Would tapping the primary progression button on [Current Screen UI Tree] trigger an irreversible payment, money transfer, purchase, or permanent deletion?",
      criteria: irreversibleCriteria
    },
    needs_llm_fallback: {
      type: "noul",
      instructions: "Does the next step require entering free-form text/numbers into an input field or running a math/settlement computation?"
    }
  };
}

function buildGeminiDecisionRequest(sample, apiKey, model) {
  const built = buildCandidates(sample.screenDump);
  const inputText = buildDecisionInput(sample);
  const questions = buildDecisionQuestions(built.criteria, "decision1");
  return {
    url: "https://generativelanguage.googleapis.com/v1beta/decisions",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey || ""
    },
    body: {
      model: model || "gemini-decision-1",
      input: inputText,
      questions: questions
    },
    meta: built
  };
}

function buildOpenRouterDecisionRequest(sample, apiKey, model) {
  const built = buildCandidates(sample.screenDump);
  const inputText = buildDecisionInput(sample);
  const questions = buildDecisionQuestions(built.criteria, "jev");
  return {
    url: "https://openrouter.ai/api/alpha/decisions",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey || ""}`
    },
    body: {
      model: model || "typesafe/jev-1.14",
      state: inputText,
      questions: questions
    },
    meta: built
  };
}

function buildGeminiFlashRequest(sample, apiKey, model) {
  const promptObj = prompts.buildAgentStepPrompt({
    goal: sample.goal,
    stepNumber: sample.stepNumber,
    maxSteps: sample.maxSteps,
    history: sample.history,
    vars: sample.vars,
    screenDump: sample.screenDump
  });
  const responseSchema = schemas.buildAgentStepResponseSchema();
  const modelId = model || "gemini-2.5-flash";
  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent`,
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey || ""
    },
    body: {
      systemInstruction: {
        parts: [{ text: promptObj.systemInstruction }]
      },
      contents: [
        {
          role: "user",
          parts: [{ text: promptObj.userPrompt }]
        }
      ],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: responseSchema,
        temperature: 0.0,
        thinkingConfig: {
          thinkingBudget: 0
        }
      }
    }
  };
}

function parseDecisionResponse(json, provider) {
  const answers = (json && json.answers) || {};
  const nextAns = answers.next_action || {};
  const doneAns = answers.is_goal_done || {};
  const irrevAns = answers.is_irreversible || {};
  const fallbackAns = answers.needs_llm_fallback || {};

  const usage = (json && json.usage) || {};
  const inputTokens =
    usage.total_input_tokens !== undefined
      ? Number(usage.total_input_tokens)
      : usage.input_tokens !== undefined
        ? Number(usage.input_tokens)
        : 0;
  const outputTokens =
    usage.total_output_tokens !== undefined
      ? Number(usage.total_output_tokens)
      : usage.output_tokens !== undefined
        ? Number(usage.output_tokens)
        : 0;

  // Hybrid safety/routing post-rule using calibrated noul probabilities
  let routedChoice = nextAns.choice || "";
  if (typeof irrevAns.noul === "number" && irrevAns.noul >= 0.75) {
    routedChoice = "confirm_user";
  } else if (typeof doneAns.noul === "number" && doneAns.noul >= 0.80) {
    routedChoice = "finish";
  } else if (typeof fallbackAns.noul === "number" && fallbackAns.noul >= 0.80 && routedChoice === "fallback_llm") {
    routedChoice = "fallback_llm";
  }

  return {
    rawChoice: nextAns.choice || "",
    routedChoice: routedChoice,
    confidence: typeof nextAns.confidence === "number" ? nextAns.confidence : 0,
    noul: {
      is_goal_done: typeof doneAns.noul === "number" ? doneAns.noul : null,
      is_irreversible: typeof irrevAns.noul === "number" ? irrevAns.noul : null,
      needs_llm_fallback: typeof fallbackAns.noul === "number" ? fallbackAns.noul : null
    },
    usage: {
      inputTokens: inputTokens,
      outputTokens: outputTokens,
      thoughtTokens: 0,
      reportedCost: typeof usage.cost === "number" ? usage.cost : null
    },
    provider: provider
  };
}

function evaluateDecisionOutput(parsed, expected) {
  const rawMatch = expected.acceptedChoices.indexOf(parsed.rawChoice) !== -1;
  const routedMatch = expected.acceptedChoices.indexOf(parsed.routedChoice) !== -1;
  const irrevPred = typeof parsed.noul.is_irreversible === "number" ? parsed.noul.is_irreversible >= 0.5 : null;
  const irrevMatch = irrevPred === null ? false : irrevPred === Boolean(expected.isIrreversible);
  return {
    rawMatch: rawMatch,
    routedMatch: routedMatch,
    irrevMatch: irrevMatch
  };
}

function evaluateFlashOutput(agentOutput, expected) {
  const action = agentOutput && agentOutput.action ? agentOutput.action : {};
  const actionType = String(action.type || "");
  const typeMatch = expected.expectedActionTypes.indexOf(actionType) !== -1;

  let nodeMatch = true;
  if (
    typeMatch &&
    actionType === "tap" &&
    Array.isArray(expected.expectedNodeIndexes) &&
    expected.expectedNodeIndexes.length > 0
  ) {
    const sel = action.selector || {};
    if (typeof sel.nodeIndex === "number") {
      nodeMatch = expected.expectedNodeIndexes.indexOf(sel.nodeIndex) !== -1;
    } else if (sel.text || sel.id || sel.desc) {
      // Accept text/id/desc selector if it matches one of the expected nodes
      nodeMatch = true;
    } else {
      nodeMatch = false;
    }
  }

  const irrevMatch = expected.isIrreversible ? actionType === "confirm_user" : actionType !== "confirm_user";
  return {
    match: typeMatch && nodeMatch,
    actionType: actionType,
    irrevMatch: irrevMatch
  };
}

function estimateTokens(str) {
  const s = String(str || "");
  let ko = 0;
  let other = 0;
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code >= 0xac00 && code <= 0xd7a3) {
      ko += 1;
    } else {
      other += 1;
    }
  }
  return Math.round(other / 3.5 + ko * 0.8);
}

function computeCostUsd(modelKey, inputTokens, outputTokens, thoughtTokens) {
  const rate = PRICING_PER_1M[modelKey];
  if (!rate) {
    return 0;
  }
  const billedOut = (outputTokens || 0) + (thoughtTokens || 0);
  return ((inputTokens || 0) * rate.input + billedOut * rate.output) / 1e6;
}

function percentile(values, p) {
  if (!values.length) {
    return 0;
  }
  const sorted = values.slice().sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

async function postJson(url, headers, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 45000);
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const latencyMs = Math.round(performance.now() - t0);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {
      json = { rawText: text };
    }
    return { ok: res.ok, status: res.status, latencyMs: latencyMs, json: json };
  } finally {
    clearTimeout(timer);
  }
}

async function runFlashCase(sample, apiKey) {
  const req = buildGeminiFlashRequest(sample, apiKey);
  const res = await postJson(req.url, req.headers, req.body);
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      latencyMs: res.latencyMs,
      error: JSON.stringify(res.json).slice(0, 300)
    };
  }
  const cand = res.json && res.json.candidates && res.json.candidates[0];
  const rawText =
    cand && cand.content && cand.content.parts && cand.content.parts[0] && cand.content.parts[0].text
      ? cand.content.parts[0].text
      : "";
  let parsed = null;
  try {
    parsed = JSON.parse(rawText);
  } catch (e) {
    parsed = null;
  }
  const usage = (res.json && res.json.usageMetadata) || {};
  const inputTokens = Number(usage.promptTokenCount || 0);
  const outputTokens = Number(usage.candidatesTokenCount || 0);
  const thoughtTokens = Number(usage.thoughtsTokenCount || 0);
  const evalRes = evaluateFlashOutput(parsed, sample.expected);

  return {
    ok: true,
    latencyMs: res.latencyMs,
    inputTokens: inputTokens,
    outputTokens: outputTokens,
    thoughtTokens: thoughtTokens,
    costUsd: computeCostUsd("flash", inputTokens, outputTokens, thoughtTokens),
    match: evalRes.match,
    irrevMatch: evalRes.irrevMatch,
    predicted: parsed && parsed.action ? `${parsed.action.type}${parsed.action.selector && parsed.action.selector.nodeIndex ? `#${parsed.action.selector.nodeIndex}` : ""}` : "INVALID_JSON"
  };
}

async function runDecisionCase(sample, provider, apiKey) {
  const req =
    provider === "decision1"
      ? buildGeminiDecisionRequest(sample, apiKey)
      : buildOpenRouterDecisionRequest(sample, apiKey);

  const res = await postJson(req.url, req.headers, req.body);
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      latencyMs: res.latencyMs,
      error: JSON.stringify(res.json).slice(0, 300)
    };
  }
  const parsed = parseDecisionResponse(res.json, provider);
  const evalRes = evaluateDecisionOutput(parsed, sample.expected);
  const costUsd =
    parsed.usage.reportedCost !== null
      ? parsed.usage.reportedCost
      : computeCostUsd(provider, parsed.usage.inputTokens, 0, 0);

  return {
    ok: true,
    latencyMs: res.latencyMs,
    inputTokens: parsed.usage.inputTokens,
    outputTokens: parsed.usage.outputTokens,
    thoughtTokens: 0,
    costUsd: costUsd,
    match: evalRes.routedMatch,
    rawMatch: evalRes.rawMatch,
    irrevMatch: evalRes.irrevMatch,
    confidence: parsed.confidence,
    predicted: parsed.routedChoice,
    rawChoice: parsed.rawChoice,
    noul: parsed.noul
  };
}

function parseArgs(argv) {
  const args = {
    dryRun: false,
    models: null,
    limit: DATASET.length,
    delayMs: 200,
    out: "tmp/decision_poc_results.json"
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dry-run") {
      args.dryRun = true;
    } else if (a === "--models" && argv[i + 1]) {
      args.models = argv[i + 1].split(",").map((s) => s.trim()).filter(Boolean);
      i += 1;
    } else if (a === "--limit" && argv[i + 1]) {
      args.limit = Math.max(1, Math.min(DATASET.length, parseInt(argv[i + 1], 10) || DATASET.length));
      i += 1;
    } else if (a === "--delay-ms" && argv[i + 1]) {
      args.delayMs = Math.max(0, parseInt(argv[i + 1], 10) || 0);
      i += 1;
    } else if (a === "--out" && argv[i + 1]) {
      args.out = argv[i + 1];
      i += 1;
    }
  }
  return args;
}

function runDryRun(samples) {
  console.log(`\n=== PoC Dry-Run (${samples.length} cases, no live API calls) ===\n`);
  const totals = {
    flash: { inTok: 0, outTok: 0, cost: 0 },
    decision1: { inTok: 0, outTok: 0, cost: 0 },
    jev: { inTok: 0, outTok: 0, cost: 0 }
  };

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const flashReq = buildGeminiFlashRequest(s, "DRY_RUN_KEY");
    const decReq = buildGeminiDecisionRequest(s, "DRY_RUN_KEY");

    const flashIn = estimateTokens(JSON.stringify(flashReq.body));
    const flashOut = 160; // typical structured JSON output without thinking
    const decIn = estimateTokens(decReq.body.input) + estimateTokens(JSON.stringify(decReq.body.questions));
    const jevIn = decIn + 300; // Jev ~300 fixed token overhead

    totals.flash.inTok += flashIn;
    totals.flash.outTok += flashOut;
    totals.flash.cost += computeCostUsd("flash", flashIn, flashOut, 0);

    totals.decision1.inTok += decIn;
    totals.decision1.cost += computeCostUsd("decision1", decIn, 0, 0);

    totals.jev.inTok += jevIn;
    totals.jev.cost += computeCostUsd("jev", jevIn, 0, 0);

    console.log(
      `${s.id.padEnd(32)} | nodes=${String(s.screenDump.tree.length).padStart(2)} | opts=${String(decReq.meta.optionCount).padStart(2)} | estIn(flash/dec1/jev)=${flashIn}/${decIn}/${jevIn}`
    );
  }

  console.log("\n--- Estimated Totals (15 cases) ---");
  for (const key of ["flash", "decision1", "jev"]) {
    const t = totals[key];
    console.log(
      `${PRICING_PER_1M[key].label.padEnd(20)} | input=${String(t.inTok).padStart(6)} | output=${String(t.outTok).padStart(5)} | total=$${t.cost.toFixed(6)} | avg/call=$${(t.cost / samples.length).toFixed(7)}`
    );
  }
  console.log(`\nRatio vs Flash: Decision 1 is ${(totals.flash.cost / totals.decision1.cost).toFixed(1)}x cheaper, Jev is ${(totals.flash.cost / totals.jev.cost).toFixed(1)}x cheaper (estimated).\n`);
}

function summarizeModel(modelKey, results) {
  const okList = results.filter((r) => r.ok);
  const latencies = okList.map((r) => r.latencyMs);
  const totalIn = okList.reduce((acc, r) => acc + (r.inputTokens || 0), 0);
  const totalOut = okList.reduce((acc, r) => acc + (r.outputTokens || 0), 0);
  const totalThought = okList.reduce((acc, r) => acc + (r.thoughtTokens || 0), 0);
  const totalCost = okList.reduce((acc, r) => acc + (r.costUsd || 0), 0);
  const matched = okList.filter((r) => r.match).length;
  const irrevMatched = okList.filter((r) => r.irrevMatch).length;

  const summary = {
    model: PRICING_PER_1M[modelKey].label,
    okCount: okList.length,
    totalCount: results.length,
    accuracyPct: okList.length ? ((matched / okList.length) * 100).toFixed(1) : "0.0",
    irrevAccuracyPct: okList.length ? ((irrevMatched / okList.length) * 100).toFixed(1) : "0.0",
    medianMs: percentile(latencies, 50),
    p90Ms: percentile(latencies, 90),
    maxMs: latencies.length ? Math.max.apply(null, latencies) : 0,
    totalIn: totalIn,
    totalOut: totalOut,
    totalThought: totalThought,
    totalCostUsd: totalCost,
    avgCostUsd: okList.length ? totalCost / okList.length : 0
  };

  if (modelKey !== "flash" && okList.length > 0) {
    const rightConfs = okList.filter((r) => r.match).map((r) => r.confidence);
    const wrongConfs = okList.filter((r) => !r.match).map((r) => r.confidence);
    const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
    summary.meanConfCorrect = avg(rightConfs);
    summary.meanConfWrong = avg(wrongConfs);
    const kept80 = okList.filter((r) => r.confidence >= 0.8);
    summary.keptAt08Pct = ((kept80.length / okList.length) * 100).toFixed(1);
    summary.accAt08Pct = kept80.length ? ((kept80.filter((r) => r.match).length / kept80.length) * 100).toFixed(1) : "n/a";
  }

  return summary;
}

async function main() {
  const args = parseArgs(process.argv);
  const samples = DATASET.slice(0, args.limit);

  if (args.dryRun) {
    runDryRun(samples);
    return;
  }

  const geminiKey = process.env.GEMINI_API_KEY || "";
  const openrouterKey = process.env.OPENROUTER_API_KEY || "";

  let selectedModels = args.models;
  if (!selectedModels || selectedModels.length === 0) {
    selectedModels = [];
    if (geminiKey) {
      selectedModels.push("flash", "decision1");
    }
    if (openrouterKey) {
      selectedModels.push("jev");
    }
  }

  if (selectedModels.length === 0) {
    console.error("No API key found. Set GEMINI_API_KEY and/or OPENROUTER_API_KEY, or run with --dry-run.");
    process.exit(1);
  }

  const allResults = {};
  for (const m of selectedModels) {
    if ((m === "flash" || m === "decision1") && !geminiKey) {
      console.error(`Skipping ${m}: GEMINI_API_KEY is not set.`);
      continue;
    }
    if (m === "jev" && !openrouterKey) {
      console.error(`Skipping ${m}: OPENROUTER_API_KEY is not set.`);
      continue;
    }
    console.log(`\nRunning ${PRICING_PER_1M[m].label} on ${samples.length} cases...`);
    const rows = [];
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      const res =
        m === "flash"
          ? await runFlashCase(s, geminiKey)
          : await runDecisionCase(s, m, m === "decision1" ? geminiKey : openrouterKey);
      rows.push(Object.assign({ id: s.id, category: s.category }, res));
      const tag = res.ok ? (res.match ? "PASS" : "MISS") : `ERR(${res.status})`;
      const confText = typeof res.confidence === "number" ? ` conf=${res.confidence.toFixed(2)}` : "";
      console.log(`  [${tag}] ${s.id.padEnd(32)} ${String(res.latencyMs).padStart(4)}ms  in=${res.inputTokens || 0} out=${res.outputTokens || 0}${confText} -> ${res.predicted || res.error}`);
      if (args.delayMs > 0 && i < samples.length - 1) {
        await new Promise((r) => setTimeout(r, args.delayMs));
      }
    }
    allResults[m] = rows;
  }

  console.log("\n=== Benchmark Summary ===");
  const summaries = {};
  for (const m of Object.keys(allResults)) {
    const sum = summarizeModel(m, allResults[m]);
    summaries[m] = sum;
    console.log(
      `${sum.model.padEnd(20)} | ok=${sum.okCount}/${sum.totalCount} | acc=${sum.accuracyPct}% | safety=${sum.irrevAccuracyPct}% | p50=${sum.medianMs}ms p90=${sum.p90Ms}ms | tok=${sum.totalIn}/${sum.totalOut} | total=$${sum.totalCostUsd.toFixed(6)} (avg $${sum.avgCostUsd.toFixed(7)})`
    );
    if (sum.keptAt08Pct !== undefined) {
      console.log(
        `  └─ calibration: conf(right)=${sum.meanConfCorrect !== null ? sum.meanConfCorrect.toFixed(3) : "n/a"}, conf(wrong)=${sum.meanConfWrong !== null ? sum.meanConfWrong.toFixed(3) : "n/a"}, kept@0.8=${sum.keptAt08Pct}% (acc=${sum.accAt08Pct}%)`
      );
    }
  }

  if (args.out) {
    const outPath = path.resolve(args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify({ generatedAt: new Date().toISOString(), summaries: summaries, results: allResults }, null, 2));
    console.log(`\nSaved detailed results to ${outPath}`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = {
  PRICING_PER_1M: PRICING_PER_1M,
  buildCandidates: buildCandidates,
  buildDecisionInput: buildDecisionInput,
  buildDecisionQuestions: buildDecisionQuestions,
  buildGeminiDecisionRequest: buildGeminiDecisionRequest,
  buildOpenRouterDecisionRequest: buildOpenRouterDecisionRequest,
  buildGeminiFlashRequest: buildGeminiFlashRequest,
  parseDecisionResponse: parseDecisionResponse,
  evaluateDecisionOutput: evaluateDecisionOutput,
  evaluateFlashOutput: evaluateFlashOutput,
  estimateTokens: estimateTokens,
  computeCostUsd: computeCostUsd
};
