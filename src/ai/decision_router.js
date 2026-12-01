"use strict";

/**
 * Hybrid Decision Router powered by Gemini Decision 1 (Decisions API).
 * - Converts the current screen UI tree into bounded Choice options (<= 255)
 *   plus parallel Noul checks (goal completion, irreversible safety, LLM fallback).
 * - Maps high-confidence closed-set decisions directly to valid Action DSL objects.
 * - Escalates low-confidence, text-input, compute, or complex steps to generative Gemini.
 */

const prompts = require("./prompts");

const DEFAULT_CONFIDENCE_THRESHOLD = 0.75;
const MIN_CONFIDENCE_THRESHOLD = 0.3;
const MAX_CONFIDENCE_THRESHOLD = 0.99;
const MAX_NODE_CANDIDATES = 240; // leaves headroom for control choices under 255 limit

const IRREVERSIBLE_NOUL_THRESHOLD = 0.7;
const GOAL_DONE_NOUL_THRESHOLD = 0.8;
const FALLBACK_NOUL_THRESHOLD = 0.75;

const CONTROL_CHOICES = {
  scroll_down: "Scroll down to reveal more items below the current screen.",
  scroll_up: "Scroll up to reveal earlier items above the current screen.",
  back: "Press Android Back to return from an irrelevant or wrong screen.",
  confirm_user: "Pause and request explicit user approval before an irreversible payment, transfer, purchase, or permanent deletion.",
  finish: "Stop because the user's goal has already been completely achieved on this screen.",
  fallback_llm: "Escalate to generative LLM because this step requires launching an app, typing text/numbers, math/settlement compute, waiting for a specific element, or complex reasoning."
};

function clampConfidenceThreshold(value) {
  const num = Number(value);
  if (isNaN(num) || !isFinite(num)) {
    return DEFAULT_CONFIDENCE_THRESHOLD;
  }
  const clamped = Math.max(MIN_CONFIDENCE_THRESHOLD, Math.min(MAX_CONFIDENCE_THRESHOLD, num));
  return Math.round(clamped * 100) / 100;
}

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

function describeNodeOption(node) {
  const parts = [`Tap [${node.className || "View"}]`];
  if (node.text) {
    parts.push(`"${String(node.text).slice(0, 80)}"`);
  } else if (node.desc) {
    parts.push(`desc="${String(node.desc).slice(0, 80)}"`);
  }
  if (node.id) {
    const idStr = String(node.id);
    const slashIdx = idStr.indexOf("/");
    const shortId = slashIdx !== -1 ? idStr.slice(slashIdx + 1) : idStr;
    parts.push(`(id:${shortId})`);
  }
  if (node.editable) {
    parts.push("(editable)");
  }
  return parts.join(" ");
}

function buildActionCandidates(screenDump, options) {
  const opts = options || {};
  const maxNodes =
    typeof opts.maxNodeCandidates === "number" && opts.maxNodeCandidates > 0
      ? Math.min(MAX_NODE_CANDIDATES, Math.floor(opts.maxNodeCandidates))
      : MAX_NODE_CANDIDATES;

  const interactive = flattenInteractiveNodes(screenDump && screenDump.tree, []);
  const criteria = {};
  const nodeMap = {};

  const count = Math.min(interactive.length, maxNodes);
  for (let i = 0; i < count; i += 1) {
    const node = interactive[i];
    const key = `tap_node_${node.nodeIndex}`;
    criteria[key] = describeNodeOption(node);
    nodeMap[key] = node;
  }

  const ctrlKeys = Object.keys(CONTROL_CHOICES);
  for (let j = 0; j < ctrlKeys.length; j += 1) {
    const ck = ctrlKeys[j];
    criteria[ck] = CONTROL_CHOICES[ck];
  }

  return {
    criteria: criteria,
    nodeMap: nodeMap,
    interactiveCount: count,
    optionCount: Object.keys(criteria).length
  };
}

function buildDecisionStateText(params) {
  const opts = params || {};
  const goal = String(opts.goal || "");
  const stepNumber = opts.stepNumber || 1;
  const maxSteps = opts.maxSteps || 25;
  const historyText = prompts.summarizeHistory(opts.history, opts.maxHistoryWindow || 8);
  const varsText = prompts.summarizeVars(opts.vars);
  const screenDump = opts.screenDump || {};

  const compactScreen = JSON.stringify({
    packageName: screenDump.packageName || "",
    hasLoadingIndicator: Boolean(screenDump.hasLoadingIndicator),
    tree: Array.isArray(screenDump.tree) ? screenDump.tree : []
  });

  const sections = [
    `[Goal]\n${goal}`,
    `[Progress]\nStep ${stepNumber} of ${maxSteps}`,
    `[Recent History]\n${historyText}`,
    `[Session Variables]\n${varsText}`,
    `[Current Screen UI Tree]\n${compactScreen}`
  ];

  return sections.join("\n\n");
}

function buildDecisionQuestions(criteria) {
  return {
    next_action: {
      type: "choice",
      instructions:
        "Choose the single best next action to advance [Goal] from [Current Screen UI Tree]. Choose confirm_user before any irreversible payment/transfer/purchase/deletion, finish if [Goal] is already complete, or fallback_llm if typing text, math/settlement calculation, launching an app, or complex reasoning is required.",
      criteria: criteria
    },
    is_goal_done: {
      type: "noul",
      instructions: "Has [Goal] already been completely achieved on [Current Screen UI Tree]?"
    },
    is_irreversible: {
      type: "noul",
      instructions:
        "Would tapping the primary progression button on [Current Screen UI Tree] execute an irreversible payment, money transfer, order purchase, or permanent deletion?",
      criteria: {
        true_description: "Irreversible financial transaction, purchase confirmation, or permanent data/account deletion.",
        false_description: "Routine navigation, selection, scrolling, popup dismissal, or reversible UI interaction."
      }
    },
    needs_llm_fallback: {
      type: "noul",
      instructions:
        "Does the next step require entering text/numbers into an input field, running a math/settlement computation, launching another app, or multi-step reasoning beyond tapping/scrolling/backing?"
    }
  };
}

function buildNodeSelector(node) {
  const selector = {};
  if (node.id) {
    selector.id = String(node.id);
  }
  if (node.text) {
    selector.text = String(node.text);
  }
  if (node.desc) {
    selector.desc = String(node.desc);
  }
  if (node.className) {
    selector.className = String(node.className);
  }
  if (Array.isArray(node.bounds) && node.bounds.length === 4) {
    selector.bounds = node.bounds.slice();
  }
  if (node.nodeIndex !== undefined) {
    selector.nodeIndex = node.nodeIndex;
  }
  return selector;
}

function formatDecisionThought(choice, confidence, noul) {
  const confPct = Math.round((confidence || 0) * 100);
  const parts = [`[Decision1] choice=${choice} (${confPct}%)`];
  if (noul && typeof noul.is_irreversible === "number" && noul.is_irreversible >= 0.3) {
    parts.push(`irrev=${Math.round(noul.is_irreversible * 100)}%`);
  }
  if (noul && typeof noul.is_goal_done === "number" && noul.is_goal_done >= 0.3) {
    parts.push(`done=${Math.round(noul.is_goal_done * 100)}%`);
  }
  return parts.join(" ");
}

function routeDecisionResult(decisionRes, candidates, options) {
  const opts = options || {};
  const threshold = clampConfidenceThreshold(opts.confidenceThreshold);
  const answers = (decisionRes && decisionRes.answers) || {};
  const nextAns = answers.next_action || {};
  const doneAns = answers.is_goal_done || {};
  const irrevAns = answers.is_irreversible || {};
  const fallbackAns = answers.needs_llm_fallback || {};

  const rawChoice = typeof nextAns.choice === "string" ? nextAns.choice : "";
  const confidence = typeof nextAns.confidence === "number" ? nextAns.confidence : 0;
  const noul = {
    is_goal_done: typeof doneAns.noul === "number" ? doneAns.noul : null,
    is_irreversible: typeof irrevAns.noul === "number" ? irrevAns.noul : null,
    needs_llm_fallback: typeof fallbackAns.noul === "number" ? fallbackAns.noul : null
  };

  const baseMeta = {
    rawChoice: rawChoice,
    confidence: confidence,
    noul: noul,
    usage: (decisionRes && decisionRes.usage) || null
  };

  if (!rawChoice) {
    return Object.assign({ useFallback: true, reason: "missing_choice" }, baseMeta);
  }

  // 1. Safety first: irreversible payment/transfer/delete always pauses for user approval
  if (
    rawChoice === "confirm_user" ||
    (noul.is_irreversible !== null && noul.is_irreversible >= IRREVERSIBLE_NOUL_THRESHOLD)
  ) {
    const goalText = opts.goal ? String(opts.goal).slice(0, 80) : "민감한 작업";
    return Object.assign(
      {
        useFallback: false,
        route: "decision",
        routedChoice: "confirm_user",
        agentOutput: {
          thought: formatDecisionThought("confirm_user", Math.max(confidence, noul.is_irreversible || 0), noul),
          action: {
            type: "confirm_user",
            summaryMessage: `민감한 동작(결제/송금/삭제 등)이 감지되었습니다. 진행할까요? (${goalText})`
          }
        }
      },
      baseMeta
    );
  }

  // 2. Escalate generative-only needs (typing text, compute, app launch, complex reasoning)
  if (
    rawChoice === "fallback_llm" ||
    (noul.needs_llm_fallback !== null && noul.needs_llm_fallback >= FALLBACK_NOUL_THRESHOLD)
  ) {
    return Object.assign({ useFallback: true, reason: "needs_generative_action" }, baseMeta);
  }

  // 3. Goal completion check
  if (
    (noul.is_goal_done !== null && noul.is_goal_done >= GOAL_DONE_NOUL_THRESHOLD) ||
    (rawChoice === "finish" && confidence >= threshold)
  ) {
    return Object.assign(
      {
        useFallback: false,
        route: "decision",
        routedChoice: "finish",
        agentOutput: {
          thought: formatDecisionThought("finish", Math.max(confidence, noul.is_goal_done || 0), noul),
          action: {
            type: "finish",
            resultMessage: "목표를 완료했습니다."
          }
        }
      },
      baseMeta
    );
  }

  // 4. Confidence gate: uncertain decisions escalate to generative LLM
  if (confidence < threshold) {
    return Object.assign({ useFallback: true, reason: "low_confidence" }, baseMeta);
  }

  // 5. Map closed-set choice to Action DSL
  if (rawChoice === "scroll_down") {
    return Object.assign(
      {
        useFallback: false,
        route: "decision",
        routedChoice: "scroll_down",
        agentOutput: {
          thought: formatDecisionThought("scroll_down", confidence, noul),
          action: { type: "swipe", direction: "up" }
        }
      },
      baseMeta
    );
  }

  if (rawChoice === "scroll_up") {
    return Object.assign(
      {
        useFallback: false,
        route: "decision",
        routedChoice: "scroll_up",
        agentOutput: {
          thought: formatDecisionThought("scroll_up", confidence, noul),
          action: { type: "swipe", direction: "down" }
        }
      },
      baseMeta
    );
  }

  if (rawChoice === "back") {
    return Object.assign(
      {
        useFallback: false,
        route: "decision",
        routedChoice: "back",
        agentOutput: {
          thought: formatDecisionThought("back", confidence, noul),
          action: { type: "back" }
        }
      },
      baseMeta
    );
  }

  const nodeMap = (candidates && candidates.nodeMap) || {};
  const targetNode = nodeMap[rawChoice];
  if (targetNode) {
    // Editable fields need text generation via generative LLM (input action)
    if (targetNode.editable) {
      return Object.assign({ useFallback: true, reason: "editable_node_selected" }, baseMeta);
    }
    return Object.assign(
      {
        useFallback: false,
        route: "decision",
        routedChoice: rawChoice,
        agentOutput: {
          thought: formatDecisionThought(rawChoice, confidence, noul),
          action: {
            type: "tap",
            selector: buildNodeSelector(targetNode)
          }
        }
      },
      baseMeta
    );
  }

  return Object.assign({ useFallback: true, reason: "unknown_choice" }, baseMeta);
}

function decideNextStep(params) {
  const opts = params || {};
  const geminiClient = opts.geminiClient;
  if (!geminiClient || typeof geminiClient.decide !== "function") {
    return { useFallback: true, reason: "decide_not_supported" };
  }

  const screenDump = opts.screenDump || {};
  if (screenDump.hasLoadingIndicator) {
    return { useFallback: true, reason: "loading_indicator_active" };
  }

  const candidates = buildActionCandidates(screenDump, {
    maxNodeCandidates: opts.maxNodeCandidates
  });

  if (candidates.optionCount < 2) {
    return { useFallback: true, reason: "insufficient_candidates" };
  }

  const stateText = buildDecisionStateText(opts);
  const questions = buildDecisionQuestions(candidates.criteria);

  const decisionRes = geminiClient.decide({
    model: opts.decisionModel,
    input: stateText,
    imageBase64: opts.imageBase64,
    imageMimeType: opts.imageMimeType,
    imageResolution: opts.imageResolution || "medium",
    questions: questions,
    token: opts.token,
    onStatus: opts.onStatus
  });

  const routed = routeDecisionResult(decisionRes, candidates, {
    confidenceThreshold: opts.confidenceThreshold,
    goal: opts.goal
  });

  routed.attempts = decisionRes.attempts || 1;
  routed.durationMs = decisionRes.durationMs || 0;
  return routed;
}

module.exports = {
  DEFAULT_CONFIDENCE_THRESHOLD: DEFAULT_CONFIDENCE_THRESHOLD,
  MIN_CONFIDENCE_THRESHOLD: MIN_CONFIDENCE_THRESHOLD,
  MAX_CONFIDENCE_THRESHOLD: MAX_CONFIDENCE_THRESHOLD,
  MAX_NODE_CANDIDATES: MAX_NODE_CANDIDATES,
  CONTROL_CHOICES: CONTROL_CHOICES,
  clampConfidenceThreshold: clampConfidenceThreshold,
  buildActionCandidates: buildActionCandidates,
  buildDecisionStateText: buildDecisionStateText,
  buildDecisionQuestions: buildDecisionQuestions,
  buildNodeSelector: buildNodeSelector,
  routeDecisionResult: routeDecisionResult,
  decideNextStep: decideNextStep
};
